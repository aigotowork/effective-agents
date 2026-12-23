import { FLOW_PHASES, INJECTION_TARGETS, PROFILES, RUNTIME_MODES, normalizeConfig } from "../contracts.js";
import { EXEC_TOOLS, EfficiencyPolicy, isBatchShellCommand } from "../domain/EfficiencyPolicy.js";
import { FlowState, flowReceipt } from "../domain/FlowState.js";
import {
  estimateTokens,
  extractMessageText,
  formatTokenCount,
  isCheckpointMessage,
  pruneHookMessages,
  safePruneLimit,
  segmentHookMessages,
} from "../domain/ContextPruner.js";
import { InterventionComposer } from "../domain/InterventionComposer.js";
import {
  buildGuardAlertPayload,
  buildSessionHudSnapshot,
  buildSessionTracePayload,
} from "../domain/HudFormatter.js";
import { SessionEfficiencyState } from "../domain/SessionEfficiencyState.js";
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
import { SubagentRegistry } from "./SubagentRegistry.js";
import { TelemetryRecorder } from "./TelemetryRecorder.js";

const MAX_TRACKED_SESSIONS = 200;

function userTextMessage(text) {
  return { role: "user", content: [{ type: "text", text }] };
}

/**
 * Inject a directive into an outgoing OpenCode V2 context hook event.
 * Prefers appending to the tail of `event.messages` to preserve KV prompt cache
 * on the entire static prefix.
 * @param {any} event
 * @param {string} directive
 * @param {"messages-tail"|"system"} target
 * @returns {"messages-tail"|"system"|"none"}
 */
function injectDirective(event, directive, target) {
  if (target === INJECTION_TARGETS.MESSAGES_TAIL && Array.isArray(event.messages)) {
    const last = event.messages[event.messages.length - 1];
    if (last && last.role === "user") {
      if (typeof last.content === "string") {
        last.content = `${last.content}\n\n${directive}`;
        return INJECTION_TARGETS.MESSAGES_TAIL;
      }
      if (Array.isArray(last.content)) {
        last.content.push({ type: "text", text: directive });
        return INJECTION_TARGETS.MESSAGES_TAIL;
      }
    }
    event.messages.push(userTextMessage(directive));
    return INJECTION_TARGETS.MESSAGES_TAIL;
  }

  if (Array.isArray(event.system)) {
    event.system.push({ type: "text", text: directive });
    return INJECTION_TARGETS.SYSTEM;
  }

  return "none";
}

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
    /** @type {Map<string, SessionEfficiencyState>} */
    this.sessions = new Map();
    this.registry = new SubagentRegistry();
    /** @type {((eventName: "hud_updated" | "guard_alert", payload: any) => void) | null} */
    this.hudListener = null;
    /** @type {((sessionID: string, directive: string, pending: any) => void) | null} */
    this.guardPersistListener = null;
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
    if (!this.hudListener || !sessionID) return;
    try {
      this.hudListener("hud_updated", this.getSessionHud(sessionID));
    } catch {
      // Never disrupt runtime hot path
    }
  }

  #emitGuardAlert(info) {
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
    let state = this.sessions.get(sessionID);
    if (!state) {
      if (this.sessions.size >= MAX_TRACKED_SESSIONS) {
        let oldestID = null;
        let oldestTs = Infinity;
        for (const [id, s] of this.sessions.entries()) {
          if (s.lastActivityAt < oldestTs) {
            oldestTs = s.lastActivityAt;
            oldestID = id;
          }
        }
        if (oldestID) this.sessions.delete(oldestID);
      }
      state = new SessionEfficiencyState(sessionID, options);
      state.flow = new FlowState(this.config.projectDir, {
        sessionID,
        defaultGateMode: this.config.flowGateMode,
      });
      this.sessions.set(sessionID, state);
    } else if (options.isSubagent) {
      state.isSubagent = true;
    }
    const parentID = options.parentID || state.parentID || this.registry.getSession(sessionID)?.parentID;
    if (parentID && !state.inheritedProfile) {
      state.parentID = parentID;
      state.isSubagent = true;
      const parent = this.sessions.get(parentID);
      const team =
        !parent?.isSubagent &&
        this.isSessionEnabled(parent) &&
        this.getSessionMode(parent) === RUNTIME_MODES.ENFORCE &&
        this.getSessionProfile(parent) === PROFILES.SPRINT_TEAM;
      state.inheritedProfile = team
        ? PROFILES.SPRINT
        : this.profile === PROFILES.SPRINT_TEAM
          ? PROFILES.STANDARD
          : this.profile;
    }
    state.lastActivityAt = Date.now();
    return state;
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
          this.sessions.delete(sessionID);
          this.registry.markDeleted(sessionID);
        }
        return null;
      }
      case "session.step.started": {
        if (!sessionID || !data.assistantMessageID) return null;
        const state = this.getOrCreateSession(sessionID);
        state.beginStep(data.assistantMessageID, data.agent || "unknown");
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
        const outcome = state.completeStep(
          {
            messageID: data.assistantMessageID,
            finish: data.finish,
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
          this.#emitGuardAlert({ sessionID, kind: "flat-input", totalInputTokens: step.totalInputTokens });
        }
        this.emitHudUpdate(sessionID);
        return outcome;
      }
      default:
        return null;
    }
  }

  /**
   * Restore a persisted prune watermark (e.g. loaded from `ctx.storage` on plugin startup).
   * @param {string} sessionID
   * @param {any} pruneState
   */
  setSessionPruneState(sessionID, pruneState) {
    if (!sessionID || !pruneState || typeof pruneState !== "object") return;
    const state = this.getOrCreateSession(sessionID);
    state.pruneState = {
      pruneUpToTurn: Math.max(0, Math.floor(Number(pruneState.pruneUpToTurn) || 0)),
      keepRecent: Math.max(0, Math.floor(Number(pruneState.keepRecent) || 0)),
      compactionAnchorID: typeof pruneState.compactionAnchorID === "string" ? pruneState.compactionAnchorID : null,
      checkpointDigest: pruneState.checkpointDigest ?? null,
      ...(typeof pruneState.checkpointCount === "number" ? { checkpointCount: pruneState.checkpointCount } : {}),
      ...(typeof pruneState.pendingKeepRecent === "number" ? { pendingKeepRecent: pruneState.pendingKeepRecent } : {}),
      updatedAt: Number(pruneState.updatedAt) || Date.now(),
      preview: pruneState.preview,
    };
  }

  /**
   * Handle `ctx.session.hook("context")` immediately before a model call.
   * 0. If the user locked a `/ea-prune` watermark for this session, prune historical segments in-place.
   * 1. In `enforce` mode with `enableBaseline`, pushes the static baseline into `event.system`.
   * 2. If a runtime anti-pattern intervention is pending, injects it into `messages-tail` (or records in shadow).
   * @param {any} event
   * @returns {string | null} The injected runtime intervention directive (null if none or shadow).
   */
  handleContextHook(event) {
    if (!event || !event.sessionID) return null;
    const state = this.getOrCreateSession(event.sessionID);

    // Layer 0: user-requested deterministic context pruning (view-level, non-destructive)
    if (state?.pruneState && Array.isArray(event.messages) && event.messages.length > 0) {
      const seg = segmentHookMessages(event.messages);
      if (typeof state.pruneState.pendingKeepRecent === "number") {
        const keepRecent = Math.max(0, state.pruneState.pendingKeepRecent);
        state.pruneState = {
          pruneUpToTurn: safePruneLimit(seg, keepRecent),
          compactionAnchorID: seg.compactionAnchorID,
          checkpointDigest: seg.checkpointDigest,
          keepRecent,
          checkpointCount: seg.checkpointCount,
          updatedAt: Date.now(),
        };
      }
      // Some hosts strip message IDs in the hook. Only accept the same checkpoint summary then.
      const sameCheckpoint = seg.checkpointCount && !seg.compactionAnchorID
        ? !!seg.checkpointDigest && seg.checkpointDigest === state.pruneState.checkpointDigest
        : (state.pruneState.compactionAnchorID ?? null) === seg.compactionAnchorID &&
          (seg.checkpointCount > 0 || !state.pruneState.checkpointDigest);
      const checkpointReset =
        !sameCheckpoint ||
        (typeof state.pruneState.checkpointCount === "number" &&
          seg.checkpointCount > state.pruneState.checkpointCount) ||
        (seg.checkpointCount > 0 && seg.realTurnCount < state.pruneState.pruneUpToTurn);
      if (checkpointReset) {
        this.telemetry.record({ kind: "prune.reset", sessionID: event.sessionID, reason: "compaction" });
        state.pruneState = null;
        state.lastPruneStats = null;
      } else if (state.pruneState.pruneUpToTurn > 0 && seg.realTurnCount >= state.pruneState.pruneUpToTurn) {
        if (typeof state.pruneState.checkpointCount !== "number") {
          state.pruneState.checkpointCount = seg.checkpointCount;
        }
        const limit = safePruneLimit(seg, state.pruneState.keepRecent);
        const pruneUpToTurn = Math.min(state.pruneState.pruneUpToTurn, limit);
        const pruned = pruneHookMessages(event.messages, { pruneUpToTurn }, {
          language: this.config.language,
        });
        if (!state.lastPruneStats && state.pruneState.trackApplication) {
          const prior = Math.min(state.pruneState.preview?.prior || 0, pruneUpToTurn);
          const previous = prior
            ? pruneHookMessages(event.messages, { pruneUpToTurn: prior }, { language: this.config.language }).stats
            : null;
          const beforeTokens = previous?.afterTokens ?? pruned.stats.beforeTokens;
          const savedTokens = Math.max(0, beforeTokens - pruned.stats.afterTokens);
          this.recordCommandTelemetry(event.sessionID, "prune-set", {
            keepRecent: state.pruneState.keepRecent,
            prunedTurns: Math.max(0, pruned.stats.prunedTurns - (previous?.prunedTurns || 0)),
            removedToolCalls: Math.max(0, pruned.stats.removedToolCalls - (previous?.removedToolCalls || 0)),
            beforeTokens,
            afterTokens: pruned.stats.afterTokens,
            savedTokens,
            savedPct: beforeTokens ? Math.round((savedTokens * 100) / beforeTokens) : 0,
          });
        }
        event.messages.splice(0, event.messages.length, ...pruned.messages);
        state.lastPruneStats = pruned.stats;
      }
    }

    // Push live pending input-delta into the rolling 3-slot HUD queue before model call
    if (Array.isArray(event.messages) && event.messages.length > 0) {
      let curEst = 0;
      for (const m of event.messages) curEst += estimateTokens(m?.content ?? m);
      const pendingDelta = state.lastContextEstTokens !== null
        ? curEst - state.lastContextEstTokens
        : curEst;
      state.lastContextEstTokens = curEst;
      state.pushPendingInputIo(pendingDelta);
      this.emitHudUpdate(event.sessionID);
    }

    if (!this.isSessionEnabled(state)) return null;
    if (state && this.config.ignoreSubagents && state.isSubagent) return null;

    const sessionMode = this.getSessionMode(state);
    const isShadow = sessionMode === RUNTIME_MODES.SHADOW;

    if (!isShadow && !state.isSubagent && state.flow.active && Array.isArray(event.messages)) {
      this.#restorePhaseAfterHistoryLoss(state, event.messages);
    }

    // Layer 1: ONLY static KV-cache-friendly baseline goes into `event.system`.
    if (!isShadow && this.config.enableBaseline && Array.isArray(event.system)) {
      const baseline = this.composer.getBaseline();
      const hasBaseline = event.system.some(
        (part) => part && typeof part.text === "string" && part.text === baseline,
      );
      if (!hasBaseline) {
        event.system.push({ type: "text", text: baseline });
      }
    }

    if (!isShadow && this.config.enableBaseline && !state.flow.active && Array.isArray(event.messages)) {
      const activeProfile = this.getSessionProfile(state);
      const profilePrompt = this.composer.getProfilePrompt(activeProfile, state.isSubagent);
      if (profilePrompt) {
        const wrappedProfile = `<ea-profile name="${activeProfile}">\n${profilePrompt}\n</ea-profile>`;
        injectDirective(event, wrappedProfile, INJECTION_TARGETS.MESSAGES_TAIL);
      }
    }

    // Layer 2 & 3: runtime targeted intervention
    if (!this.config.enableRuntimeGuard || !state) return null;

    const curInputTokens = state.previousTotalInputTokens || 0;
    if (this.config.pruneReminderTokens > 0 && curInputTokens > 0 && curInputTokens < this.config.pruneReminderTokens) {
      state.pruneReminderArmed = true;
    }

    const pending = state.consumePendingIntervention({
      shadow: isShadow,
      cooldownSteps: this.config.cooldownSteps,
      policy: this.policy,
    });
    if (!pending) {
      if (
        !isShadow &&
        !state.isSubagent &&
        this.config.pruneReminderTokens > 0 &&
        state.pruneReminderArmed &&
        Array.isArray(event.messages) &&
        curInputTokens >= this.config.pruneReminderTokens
      ) {
        const seg = segmentHookMessages(event.messages);
        const watermarkTurn = state.pruneState?.pruneUpToTurn || 0;
        const unprunedOlderTurns = Math.max(0, seg.realTurnCount - 1 - watermarkTurn);
        if (unprunedOlderTurns >= this.config.pruneReminderMinTurns) {
          state.pruneReminderArmed = false;
          const hint =
            this.config.language === "en"
              ? `<ea-prune-hint>Context is ~${formatTokenCount(state.previousTotalInputTokens)} tokens with ${unprunedOlderTurns} prunable historical turns. Mention briefly at the end of your reply that /ea-prune (or /ea-prune all) can trim old tool outputs.</ea-prune-hint>`
              : `<ea-prune-hint>当前上下文约 ${formatTokenCount(state.previousTotalInputTokens)} tokens，有 ${unprunedOlderTurns} 个历史回合可无损剪枝。可在回复末尾简短提醒用户执行 /ea-prune（或 /ea-prune all）清理旧过程输出。</ea-prune-hint>`;
          injectDirective(event, hint, INJECTION_TARGETS.MESSAGES_TAIL);
          this.telemetry.record({
            kind: "prune.reminder",
            sessionID: event.sessionID,
            totalInputTokens: state.previousTotalInputTokens,
            unprunedOlderTurns,
          });
          this.#emitGuardAlert({
            sessionID: event.sessionID,
            kind: "prune-reminder",
            stepIndex: state.totalStepsObserved,
            totalInputTokens: state.previousTotalInputTokens,
            unprunedOlderTurns,
          });
          return hint;
        }
      }
      return null;
    }

    const directive = this.composer.compose(pending, state.isSubagent);
    if (isShadow) {
      this.telemetry.record({
        kind: "intervention.shadow",
        sessionID: event.sessionID,
        level: pending.level,
        pattern: pending.pattern,
        consecutiveLowSteps: pending.consecutiveLowSteps,
        reasons: pending.reasons,
        structuralSignals: pending.structuralSignals,
      });
      this.emitHudUpdate(event.sessionID);
      this.#emitGuardAlert({
        sessionID: event.sessionID,
        kind: "guard",
        level: pending.level,
        pattern: pending.pattern,
        reasons: pending.reasons,
        stepIndex: state.totalStepsObserved,
        totalInputTokens: state.previousTotalInputTokens || 0,
        shadow: true,
      });
      return null;
    }

    const injectedInto = injectDirective(event, directive, this.config.injectionTarget);
    if (this.guardPersistListener && event.sessionID) {
      try {
        this.guardPersistListener(event.sessionID, directive, pending);
      } catch {
        // Best-effort persistence into session history
      }
    }
    this.telemetry.record({
      kind: "intervention.enforced",
      sessionID: event.sessionID,
      level: pending.level,
      pattern: pending.pattern,
      injectedInto,
      consecutiveLowSteps: pending.consecutiveLowSteps,
      reasons: pending.reasons,
      structuralSignals: pending.structuralSignals,
    });
    this.emitHudUpdate(event.sessionID);
    this.#emitGuardAlert({
      sessionID: event.sessionID,
      kind: "guard",
      level: pending.level,
      pattern: pending.pattern,
      reasons: pending.reasons,
      stepIndex: state.totalStepsObserved,
      totalInputTokens: state.previousTotalInputTokens || 0,
      shadow: false,
    });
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
    state.pruneState = pendingWatermark;
    state.lastPruneStats = null;
    return { op: "set", value: pendingWatermark };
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

  // Anchor a lost handoff after older instructions, before the first unpruned
  // user turn. A growing tool tail must never move the recovery point.
  #restorePhaseAfterHistoryLoss(state, messages) {
    const checkpoint = messages.findLastIndex(isCheckpointMessage);
    if (checkpoint < 0 && !state.lastPruneStats) return;
    const flow = state.flow;
    const marker = `<ea-flow round="${flow.round}" phase="${flow.phase}">`;
    let needsGoal = checkpoint >= 0 && !!flow.goal && !extractMessageText(messages[checkpoint]).includes(flow.goal);
    let hasPhase = false;
    let firstUser = -1;
    let anchor = -1;
    for (let i = checkpoint + 1; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.role === "user") {
        const text = extractMessageText(msg);
        if (firstUser < 0 && text) firstUser = i;
        if (needsGoal && text.includes(flow.goal)) needsGoal = false;
        if (text.includes(marker)) hasPhase = true;
        if (text.includes("<ea-flow ") || text.includes("[ea-flow:")) anchor = -1;
        else if (anchor < 0 && text) anchor = i;
      }
      if (hasPhase && !needsGoal) return;
      if (!Array.isArray(msg.content)) continue;
      for (const part of msg.content) {
        if ((part.toolName || part.name) !== "ea_flow_advance") continue;
        const result = part.output ?? part.content ?? part.state?.content;
        const text = typeof result === "string" ? result : result?.value ?? extractMessageText({ content: result });
        if (typeof text === "string" && text.includes(marker)) {
          hasPhase = true;
          if (needsGoal && text.includes(flow.goal)) needsGoal = false;
        }
      }
      if (hasPhase && !needsGoal) return;
    }
    if (hasPhase) {
      if (needsGoal && firstUser >= 0) messages.splice(firstUser, 0, userTextMessage(flow.goal));
      return;
    }
    if (anchor >= 0 && flow.sync().active) {
      messages.splice(anchor, 0, userTextMessage(this.buildPhaseMessage(flow.getSnapshot(), needsGoal)));
    }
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
