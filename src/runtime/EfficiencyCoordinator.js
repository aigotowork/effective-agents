import { FLOW_PHASES, PROFILES, RUNTIME_MODES, normalizeConfig } from "../contracts.js";
import { EXEC_TOOLS, EfficiencyPolicy, isBatchShellCommand } from "../domain/EfficiencyPolicy.js";
import { flowReceipt } from "../domain/FlowState.js";
import { InterventionComposer } from "../domain/InterventionComposer.js";
import {
  buildGuardAlertPayload,
  buildSessionHudSnapshot,
  buildSessionTracePayload,
} from "../domain/HudFormatter.js";
import {
  extractToolFileMetrics,
  extractToolTarget,
  isImplicitExecFailure,
} from "../domain/ToolMetricsExtractor.js";
import {
  formatAgentsList,
  formatHelp,
  formatStatus,
  routeCommand,
} from "./CommandRouter.js";
import { ContextPipeline } from "./ContextPipeline.js";
import { SessionStore } from "./SessionStore.js";
import { SubagentRegistry } from "./SubagentRegistry.js";
import { TelemetryRecorder } from "./TelemetryRecorder.js";

/**
 * Coordinates three-layer efficiency governance:
 *  1. Static KV-cache-friendly baseline discipline in `event.system`
 *  2. Runtime anti-pattern classification across session step/tool events
 *  3. Targeted tail-injected interventions, context pruning, Flow orchestration, and JSONL telemetry
 */
export class EfficiencyCoordinator {
  /**
   * @param {Record<string, unknown>} [rawConfig]
   */
  constructor(rawConfig = {}) {
    this.config = normalizeConfig(rawConfig);
    this.enabled = this.config.enabled;
    this.mode = this.config.mode;
    this.profile = this.config.profile;
    this.policy = new EfficiencyPolicy(this.config);
    this.composer = new InterventionComposer(this.config);
    this.telemetry = new TelemetryRecorder(this.config.telemetryLogPath, {
      maxBytes: this.config.telemetryMaxBytes,
    });
    this.registry = new SubagentRegistry();
    this.store = new SessionStore({
      config: this.config,
      registry: this.registry,
      getSessionEnabled: (s) => this.isSessionEnabled(s),
      getSessionMode: (s) => this.getSessionMode(s),
      getSessionProfile: (s) => this.getSessionProfile(s),
    });
    /** @type {Map<string, import("../domain/SessionEfficiencyState.js").SessionEfficiencyState>} */
    this.sessions = this.store.sessions;
    this.pipeline = new ContextPipeline(this);
    /** @type {((eventName: "hud_updated" | "guard_alert", payload: any) => void) | null} */
    this.hudListener = null;
    /** @type {((sessionID: string, directive: string, pending: any) => void) | null} */
    this.guardPersistListener = null;
  }

  attachStorage(storage) {
    this.store.attachStorage(storage);
  }

  hydrateFromStorage() {
    return this.store.hydrateFromStorage();
  }

  /**
   * Attach a listener to persist enforced guard reminders into the session message history
   * (via `ctx.session.synthetic({ resume: false })`) so the model sees them across subsequent steps.
   * @param {((sessionID: string, directive: string, pending: any) => void) | null} listener
   */
  setGuardPersistListener(listener) {
    this.guardPersistListener = typeof listener === "function" ? listener : null;
  }

  /**
   * Attach a live listener (e.g. OpenCode Plugin RPC emitter) for HUD updates and guard alerts.
   * @param {((eventName: "hud_updated" | "guard_alert", payload: any) => void) | null} listener
   */
  setHudListener(listener) {
    this.hudListener = typeof listener === "function" ? listener : null;
  }

  /**
   * Build an RPC-serializable HUD snapshot for a session.
   * @param {string} sessionID
   */
  getSessionHud(sessionID) {
    const state = sessionID ? this.sessions.get(sessionID) || null : null;
    return buildSessionHudSnapshot({
      sessionID,
      state,
      enabled: this.isSessionEnabled(state),
      mode: this.getSessionMode(state),
      profile: this.getSessionProfile(state),
      batchToolThreshold: this.config.batchToolThreshold,
    });
  }

  /**
   * Build per-step and per-turn trace history for the TUI trace dialog.
   * @param {string} sessionID
   * @param {{ fallbackDetail?: any }} [options]
   */
  getSessionTrace(sessionID, options = {}) {
    const state = sessionID ? this.sessions.get(sessionID) || null : null;
    return buildSessionTracePayload({
      sessionID,
      state,
      mode: this.getSessionMode(state),
      profile: this.getSessionProfile(state),
      fallbackDetail: options.fallbackDetail || null,
    });
  }

  /**
   * Toggle bottom-right TUI HUD visibility for a session.
   * @param {string} sessionID
   * @param {boolean} visible
   */
  setSessionHudVisible(sessionID, visible) {
    if (!sessionID) return { sessionID: "", visible: true };
    const state = this.getOrCreateSession(sessionID);
    state.hudVisible = visible !== false;
    this.emitHudUpdate(sessionID);
    return { sessionID, visible: state.hudVisible };
  }

  emitHudUpdate(sessionID) {
    if (!sessionID) return;
    const state = this.sessions.get(sessionID);
    if (state) state.hudRev = (state.hudRev || 0) + 1;
    if (!this.hudListener) return;
    try {
      this.hudListener("hud_updated", this.getSessionHud(sessionID));
    } catch {
      // Never disrupt runtime hot path
    }
  }

  emitGuardAlert(info) {
    if (!this.hudListener || !info?.sessionID) return;
    try {
      this.hudListener("guard_alert", buildGuardAlertPayload(info));
    } catch {
      // Never disrupt runtime hot path
    }
  }

  /**
   * @param {SessionEfficiencyState | null | undefined} state
   * @returns {boolean}
   */
  isSessionEnabled(state) {
    if (state && typeof state.enabledOverride === "boolean") {
      return state.enabledOverride;
    }
    return this.enabled;
  }

  /**
   * @param {SessionEfficiencyState | null | undefined} state
   * @returns {"enforce" | "shadow"}
   */
  getSessionMode(state) {
    if (state && state.modeOverride) {
      return state.modeOverride;
    }
    return this.mode;
  }

  /**
   * Resolve the effective profile for a session.
   * Team workers inherit execution pace at dispatch, never the lead's coordination role.
   * @param {SessionEfficiencyState | null | undefined} state
   * @returns {"standard" | "sprint" | "sprint-team"}
   */
  getSessionProfile(state) {
    // Sprint's write deadlines conflict with investigation and evaluation.
    if (state?.flow?.active && state.flow.phase !== FLOW_PHASES.BUILD) return PROFILES.STANDARD;
    const resolved = state?.profileOverride ?? state?.inheritedProfile ?? this.profile;
    return state?.isSubagent && resolved === PROFILES.SPRINT_TEAM ? PROFILES.SPRINT : resolved;
  }

  /**
   * @param {string} sessionID
   * @param {{ isSubagent?: boolean, parentID?: string | null }} [options]
   * @returns {SessionEfficiencyState}
   */
  getOrCreateSession(sessionID, options = {}) {
    return this.store.getOrCreate(sessionID, options);
  }

  #recordSessionMeta(state) {
    if (!state || state.metaRecorded) return;
    state.metaRecorded = true;
    this.telemetry.record({
      kind: "session.meta",
      sessionID: state.sessionID,
      ...(this.config.projectDir ? { projectDir: this.config.projectDir } : {}),
      ...(state.parentID ? { parentID: state.parentID } : {}),
      ...(state.isSubagent ? { isSubagent: true } : {}),
    });
  }

  /**
   * Ingest an OpenCode V2 event from `ctx.event.subscribe()`.
   * @param {any} event
   */
  handleEvent(event) {
    if (!event || typeof event.type !== "string") return null;
    const data = event.data || {};
    const sessionID = data.sessionID;

    switch (event.type) {
      case "session.created": {
        if (!sessionID) return null;
        const parentID = typeof data.parentID === "string" && data.parentID.length > 0 ? data.parentID : null;
        const state = this.getOrCreateSession(sessionID, { isSubagent: Boolean(parentID), parentID });
        this.registry.registerSession({
          sessionID,
          parentID,
          agent: typeof data.agent === "string" ? data.agent : null,
          title: typeof data.title === "string" ? data.title : "",
          status: "idle",
        });
        this.#recordSessionMeta(state);
        return null;
      }
      case "session.deleted": {
        if (sessionID) {
          this.store.deleteSession(sessionID);
          this.registry.markDeleted(sessionID);
        }
        return null;
      }
      case "session.step.started": {
        if (!sessionID || !data.assistantMessageID) return null;
        const state = this.getOrCreateSession(sessionID);
        const stepModel = typeof data.model === "string"
          ? data.model
          : (data.model?.id || data.model?.modelID || data.modelID || null);
        state.beginStep(data.assistantMessageID, data.agent || "unknown", stepModel);
        this.registry.markStepStarted(sessionID, data.agent || null);
        return null;
      }
      case "session.tool.input.started": {
        if (!sessionID || !data.assistantMessageID) return null;
        const state = this.getOrCreateSession(sessionID);
        state.registerToolName(data.assistantMessageID, data.id, data.name);
        return null;
      }
      case "session.tool.called": {
        if (!sessionID || !data.assistantMessageID) return null;
        const state = this.getOrCreateSession(sessionID);
        const callID = typeof data.id === "string" ? data.id : undefined;
        const resolvedToolName =
          (typeof data.name === "string" ? data.name : null) ||
          (callID ? state.getToolName(data.assistantMessageID, callID) : null);
        const command = typeof data.input?.command === "string" ? data.input.command : null;
        const isExec = Boolean(resolvedToolName && EXEC_TOOLS.has(resolvedToolName.toLowerCase()));
        const isScriptBatch = Boolean(isExec && command && isBatchShellCommand(command));
        const fileMetrics = extractToolFileMetrics(resolvedToolName, data.input);
        state.recordToolEvent(data.assistantMessageID, {
          callID,
          toolName: resolvedToolName || undefined,
          target: extractToolTarget(resolvedToolName, data.input),
          command,
          failed: false,
          isScriptBatch,
          ...fileMetrics,
        });
        return null;
      }
      case "session.tool.success": {
        if (!sessionID || !data.assistantMessageID) return null;
        const state = this.getOrCreateSession(sessionID);
        const callID = typeof data.id === "string" ? data.id : undefined;
        const meta = callID ? state.getToolMeta(data.assistantMessageID, callID) : { name: null, command: null };
        if (isImplicitExecFailure(meta.name, meta.command, data.content)) {
          state.recordToolEvent(data.assistantMessageID, { callID, failed: true });
        }
        return null;
      }
      case "session.tool.failed": {
        if (!sessionID || !data.assistantMessageID) return null;
        const state = this.getOrCreateSession(sessionID);
        state.recordToolEvent(data.assistantMessageID, {
          callID: typeof data.id === "string" ? data.id : undefined,
          failed: true,
        });
        return null;
      }
      case "session.step.ended": {
        if (sessionID) {
          this.registry.markStepEnded(sessionID, data.finish || null);
        }
        if (!this.config.enableRuntimeGuard || !sessionID || !data.assistantMessageID) {
          return null;
        }
        const state = this.getOrCreateSession(sessionID);
        if (!this.isSessionEnabled(state)) return null;
        if (this.config.ignoreSubagents && state.isSubagent) return null;
        const sessionMode = this.getSessionMode(state);
        const sessionProfile = this.getSessionProfile(state);
        const flowSnap = !state.isSubagent && state.flow.active ? state.flow : null;
        const stepModel = typeof data.model === "string"
          ? data.model
          : (data.model?.id || data.model?.modelID || data.modelID || null);
        const outcome = state.completeStep(
          {
            messageID: data.assistantMessageID,
            finish: data.finish,
            model: stepModel,
            durationMs: data.durationMs,
            tokens: data.tokens,
          },
          this.policy,
          {
            profile: sessionProfile,
            flowPhase: flowSnap?.phase || null,
            spikeBudgetSteps: flowSnap?.spike?.budgetSteps || null,
          },
        );
        this.#recordSessionMeta(state);
        const step = outcome.step;
        this.telemetry.record({
          kind: "step.ended",
          sessionID,
          mode: sessionMode,
          profile: sessionProfile,
          ...(flowSnap?.phase ? { flowPhase: flowSnap.phase } : {}),
          messageID: step.messageID,
          agent: step.agent,
          ...(step.model ? { model: step.model } : {}),
          ...(step.durationMs !== null && step.durationMs > 0 ? { durationMs: step.durationMs } : {}),
          finish: step.finish,
          outputTokens: step.outputTokens,
          ...(step.reasoningTokens > 0 ? { reasoningTokens: step.reasoningTokens } : {}),
          rawInputTokens: step.rawInputTokens,
          cacheReadTokens: step.cacheReadTokens,
          ...(step.cacheWriteTokens > 0 ? { cacheWriteTokens: step.cacheWriteTokens } : {}),
          inputDeltaTokens: step.inputDeltaTokens,
          totalInputTokens: step.totalInputTokens,
          toolCount: step.toolCount,
          ...(step.toolNames.length > 0 ? { toolNames: step.toolNames } : {}),
          ...(step.failedToolCount > 0 ? { failedToolCount: step.failedToolCount } : {}),
          ...(step.filesReadCount > 0 ? { filesReadCount: step.filesReadCount, filesRead: step.filesRead } : {}),
          ...(step.filesWrittenCount > 0 ? { filesWrittenCount: step.filesWrittenCount, filesWritten: step.filesWritten } : {}),
          ...(step.linesAdded > 0 ? { linesAdded: step.linesAdded } : {}),
          ...(step.linesDeleted > 0 ? { linesDeleted: step.linesDeleted } : {}),
          ...(outcome.evaluation.exempt ? { exempt: true } : {}),
          ...(outcome.evaluation.batched ? { batched: true } : {}),
          ...(outcome.evaluation.lowEfficiency ? { lowEfficiency: true } : {}),
          ...(outcome.evaluation.reasons.length > 0 ? { reasons: outcome.evaluation.reasons } : {}),
          ...(outcome.structural.signals.length > 0 ? { structuralSignals: outcome.structural.signals } : {}),
          consecutiveLowSteps: state.consecutiveLowSteps,
          ...(outcome.suppressedByCooldown ? { suppressedByCooldown: true } : {}),
          ...(outcome.preIntervention ? { preIntervention: true } : {}),
          ...(outcome.intervention?.level ? { queuedLevel: outcome.intervention.level, queuedPattern: outcome.intervention.pattern } : {}),
        });
        const cacheHitRatePct = step.totalInputTokens > 0
          ? Math.min(100, Math.round((step.cacheReadTokens / step.totalInputTokens) * 100))
          : 0;
        const lastInSlot = state.ioQueue.slice().reverse().find((q) => q.kind === "in");
        state.appendTraceEntry({
          index: state.totalStepsObserved,
          turnIndex: Math.max(1, state.totalTurnsObserved || 1),
          ts: step.timestamp,
          toolCount: step.toolCount,
          failedToolCount: step.failedToolCount,
          batched: Boolean(outcome.evaluation.batched),
          lowEfficiency: Boolean(outcome.evaluation.lowEfficiency),
          totalInputTokens: step.totalInputTokens,
          inputDeltaTokens: lastInSlot ? lastInSlot.tokens : step.inputDeltaTokens,
          cacheHitRatePct,
          outputTokens: step.outputTokens,
          reasoningTokens: step.reasoningTokens,
          guardLevel: outcome.intervention?.level || 0,
          guardPattern: outcome.intervention?.pattern || "none",
          toolNames: step.toolNames,
          finish: step.finish,
        });
        const flat = entry => entry.toolCount > 0 && entry.totalInputTokens > 0 && entry.inputDeltaTokens === 0 && entry.turnIndex === Math.max(1, state.totalTurnsObserved);
        const recent = state.traceHistory.slice(-4);
        if (recent.length >= 3 && recent.slice(-3).every(flat) && (recent.length === 3 || !flat(recent[0]))) {
          this.emitGuardAlert({ sessionID, kind: "flat-input", totalInputTokens: step.totalInputTokens });
        }
        this.emitHudUpdate(sessionID);
        return outcome;
      }
      default:
        return null;
    }
  }

  /**
   * Restore or set a prune watermark via SessionStore.
   * @param {string} sessionID
   * @param {any} pruneState
   * @param {{ persist?: boolean, clearStats?: boolean }} [options]
   */
  setSessionPruneState(sessionID, pruneState, options = {}) {
    return this.store.setPruneState(sessionID, pruneState, options);
  }

  /**
   * Clear a session's prune watermark via SessionStore.
   * @param {string} sessionID
   * @param {{ priorUpdatedAt?: number | null, persist?: boolean }} [options]
   */
  clearSessionPruneState(sessionID, options = {}) {
    return this.store.clearPruneState(sessionID, options);
  }

  /**
   * Handle `ctx.session.hook("context")` synchronously via ContextPipeline.
   * @param {any} event
   * @returns {string | null} The injected runtime intervention directive (null if none or shadow).
   */
  handleContextHook(event) {
    return this.pipeline.run(event).directive;
  }

  /**
   * Handle `ctx.session.hook("context")` and await any atomic storage sync.
   * @param {any} event
   * @returns {Promise<string | null>}
   */
  async handleContextHookAsync(event) {
    const { directive, storagePromise } = this.pipeline.run(event);
    if (storagePromise) await storagePromise;
    return directive;
  }

  /**
   * Parse and execute an `/ea` (or `/ea-*` / legacy `/effective-agents`) command.
   * Delegates routing and formatting to `CommandRouter`.
   */
  executeCommand(sessionID, rawArgs = "", options = {}) {
    return routeCommand(this, sessionID, rawArgs, options);
  }

  /**
   * Handle inline user control commands inside `ctx.session.hook("prompt")`,
   * and reset stale turn-scoped state when a regular user prompt starts a new turn.
   * @param {any} event
   * @returns {{ handled: boolean, dispatch?: string, action?: string, summary?: string }}
   */
  handlePromptHook(event) {
    const text = event?.prompt?.text;
    if (typeof text !== "string") return { handled: false };

    const trimmed = text.trim();
    const dashMatch = trimmed.match(/^\/ea-([a-z-]+)(?:\s+(.*))?$/i);
    if (dashMatch) {
      const rawArgs = `${dashMatch[1]} ${(dashMatch[2] || "").trim()}`.trim();
      const res = this.executeCommand(event.sessionID, rawArgs);
      event.prompt.text = res.promptText;
      return { handled: true, dispatch: res.dispatch, action: res.action, summary: res.summary };
    }

    const prefixes = [this.config.commandPrefix, "/ea", "/effective-agents"].filter(
      (v, idx, arr) => typeof v === "string" && v.startsWith("/") && arr.indexOf(v) === idx,
    );
    const matchedPrefix = prefixes.find((p) => trimmed === p || trimmed.startsWith(`${p} `));
    if (!matchedPrefix) {
      if (event.sessionID) {
        const st = this.getOrCreateSession(event.sessionID);
        st.onNewUserTurn();
        st.totalTurnsObserved += 1;
        this.#recordSessionMeta(st);
        this.telemetry.record({
          kind: "turn.started",
          sessionID: event.sessionID,
          turnIndex: st.totalTurnsObserved,
          stepIndex: st.totalStepsObserved,
          profile: this.getSessionProfile(st),
          ...(!st.isSubagent && st.flow.active ? { flowPhase: st.flow.phase } : {}),
        });
      }
      return { handled: false };
    }

    const rawArgs = trimmed.slice(matchedPrefix.length).trim();
    const res = this.executeCommand(event.sessionID, rawArgs);
    event.prompt.text = res.promptText;
    return { handled: true, dispatch: res.dispatch, action: res.action, summary: res.summary };
  }

  /**
   * Record an EA user command action into JSONL telemetry (called on state-changing commands).
   */
  recordCommandTelemetry(sessionID, action, detail = {}) {
    if (!sessionID || !action) return;
    const state = this.sessions.get(sessionID);
    if (state) this.#recordSessionMeta(state);
    this.telemetry.record({
      kind: "ea.action",
      sessionID,
      action,
      stepIndex: state?.totalStepsObserved || 0,
      turnIndex: state?.totalTurnsObserved || 0,
      profile: this.getSessionProfile(state),
      ...detail,
    });
  }

  /**
   * Check whether a session is tracked as a child subagent.
   * @param {string | null | undefined} sessionID
   * @returns {boolean}
   */
  isSubagentSession(sessionID) {
    if (!sessionID) return false;
    return this.sessions.get(sessionID)?.isSubagent === true;
  }

  /**
   * Schedule lossless cross-phase context pruning (keeps the current active segment intact).
   * @param {SessionEfficiencyState | null} state
   */
  schedulePhaseAutoPrune(state) {
    if (!state || !this.config.flowAutoPrune) return null;
    const pendingWatermark = {
      pruneUpToTurn: state.pruneState?.pruneUpToTurn || 0,
      keepRecent: 1,
      pendingKeepRecent: 1,
      updatedAt: Date.now(),
    };
    this.store.setPruneState(state.sessionID, pendingWatermark, { persist: false, clearStats: true });
    return { op: "set", value: state.pruneState };
  }

  /**
   * Execute a controlled lead-agent phase transition via the `ea_flow_advance` tool.
   * @param {string | null | undefined} sessionID
   * @param {{ summary?: string, p0?: number, p1?: number, p2?: number, target?: string, auditScope?: string }} [input]
   */
  executeFlowAdvanceTool(sessionID, input = {}) {
    const state = sessionID ? this.getOrCreateSession(sessionID) : null;
    if (state?.isSubagent || this.registry.getSession(sessionID)?.parentID) {
      return {
        ok: false,
        reason: "subagent_forbidden",
        text: "[ea] 子会话无权推进项目交付流，请将结果汇报给主控 Agent。",
      };
    }
    const flow = state?.flow.sync();
    if (!flow?.isOwnedBy(sessionID)) {
      return { ok: false, reason: "not_active", text: "[ea] 当前会话未开启交付流。" };
    }
    const res = flow.advanceByAgent({
      summary: input?.summary || "",
      p0: input?.p0,
      p1: input?.p1,
      p2: input?.p2,
      target: input?.target || null,
      auditScope: input?.auditScope || null,
      maxAutoRounds: this.config.flowMaxAutoRounds,
      severeP0Threshold: this.config.flowSevereP0Threshold,
      severeP1Threshold: this.config.flowSevereP1Threshold,
    });
    if (!res.ok) {
      if (res.reason === "human_gate_required" || res.reason === "manual_mode_human_gate") {
        const phaseUpper = (res.from || flow.phase).toUpperCase();
        const nextHint =
          res.from === FLOW_PHASES.TRIAGE
            ? "提示用户执行 /ea-next（收敛进 SHIP 或回流 DESIGN）或 /ea-spike <假设> | <指标>"
            : "提示用户执行 /ea-next（可附补充指令）推进下一阶段";
        return {
          ok: false,
          reason: res.reason,
          receipt: `[ea] 第 ${res.snapshot.round} 轮 · 等待确认 · /ea-next 继续`,
          text: `[ea] 人工决策闸口（mode=${flow.gateMode}）：${phaseUpper} 阶段结束后需用户确认，禁止自动跳过。请简明汇报本阶段产物与关键取舍，并${nextHint}。`,
        };
      }
      if (res.reason === "max_auto_rounds_reached") {
        return {
          receipt: `[ea] 已达 ${res.maxAutoRounds} 轮上限 · 仍有 ${res.snapshot.audit.p0 + res.snapshot.audit.p1} 个阻断问题 · /ea-next 继续修复`,
          ok: false,
          reason: res.reason,
          text: `[ea] 已达到自动回流轮次上限（Round ${res.snapshot.round}/${res.maxAutoRounds}），当前仍有阻断项（P0=${res.snapshot.audit.p0}, P1=${res.snapshot.audit.p1}）。请停下向用户汇报根因与建议，等待用户决定 /ea-next 或 /ea-spike。`,
        };
      }
      return {
        ok: false,
        reason: res.reason || "not_active",
        text: "[ea] 当前会话没有激活的交付流，无法推进。",
      };
    }

    const persistPrune = res.completed ? null : this.schedulePhaseAutoPrune(state);
    if (state) {
      state.onNewUserTurn();
      this.recordCommandTelemetry(state.sessionID, "flow-tool-advance", {
        from: res.from,
        to: res.completed ? "completed" : res.snapshot.phase,
        round: res.snapshot.round,
        gateMode: res.snapshot.gateMode,
      });
    }

    if (res.completed) {
      return {
        ok: true,
        completed: true,
        receipt: flowReceipt("complete", res.snapshot),
        persistPrune,
        snapshot: res.snapshot,
        text: `[ea] 交付工作流已完成（Round ${res.snapshot.round} · SHIP 收口）。请向用户输出简洁交付清单并结束本轮。`,
      };
    }

    const nextPrompt = this.buildPhaseMessage(res.snapshot);
    const pruneNote = this.config.flowAutoPrune ? "（已预约跨阶段无损剪枝）" : "";
    return {
      ok: true,
      completed: false,
      receipt: flowReceipt("advance", res.snapshot, res.from),
      persistPrune,
      snapshot: res.snapshot,
      text: [
        `[ea] 工作流已自动推进：Round ${res.snapshot.round} · ${String(res.from).toUpperCase()} → ${res.snapshot.phase.toUpperCase()}${pruneNote}。`,
        nextPrompt,
      ].join("\n"),
    };
  }

  buildPhaseMessage(snapshot, restoreGoal = false) {
    const state = this.sessions.get(snapshot.ownerSessionID);
    const profile =
      snapshot.phase === FLOW_PHASES.BUILD &&
      state &&
      this.config.enableBaseline &&
      this.getSessionMode(state) !== RUNTIME_MODES.SHADOW
        ? this.composer.getProfilePrompt(this.getSessionProfile(state))
        : null;
    const guidance = this.composer.getFlowPhasePrompt(restoreGoal ? snapshot : { ...snapshot, goal: "" });
    const text = [guidance, profile].filter(Boolean).join("\n\n");
    const replaces = this.config.language === "en"
      ? "This replaces earlier phase guidance."
      : "本阶段指引取代此前的阶段指引。";
    return `<ea-flow round="${snapshot.round}" phase="${snapshot.phase}">\n${replaces}\n${text}\n</ea-flow>`;
  }

  formatAgentsList(sessionID) {
    return formatAgentsList(this, sessionID);
  }

  formatHelp() {
    return formatHelp();
  }

  formatStatus(sessionID, includeFlow = true) {
    return formatStatus(this, sessionID, includeFlow);
  }
}
