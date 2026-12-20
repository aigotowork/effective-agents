import crypto from "node:crypto";
import { FLOW_PHASES, INJECTION_TARGETS, PROFILES, RUNTIME_MODES, normalizeConfig } from "../contracts.js";
import {
  EXEC_TOOLS,
  EfficiencyPolicy,
  READ_ONLY_TOOLS,
  WRITE_TOOLS,
  isBatchShellCommand,
  isReadOnlyShellCommand,
} from "../domain/EfficiencyPolicy.js";
import { FlowState } from "../domain/FlowState.js";
import {
  analyzeSessionContext,
  formatTokenCount,
  pruneHookMessages,
  segmentHookMessages,
} from "../domain/ContextPruner.js";
import { InterventionComposer } from "../domain/InterventionComposer.js";
import { SessionEfficiencyState } from "../domain/SessionEfficiencyState.js";
import { TelemetryRecorder } from "./TelemetryRecorder.js";

const MAX_TRACKED_SESSIONS = 200;
const EXPLICIT_NONZERO_EXIT_RE = /(?:^|\n)Exit code:\s*[1-9]\d*\b/;
const IMPLICIT_CONTENT_FAILURE_RE =
  /\bERR_ASSERTION\b|\bCommand failed\b|\bSyntaxError:|\bTypeError:|\bReferenceError:|\bAssertionError\b|Traceback \(most recent call last\):|\berror TS\d{4}:|\berror\[E\d{4}\]:|(?:^|\n)--- FAIL:|(?:^|\n)npm ERR!/;

/**
 * Detect non-zero exits or test/build failures inside `session.tool.success` payloads
 * for execution tools only (never read-only tools, and never stdout text matches on
 * read-only shell inspection commands like `git diff` or `rg`).
 * @param {string | null} toolName
 * @param {string | null} command
 * @param {unknown} content
 * @returns {boolean}
 */
function isImplicitExecFailure(toolName, command, content) {
  if (!toolName || !EXEC_TOOLS.has(String(toolName).toLowerCase())) return false;
  if (!Array.isArray(content)) return false;
  const text = content
    .map((part) => (part && typeof part.text === "string" ? part.text : ""))
    .join("\n");
  if (EXPLICIT_NONZERO_EXIT_RE.test(text)) return true;
  if (isReadOnlyShellCommand(command)) return false;
  return IMPLICIT_CONTENT_FAILURE_RE.test(text);
}

/**
 * Extract a normalized, intent-scoped target identifier (`read:<path>[@offset:limit]`,
 * `write:<path>`, `cmd:<label>#<hash>`) so healthy read->edit sequences and paginated
 * reads of large files never falsely trigger repeated-target thrashing, while repeated
 * identical reads, repeated writes, or repeated commands do.
 * @param {string | null} toolName
 * @param {Record<string, unknown> | undefined} input
 * @returns {string | null}
 */
function extractToolTarget(toolName, input) {
  if (!input || typeof input !== "object") return null;
  const lower = toolName ? String(toolName).toLowerCase() : "";
  const scope = WRITE_TOOLS.has(lower)
    ? "write"
    : READ_ONLY_TOOLS.has(lower)
      ? "read"
      : "target";

  for (const key of ["path", "filePath", "file", "uri", "target", "url"]) {
    const val = input[key];
    if (typeof val === "string" && val.trim().length > 0) {
      const base = val.trim();
      if (scope === "read" && (input.offset !== undefined || input.limit !== undefined)) {
        const offset = input.offset ?? "";
        const limit = input.limit ?? "";
        return `read:${base}@${offset}:${limit}`;
      }
      return `${scope}:${base}`;
    }
  }
  if (typeof input.command === "string" && input.command.trim().length > 0) {
    const normalized = input.command.trim().replace(/\s+/g, " ");
    const hash = crypto.createHash("sha1").update(normalized).digest("hex").slice(0, 8);
    const label = normalized.slice(0, 32);
    return `cmd:${label}#${hash}`;
  }
  return null;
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
    event.messages.push({
      role: "user",
      content: [{ type: "text", text: directive }],
    });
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
 *  3. Targeted tail-injected interventions + shadow-mode JSONL telemetry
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
    this.flow = new FlowState(this.config.projectDir);
    this.telemetry = new TelemetryRecorder(this.config.telemetryLogPath);
    /** @type {Map<string, SessionEfficiencyState>} */
    this.sessions = new Map();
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
   * Subagents automatically downgrade `sprint-team` to `standard` so worker agents
   * focus on implementing their assigned module instead of recursively spawning teams.
   * @param {SessionEfficiencyState | null | undefined} state
   * @returns {"standard" | "sprint" | "sprint-team"}
   */
  getSessionProfile(state) {
    const resolved = state && state.profileOverride ? state.profileOverride : this.profile;
    if (state?.isSubagent && resolved === PROFILES.SPRINT_TEAM) {
      return PROFILES.STANDARD;
    }
    return resolved;
  }

  /**
   * @param {string} sessionID
   * @param {{ isSubagent?: boolean }} [options]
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
      this.sessions.set(sessionID, state);
    } else if (options.isSubagent) {
      state.isSubagent = true;
    }
    state.lastActivityAt = Date.now();
    return state;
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
        const isSubagent = Boolean(data.parentID);
        this.getOrCreateSession(sessionID, { isSubagent });
        return null;
      }
      case "session.deleted": {
        if (sessionID) this.sessions.delete(sessionID);
        return null;
      }
      case "session.step.started": {
        if (!sessionID || !data.assistantMessageID) return null;
        const state = this.getOrCreateSession(sessionID);
        state.beginStep(data.assistantMessageID, data.agent || "unknown");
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
        state.recordToolEvent(data.assistantMessageID, {
          callID,
          toolName: resolvedToolName || undefined,
          target: extractToolTarget(resolvedToolName, data.input),
          command,
          failed: false,
          isScriptBatch,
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
        if (!this.config.enableRuntimeGuard || !sessionID || !data.assistantMessageID) {
          return null;
        }
        const state = this.getOrCreateSession(sessionID);
        if (!this.isSessionEnabled(state)) return null;
        if (this.config.ignoreSubagents && state.isSubagent) return null;
        const sessionMode = this.getSessionMode(state);
        const sessionProfile = this.getSessionProfile(state);
        const flowSnap = this.flow.active ? this.flow.getSnapshot() : null;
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
        this.telemetry.record({
          kind: "step.ended",
          sessionID,
          mode: sessionMode,
          messageID: outcome.step.messageID,
          agent: outcome.step.agent,
          finish: outcome.step.finish,
          outputTokens: outcome.step.outputTokens,
          inputDeltaTokens: outcome.step.inputDeltaTokens,
          totalInputTokens: outcome.step.totalInputTokens,
          toolCount: outcome.step.toolCount,
          toolNames: outcome.step.toolNames,
          failedToolCount: outcome.step.failedToolCount,
          exempt: outcome.evaluation.exempt,
          batched: outcome.evaluation.batched,
          lowEfficiency: outcome.evaluation.lowEfficiency,
          reasons: outcome.evaluation.reasons,
          structuralSignals: outcome.structural.signals,
          consecutiveLowSteps: state.consecutiveLowSteps,
          suppressedByCooldown: outcome.suppressedByCooldown,
          preIntervention: outcome.preIntervention,
          queuedLevel: outcome.intervention?.level ?? 0,
          queuedPattern: outcome.intervention?.pattern ?? "none",
        });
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
      ...(typeof pruneState.checkpointCount === "number" ? { checkpointCount: pruneState.checkpointCount } : {}),
      ...(typeof pruneState.pendingKeepRecent === "number" ? { pendingKeepRecent: pruneState.pendingKeepRecent } : {}),
      updatedAt: Number(pruneState.updatedAt) || Date.now(),
    };
  }

  /**
   * Handle `ctx.session.hook("context")` immediately before a model call.
   * 0. If the user locked a `/ea prune` watermark for this session, prune historical turns in-place.
   * 1. In `enforce` mode with `enableBaseline`, pushes the static baseline into `event.system`.
   * 2. If a runtime anti-pattern intervention is pending, injects it into `messages-tail` (or records in shadow).
   * @param {any} event
   * @returns {string | null} The injected runtime intervention directive (null if none or shadow).
   */
  handleContextHook(event) {
    if (!event || !event.sessionID) return null;
    const state = this.sessions.get(event.sessionID);

    // Layer 0: user-requested deterministic context pruning (view-level, non-destructive)
    if (state?.pruneState && Array.isArray(event.messages) && event.messages.length > 0) {
      const seg = segmentHookMessages(event.messages);
      if (typeof state.pruneState.pendingKeepRecent === "number") {
        const keepRecent = Math.max(0, state.pruneState.pendingKeepRecent);
        state.pruneState = {
          pruneUpToTurn: Math.max(0, seg.realTurnCount - keepRecent),
          keepRecent,
          checkpointCount: seg.checkpointCount,
          updatedAt: Date.now(),
        };
      }
      const checkpointReset =
        (typeof state.pruneState.checkpointCount === "number" &&
          seg.checkpointCount > state.pruneState.checkpointCount) ||
        (state.pruneState.pruneUpToTurn > 0 && seg.realTurnCount < state.pruneState.pruneUpToTurn);
      if (checkpointReset) {
        state.pruneState = null;
        state.lastPruneStats = null;
      } else if (state.pruneState.pruneUpToTurn > 0) {
        if (typeof state.pruneState.checkpointCount !== "number") {
          state.pruneState.checkpointCount = seg.checkpointCount;
        }
        const pruned = pruneHookMessages(event.messages, state.pruneState, {
          language: this.config.language,
        });
        event.messages.splice(0, event.messages.length, ...pruned.messages);
        state.lastPruneStats = pruned.stats;
      }
    }

    if (!this.isSessionEnabled(state)) return null;
    if (state && this.config.ignoreSubagents && state.isSubagent) return null;

    const sessionMode = this.getSessionMode(state);
    const isShadow = sessionMode === RUNTIME_MODES.SHADOW;

    // Layer 1: ONLY static KV-cache-friendly baseline goes into `event.system`.
    // Dynamic Profile (sprint / sprint-team) and Flow phase instructions are injected
    // into `messages-tail` so switching modes never invalidates the static system KV-Cache
    // or pollutes the default agent system prompt.
    if (!isShadow && this.config.enableBaseline && Array.isArray(event.system)) {
      const baseline = this.composer.getBaseline();
      const hasBaseline = event.system.some(
        (part) => part && typeof part.text === "string" && part.text === baseline,
      );
      if (!hasBaseline) {
        event.system.push({ type: "text", text: baseline });
      }
    }

    if (!isShadow && this.config.enableBaseline) {
      const activeProfile = this.getSessionProfile(state);
      const profilePrompt = this.composer.getProfilePrompt(activeProfile);
      if (profilePrompt) {
        const wrappedProfile = `<ea-profile name="${activeProfile}">\n${profilePrompt}\n</ea-profile>`;
        injectDirective(event, wrappedProfile, this.config.injectionTarget);
      }
      // Phase-aware soft workflow prompt (lead session only; subagents stay focused on assigned work)
      if (!state?.isSubagent) {
        const flowSnap = this.flow.sync().getSnapshot();
        const flowPrompt = this.composer.getFlowPhasePrompt(flowSnap);
        if (flowPrompt) {
          const wrappedFlow = `<ea-flow round="${flowSnap.round}" phase="${flowSnap.phase}">\n${flowPrompt}\n</ea-flow>`;
          injectDirective(event, wrappedFlow, this.config.injectionTarget);
        }
      }
    }

    // Layer 2 & 3: runtime targeted intervention
    if (!this.config.enableRuntimeGuard || !state) return null;

    const pending = state.consumePendingIntervention({
      shadow: isShadow,
      cooldownSteps: this.config.cooldownSteps,
      policy: this.policy,
    });
    if (!pending) {
      // Optional gentle high-context reminder when unpruned history grows large
      if (
        !isShadow &&
        !state.isSubagent &&
        this.config.pruneReminderTokens > 0 &&
        Array.isArray(event.messages) &&
        (state.previousTotalInputTokens || 0) >= this.config.pruneReminderTokens &&
        (state.previousTotalInputTokens || 0) >= (state.lastPruneReminderTokens || 0) + 40_000
      ) {
        const seg = segmentHookMessages(event.messages);
        const watermarkTurn = state.pruneState?.pruneUpToTurn || 0;
        const unprunedOlderTurns = Math.max(0, seg.realTurnCount - 1 - watermarkTurn);
        if (unprunedOlderTurns >= this.config.pruneReminderMinTurns) {
          state.lastPruneReminderTokens = state.previousTotalInputTokens;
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
          return hint;
        }
      }
      return null;
    }

    const directive = this.composer.compose(pending);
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
      return null;
    }

    const injectedInto = injectDirective(event, directive, this.config.injectionTarget);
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
    return directive;
  }

  /**
   * Parse and execute an `/ea` (or `/ea-*` / legacy `/effective-agents`) command.
   * Pure control/query commands return `dispatch: "synthetic"` (zero model turn via
   * `ctx.session.synthetic({ resume: false })`); task passthrough commands
   * (`/ea-sprint <task>`, `/ea-team <task>`) return `dispatch: "prompt"` with the clean user task.
   * @param {string | null | undefined} sessionID
   * @param {string} rawArgs
   * @param {{ sessionContext?: any[] | null }} [options]
   * @returns {{
   *   handled: true,
   *   dispatch: "synthetic" | "prompt",
   *   action: string,
   *   summary: string,
   *   promptText: string,
   *   persistPrune?: { op: "set" | "remove", value?: any }
   * }}
   */
  executeCommand(sessionID, rawArgs = "", options = {}) {
    const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
    const lower = trimmed.toLowerCase();
    const state = sessionID ? this.getOrCreateSession(sessionID) : null;

    const syntheticResult = (action, summary, extra = {}) => ({
      handled: true,
      dispatch: "synthetic",
      action,
      summary,
      promptText: summary,
      ...extra,
    });

    if (lower === "help" || lower === "-h" || lower === "--help" || lower === "?") {
      return syntheticResult("help", this.formatHelp());
    }

    if (lower === "off" || lower === "disable") {
      if (state) {
        state.enabledOverride = false;
        state.resetStreak();
      } else {
        this.enabled = false;
      }
      return syntheticResult("off", "[ea] 已关闭当前会话的效率守卫。");
    }

    if (lower === "on" || lower === "enable") {
      if (state) {
        state.enabledOverride = true;
      } else {
        this.enabled = true;
      }
      const mode = this.getSessionMode(state);
      return syntheticResult("on", `[ea] 已开启当前会话的效率守卫（mode=${mode}）。`);
    }

    if (lower === "shadow") {
      if (state) {
        state.enabledOverride = true;
        state.modeOverride = RUNTIME_MODES.SHADOW;
      } else {
        this.enabled = true;
        this.mode = RUNTIME_MODES.SHADOW;
      }
      return syntheticResult("shadow", "[ea] 当前会话已切换为 shadow 观测模式（仅记录遥测，不注入提示）。");
    }

    if (lower === "enforce") {
      if (state) {
        state.enabledOverride = true;
        state.modeOverride = RUNTIME_MODES.ENFORCE;
      } else {
        this.enabled = true;
        this.mode = RUNTIME_MODES.ENFORCE;
      }
      return syntheticResult("enforce", "[ea] 当前会话已切换为 enforce 拦截模式。");
    }

    // Standard profile switch (aliases: standard | std | sprint off | team off)
    if (
      lower === "standard" ||
      lower === "std" ||
      lower === "sprint off" ||
      lower === "team off" ||
      lower === "sprint-team off"
    ) {
      if (state) {
        state.profileOverride = PROFILES.STANDARD;
        state.onNewUserTurn();
      } else {
        this.profile = PROFILES.STANDARD;
      }
      return syntheticResult("profile-standard", "[ea] 当前会话已切回 standard 日常模式。");
    }

    // Sprint profile: `/ea-sprint` or `/ea-sprint <task>` (switch + optional immediate clean task run)
    if (lower === "sprint" || lower === "sprint on" || lower === "profile sprint" || lower.startsWith("sprint ")) {
      if (state) {
        state.profileOverride = PROFILES.SPRINT;
        state.onNewUserTurn();
      } else {
        this.profile = PROFILES.SPRINT;
      }
      const task = lower === "sprint" || lower === "sprint on" || lower === "profile sprint"
        ? ""
        : trimmed.slice(6).trim();
      const summary = `[ea] 当前会话已开启 sprint 单 Agent 冲刺模式（预算 ${this.config.sprintBudgetSteps} 步，随出站尾指令生效）。`;
      if (task) {
        return {
          handled: true,
          dispatch: "prompt",
          action: "sprint-on",
          summary,
          promptText: task,
        };
      }
      return syntheticResult("sprint-on", summary);
    }

    // Team profile: `/ea-team` or `/ea-team <task>` (switch + optional immediate clean task run)
    const teamMatch = trimmed.match(/^(?:profile\s+)?(?:sprint-team|team)(?:\s+(.*))?$/i);
    if (teamMatch) {
      if (state) {
        state.profileOverride = PROFILES.SPRINT_TEAM;
        state.onNewUserTurn();
      } else {
        this.profile = PROFILES.SPRINT_TEAM;
      }
      const rest = (teamMatch[1] || "").trim();
      const task = rest.toLowerCase() === "on" ? "" : rest;
      const summary = `[ea] 当前会话已开启 sprint-team 团队并发冲刺模式（预算 ${this.config.sprintTeamBudgetSteps} 轮主控，随出站尾指令生效）。`;
      if (task) {
        return {
          handled: true,
          dispatch: "prompt",
          action: "sprint-team-on",
          summary,
          promptText: task,
        };
      }
      return syntheticResult("sprint-team-on", summary);
    }

    // Context pruning: `/ea-prune [all | <N> | off | status]`
    if (lower === "prune" || lower.startsWith("prune ")) {
      return this.#handlePruneCommand(trimmed.slice(5).trim(), state, options.sessionContext || null);
    }

    // Mode control alias: `/ea-mode [enforce | shadow | off | on | reset]`
    if (lower === "mode" || lower.startsWith("mode ")) {
      const modeArg = trimmed.slice(4).trim();
      if (!modeArg) {
        return syntheticResult("status", this.formatStatus(sessionID));
      }
      return this.executeCommand(sessionID, modeArg, options);
    }

    // Flow shortcuts: `/ea-next`, `/ea-audit ...`, `/ea-spike ...`, and `/ea-flow ...`
    if (lower === "next" || lower.startsWith("next ")) {
      return this.#handleFlowCommand(trimmed, state);
    }
    if (lower === "audit" || lower.startsWith("audit ")) {
      return this.#handleFlowCommand(trimmed, state);
    }
    if (lower === "spike" || lower.startsWith("spike ")) {
      return this.#handleFlowCommand(trimmed, state);
    }
    if (lower === "flow" || lower.startsWith("flow ")) {
      return this.#handleFlowCommand(trimmed.slice(4).trim(), state);
    }

    if (lower === "reset") {
      state?.resetStreak();
      return syntheticResult("reset", "[ea] 已重置当前会话的低效计数与冷却状态。");
    }

    return syntheticResult("status", this.formatStatus(sessionID));
  }

  /**
   * Handle inline user control commands inside `ctx.session.hook("prompt")`,
   * and reset stale turn-scoped state when a regular user prompt starts a new turn.
   * Accepts the configured `commandPrefix` (default `/ea`) plus legacy `/effective-agents`.
   * @param {any} event
   * @returns {{ handled: boolean, action?: string, summary?: string }}
   */
  handlePromptHook(event) {
    const text = event?.prompt?.text;
    if (typeof text !== "string") return { handled: false };

    const trimmed = text.trim();
    // Support `/ea-<subcommand> [args]` inline fallback as well as `/ea [args]` and `/effective-agents [args]`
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
        this.sessions.get(event.sessionID)?.onNewUserTurn();
      }
      return { handled: false };
    }

    const rawArgs = trimmed.slice(matchedPrefix.length).trim();
    const res = this.executeCommand(event.sessionID, rawArgs);
    event.prompt.text = res.promptText;
    return { handled: true, dispatch: res.dispatch, action: res.action, summary: res.summary };
  }

  #handleFlowCommand(rawArgs, state = null) {
    this.flow.sync();
    const trimmed = rawArgs.trim();
    if (!trimmed || trimmed.toLowerCase() === "status") {
      const status = this.flow.formatStatus();
      return {
        handled: true,
        dispatch: "synthetic",
        action: "flow-status",
        summary: status,
        promptText: status,
      };
    }

    const parts = trimmed.split(/\s+/);
    const sub = parts[0].toLowerCase();
    const rest = trimmed.slice(parts[0].length).trim();

    if (sub === "audit") {
      const p0Match = rest.match(/p0\s*[:=]\s*(\d+)/i);
      const p1Match = rest.match(/p1\s*[:=]\s*(\d+)/i);
      const p2Match = rest.match(/p2\s*[:=]\s*(\d+)/i);
      let p0 = p0Match ? Number(p0Match[1]) : null;
      let p1 = p1Match ? Number(p1Match[1]) : null;
      let p2 = p2Match ? Number(p2Match[1]) : 0;
      // Also accept positional shorthand: `/ea-audit 0 1 [2]`
      if (p0 === null || p1 === null) {
        const nums = rest.match(/^(\d+)\s+(\d+)(?:\s+(\d+))?$/);
        if (nums) {
          p0 = Number(nums[1]);
          p1 = Number(nums[2]);
          p2 = nums[3] !== undefined ? Number(nums[3]) : 0;
        }
      }
      if (p0 === null || p1 === null) {
        const parsed = this.flow.parseAuditCountsFromReport();
        if (parsed) {
          p0 = parsed.p0;
          p1 = parsed.p1;
          p2 = parsed.p2;
        }
      }
      if (p0 === null || p1 === null) {
        const summary = "[ea] 用法：/ea-audit <p0> <p1> [p2]（或 p0=0 p1=0），也支持从盲评报告自动读取。";
        return {
          handled: true,
          dispatch: "synthetic",
          action: "flow-audit-invalid",
          summary,
          promptText: summary,
        };
      }
      const snap = this.flow.recordAudit({ p0, p1, p2 });
      const verdict =
        snap.audit.p0 === 0 && snap.audit.p1 === 0
          ? "已满足收敛条件（P0=0, P1=0），执行 /ea-next 将进入 SHIP。"
          : "存在阻断项，执行 /ea-next 将开启下一轮回流 DESIGN。";
      const summary = `[ea] 已记录 Round ${snap.round} 盲评计数（P0=${snap.audit.p0}, P1=${snap.audit.p1}, P2=${snap.audit.p2}）。${verdict}`;
      return {
        handled: true,
        dispatch: "synthetic",
        action: "flow-audit",
        summary,
        promptText: summary,
      };
    }

    if (sub === "next") {
      const force = /--force\b/.test(rest);
      const res = this.flow.advance({ force });
      if (!res.ok) {
        const summary =
          res.reason === "audit_counts_required"
            ? "[ea] TRIAGE 推进前需盲评计数：请执行 /ea-audit 0 0（或在盲评报告写入 Audit Summary: P0=0, P1=0），或 /ea-next --force 强制进入 SHIP。"
            : "[ea] 当前没有激活的工作流，请先执行 /ea-flow <目标>。";
        return {
          handled: true,
          dispatch: "synthetic",
          action: "flow-next-blocked",
          summary,
          promptText: summary,
        };
      }
      const autoNote = res.autoParsed ? "（已自动读取盲评报告计数）" : "";
      const summary = res.completed
        ? `[ea] 交付工作流已完成（Round ${res.snapshot.round} SHIP 收口）。`
        : `[ea] 工作流已推进至 Round ${res.snapshot.round} · ${res.snapshot.phase.toUpperCase()}${autoNote}。`;
      return {
        handled: true,
        dispatch: "synthetic",
        action: "flow-next",
        summary,
        promptText: summary,
      };
    }

    if (sub === "spike") {
      const segments = rest.split("|").map((s) => s.trim());
      const hypothesis = segments[0] || "";
      const winMetric = segments[1] || "";
      const snap = this.flow.startSpike({
        hypothesis,
        winMetric,
        budgetSteps: this.config.spikeBudgetSteps,
      });
      if (state) state.onNewUserTurn();
      const summary = `[ea] 已启动隔离范式实验 SPIKE s${snap.spike.id}（预算 ${snap.spike.budgetSteps} 步，报告：${snap.spike.reportPath}${hypothesis ? `，假设：${hypothesis}` : ""}）。`;
      return {
        handled: true,
        dispatch: "synthetic",
        action: "flow-spike",
        summary,
        promptText: summary,
      };
    }

    if (sub === "stop" || sub === "off") {
      this.flow.stop();
      const summary = "[ea] 已暂停/关闭当前项目的交付工作流。";
      return {
        handled: true,
        dispatch: "synthetic",
        action: "flow-stop",
        summary,
        promptText: summary,
      };
    }

    // Default: `/ea-flow <目标>` (also accepts `flow start <目标>`) starts Round 1 DESIGN
    const goal = sub === "start" ? rest : trimmed;
    const snap = this.flow.start(goal);
    const summary = `[ea] 已启动交付工作流：Round ${snap.round} · DESIGN${snap.goal ? `（目标：${snap.goal}）` : ""}。状态文件：.ea/flow.json`;
    return {
      handled: true,
      dispatch: "synthetic",
      action: "flow-start",
      summary,
      promptText: summary,
    };
  }

  #handlePruneCommand(rawArgs, state = null, sessionContext = null) {
    const arg = (rawArgs || "").trim().toLowerCase();
    const isEn = this.config.language === "en";

    if (arg === "off" || arg === "undo" || arg === "clear" || arg === "reset") {
      if (state) {
        state.pruneState = null;
        state.lastPruneStats = null;
      }
      const summary = isEn
        ? "[ea] Context pruning disabled; full original session history restored."
        : "[ea] 已撤销上下文剪枝，下一次请求将恢复全量原始上下文。";
      return {
        handled: true,
        dispatch: "synthetic",
        action: "prune-off",
        summary,
        promptText: summary,
        persistPrune: { op: "remove" },
      };
    }

    if (arg === "status") {
      const ps = state?.pruneState;
      const stats = state?.lastPruneStats;
      const summary = !ps
        ? isEn
          ? "[ea] Context pruning is currently off for this session."
          : "[ea] 当前会话未开启上下文剪枝。"
        : isEn
          ? `[ea] Context pruning active: watermark <= Turn ${ps.pruneUpToTurn} (keep=${ps.keepRecent})${stats ? `, last saved ${formatTokenCount(stats.beforeTokens)} -> ${formatTokenCount(stats.afterTokens)} tokens (-${stats.savedPct}%)` : ""}.`
          : `[ea] 当前剪枝已开启：固定水位线 ≤ Turn ${ps.pruneUpToTurn}（保留最近 ${ps.keepRecent} 轮）${stats ? `，约 ${formatTokenCount(stats.beforeTokens)} → ${formatTokenCount(stats.afterTokens)} tokens（↓${stats.savedPct}%）` : ""}。撤销用 /ea-prune off。`;
      return {
        handled: true,
        dispatch: "synthetic",
        action: "prune-status",
        summary,
        promptText: summary,
      };
    }

    let keepRecent = 1;
    let modeLabel = isEn ? "standard prune (keep last 1 turn)" : "常规剪枝（保留最近 1 轮）";
    if (arg === "" || arg === "normal" || arg === "default") {
      keepRecent = 1;
    } else if (arg === "all" || arg === "super" || arg === "0") {
      keepRecent = 0;
      modeLabel = isEn ? "super prune (compress last turn too)" : "超级剪枝（含最近 1 轮）";
    } else if (/^\d+$/.test(arg)) {
      keepRecent = Number(arg);
      modeLabel = isEn
        ? `custom prune (keep last ${keepRecent} ${keepRecent === 1 ? "turn" : "turns"})`
        : `自定义剪枝（保留最近 ${keepRecent} 轮）`;
    } else {
      const summary = isEn
        ? "[ea] Usage: /ea-prune [all | <keep-turns> | off | status]"
        : "[ea] 用法：/ea-prune [all | <保留轮数> | off | status]";
      return {
        handled: true,
        dispatch: "synthetic",
        action: "prune-invalid",
        summary,
        promptText: summary,
      };
    }

    if (Array.isArray(sessionContext)) {
      const analysis = analyzeSessionContext(sessionContext, {
        keepRecent,
        language: this.config.language,
      });
      if (analysis.pruneUpToTurn <= 0) {
        const summary = isEn
          ? `[ea] Only ${analysis.totalRealTurns} user ${analysis.totalRealTurns === 1 ? "turn" : "turns"} so far (keep=${keepRecent}); nothing to prune yet. Use /ea-prune all to compress the latest turn too.`
          : `[ea] 当前仅有 ${analysis.totalRealTurns} 个有效回合（保留最近 ${keepRecent} 轮），暂无可剪枝的历史过程。如需连最近 1 轮也压缩，可执行 /ea-prune all。`;
        return {
          handled: true,
          dispatch: "synthetic",
          action: "prune-noop",
          summary,
          promptText: summary,
        };
      }

      const watermark = {
        pruneUpToTurn: analysis.pruneUpToTurn,
        keepRecent,
        compactionAnchorID: analysis.compactionAnchorID,
        updatedAt: Date.now(),
      };
      if (state) {
        state.pruneState = watermark;
        state.lastPruneStats = analysis;
        state.lastPruneReminderTokens = 0;
      }
      const summary = isEn
        ? `[ea] Applied ${modeLabel}: compressed ${analysis.prunedTurns} turns, removed ${analysis.removedToolCalls} tool calls, ~${formatTokenCount(analysis.beforeTokens)} -> ${formatTokenCount(analysis.afterTokens)} tokens (-${analysis.savedPct}%). Watermark locked (<= Turn ${analysis.pruneUpToTurn}); undo with /ea-prune off.`
        : `[ea] 已完成${modeLabel}：压缩 ${analysis.prunedTurns} 个历史回合，移除 ${analysis.removedToolCalls} 次工具调用，上下文约 ${formatTokenCount(analysis.beforeTokens)} → ${formatTokenCount(analysis.afterTokens)} tokens（↓${analysis.savedPct}%）。水位线已锁定（≤ Turn ${analysis.pruneUpToTurn}），撤销用 /ea-prune off。`;
      return {
        handled: true,
        dispatch: "synthetic",
        action: "prune-set",
        summary,
        promptText: summary,
        persistPrune: { op: "set", value: watermark },
      };
    }

    // Fallback when sessionContext is not preloaded (e.g. prompt hook path): lock on next context hook
    const pendingWatermark = {
      pruneUpToTurn: 0,
      keepRecent,
      pendingKeepRecent: keepRecent,
      updatedAt: Date.now(),
    };
    if (state) {
      state.pruneState = pendingWatermark;
      state.lastPruneReminderTokens = 0;
    }
    const summary = isEn
      ? `[ea] Scheduled ${modeLabel}; watermark will lock on the next model call. Undo with /ea-prune off.`
      : `[ea] 已开启${modeLabel}，将在下一次请求时锁定固定水位线。撤销用 /ea-prune off。`;
    return {
      handled: true,
      dispatch: "synthetic",
      action: "prune-set",
      summary,
      promptText: summary,
      persistPrune: { op: "set", value: pendingWatermark },
    };
  }

  formatHelp() {
    return [
      "Effective Agents (/ea-*) 命令速查",
      "────────────────────────────────",
      "/ea                           查看当前状态与活跃 Flow（也兼容 /ea <子命令>）",
      "/ea-prune [all | N | off]     无损剪枝历史过程（默认留近1轮 / all全压 / off撤销）",
      "/ea-sprint [任务]             单 Agent 10 步冲刺（附任务则立即执行）",
      "/ea-team [任务]               8 轮主从并发冲刺（附任务则立即执行）",
      "/ea-standard                  切回默认日常模式",
      "/ea-flow <目标 | stop>        启动或关闭项目交付流（Round 1 DESIGN）",
      "/ea-next [--force]            推进 Flow 下一阶段（TRIAGE 自动读盲评计数）",
      "/ea-audit <p0> <p1> [p2]      手动记录盲评计数（如 /ea-audit 0 1）",
      "/ea-spike <假设> [| 指标]     启动 6 步隔离实验（worktree）",
      "/ea-mode <enforce|shadow|off> 切换守卫模式（全量 / 仅观测 / 关闭 / reset）",
    ].join("\n");
  }

  formatStatus(sessionID) {
    const state = sessionID ? this.sessions.get(sessionID) : null;
    const snapshot = state?.getSnapshot() || null;
    const effectiveEnabled = this.isSessionEnabled(state);
    const effectiveMode = this.getSessionMode(state);
    const effectiveProfile = this.getSessionProfile(state);
    const lines = [
      `effective-agents: ${effectiveEnabled ? "enabled" : "disabled"} (mode=${effectiveMode}, profile=${effectiveProfile}, baseline=${this.config.enableBaseline}, runtime=${this.config.enableRuntimeGuard}, inject=${this.config.injectionTarget})`,
      `thresholds: output < ${this.config.minOutputTokens} tok, input_delta < ${this.config.minInputDeltaTokens} tok (${this.config.tokenMatchMode}), batch_exempt >= ${this.config.batchToolThreshold} tools`,
      `triggers: level1 >= ${this.config.consecutiveThreshold} steps, level2 >= ${this.config.escalationThreshold} steps, fail_window=${this.config.repeatedFailureThreshold}/${this.config.failureWindowSteps}, cooldown=${this.config.cooldownSteps}`,
    ];
    if (snapshot) {
      const patterns = Object.entries(snapshot.patternCounts)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ");
      lines.push(
        `session(${snapshot.sessionID}): steps=${snapshot.totalStepsObserved}, low_streak=${snapshot.consecutiveLowSteps}, cooldown=${snapshot.cooldownRemaining}, enforced=${snapshot.totalInterventions}, shadow=${snapshot.totalShadowTriggers}, suppressed=${snapshot.suppressedByCooldown}, patterns=[${patterns || "none"}]`,
      );
      if (snapshot.lastStep) {
        lines.push(
          `last_step: output=${snapshot.lastStep.outputTokens}, input_delta=${snapshot.lastStep.inputDeltaTokens ?? "n/a"}, tools=${snapshot.lastStep.toolCount}[${snapshot.lastStep.toolNames.join(",")}], failed=${snapshot.lastStep.failedToolCount}, finish=${snapshot.lastStep.finish}`,
        );
      }
    } else {
      lines.push("session: no steps recorded yet");
    }
    if (state?.pruneState && state.pruneState.pruneUpToTurn > 0) {
      const ps = state.pruneState;
      const st = state.lastPruneStats;
      lines.push(
        `prune: active (watermark <= Turn ${ps.pruneUpToTurn}, keep=${ps.keepRecent}${st ? `, saved=-${st.savedPct}%` : ""})`,
      );
    }
    if (this.flow.sync().active) {
      lines.push(this.flow.formatStatus());
    }
    return lines.join("\n");
  }
}
