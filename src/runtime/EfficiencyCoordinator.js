import crypto from "node:crypto";
import { FLOW_GATE_MODES, FLOW_PHASES, INJECTION_TARGETS, PROFILES, RUNTIME_MODES, normalizeConfig } from "../contracts.js";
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
import { SubagentRegistry } from "./SubagentRegistry.js";
import { TelemetryRecorder } from "./TelemetryRecorder.js";

const MAX_TRACKED_SESSIONS = 200;
const EXPLICIT_NONZERO_EXIT_RE = /(?:^|\n)Exit code:\s*[1-9]\d*\b/;
const IMPLICIT_CONTENT_FAILURE_RE =
  /\bERR_ASSERTION\b|\bCommand failed\b|\bSyntaxError:|\bTypeError:|\bReferenceError:|\bAssertionError\b|Traceback \(most recent call last\):|\berror TS\d{4}:|\berror\[E\d{4}\]:|(?:^|\n)--- FAIL:|(?:^|\n)npm ERR!/;

function countLines(str) {
  if (typeof str !== "string" || str.length === 0) return 0;
  let n = 1;
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) === 10) n += 1;
  }
  return n;
}

/**
 * Zero-I/O file & line-diff metrics extractor from tool call input arguments.
 * @param {string | null} toolName
 * @param {Record<string, unknown> | undefined} input
 * @returns {{ fileRead: string | null, fileWritten: string | null, linesAdded: number, linesDeleted: number }}
 */
function extractToolFileMetrics(toolName, input) {
  if (!toolName || !input || typeof input !== "object") {
    return { fileRead: null, fileWritten: null, linesAdded: 0, linesDeleted: 0 };
  }
  const lower = String(toolName).toLowerCase();
  const rawPath =
    typeof input.path === "string" ? input.path.trim()
    : typeof input.filePath === "string" ? input.filePath.trim()
    : typeof input.file === "string" ? input.file.trim()
    : null;

  if (lower === "read" || lower === "view_file") {
    return { fileRead: rawPath, fileWritten: null, linesAdded: 0, linesDeleted: 0 };
  }
  if (lower === "edit" || lower === "replace_file_content") {
    const oldText = typeof input.oldString === "string" ? input.oldString : (typeof input.TargetContent === "string" ? input.TargetContent : "");
    const newText = typeof input.newString === "string" ? input.newString : (typeof input.ReplacementContent === "string" ? input.ReplacementContent : "");
    const oldLines = countLines(oldText);
    const newLines = countLines(newText);
    const linesAdded = newLines >= oldLines ? newLines - oldLines : 0;
    const linesDeleted = oldLines > newLines ? oldLines - newLines : 0;
    // For in-place edits of same line count, count changed lines conservatively as modified (added+deleted)
    if (oldText !== newText && linesAdded === 0 && linesDeleted === 0 && newLines > 0) {
      const a = oldText.split("\n");
      const b = newText.split("\n");
      let diff = 0;
      for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
        if (a[i] !== b[i]) diff += 1;
      }
      return { fileRead: null, fileWritten: rawPath, linesAdded: diff, linesDeleted: diff };
    }
    return { fileRead: null, fileWritten: rawPath, linesAdded, linesDeleted };
  }
  if (lower === "write" || lower === "write_to_file") {
    const content = typeof input.content === "string" ? input.content : (typeof input.CodeContent === "string" ? input.CodeContent : "");
    return { fileRead: null, fileWritten: rawPath, linesAdded: countLines(content), linesDeleted: 0 };
  }
  if (lower === "apply_patch" || lower === "multiedit") {
    const patchText = typeof input.patch === "string" ? input.patch : (typeof input.patchText === "string" ? input.patchText : "");
    let linesAdded = 0;
    let linesDeleted = 0;
    if (patchText) {
      for (const line of patchText.split("\n")) {
        if (line.startsWith("+") && !line.startsWith("+++")) linesAdded += 1;
        else if (line.startsWith("-") && !line.startsWith("---")) linesDeleted += 1;
      }
    }
    return { fileRead: null, fileWritten: rawPath, linesAdded, linesDeleted };
  }
  return { fileRead: null, fileWritten: null, linesAdded: 0, linesDeleted: 0 };
}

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
    this.flow = new FlowState(this.config.projectDir, {
      defaultGateMode: this.config.flowGateMode,
    });
    this.telemetry = new TelemetryRecorder(this.config.telemetryLogPath, {
      maxBytes: this.config.telemetryMaxBytes,
    });
    /** @type {Map<string, SessionEfficiencyState>} */
    this.sessions = new Map();
    this.registry = new SubagentRegistry();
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
        const flowSnap = this.flow.isOwnedBy(sessionID) ? this.flow.getSnapshot() : null;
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
        (seg.checkpointCount > 0 && seg.realTurnCount < state.pruneState.pruneUpToTurn);
      if (checkpointReset) {
        this.telemetry.record({ kind: "prune.reset", sessionID: event.sessionID, reason: "compaction" });
        state.pruneState = null;
        state.lastPruneStats = null;
      } else if (state.pruneState.pruneUpToTurn > 0 && seg.realTurnCount >= state.pruneState.pruneUpToTurn) {
        if (typeof state.pruneState.checkpointCount !== "number") {
          state.pruneState.checkpointCount = seg.checkpointCount;
        }
        const pruned = pruneHookMessages(event.messages, state.pruneState, {
          language: this.config.language,
        });
        event.messages.splice(0, event.messages.length, ...pruned.messages);
        if (!state.lastPruneStats && state.pruneState.trackApplication) {
          this.recordCommandTelemetry(event.sessionID, "prune-set", {
            keepRecent: state.pruneState.keepRecent,
            prunedTurns: pruned.stats.prunedTurns,
            removedToolCalls: pruned.stats.removedToolCalls,
            beforeTokens: pruned.stats.beforeTokens,
            afterTokens: pruned.stats.afterTokens,
            savedTokens: Math.max(0, pruned.stats.beforeTokens - pruned.stats.afterTokens),
            savedPct: pruned.stats.savedPct,
          });
        }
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

    if (!isShadow && this.config.enableBaseline && Array.isArray(event.messages)) {
      const activeProfile = this.getSessionProfile(state);
      const profilePrompt = this.composer.getProfilePrompt(activeProfile);
      if (profilePrompt) {
        const wrappedProfile = `<ea-profile name="${activeProfile}">\n${profilePrompt}\n</ea-profile>`;
        injectDirective(event, wrappedProfile, INJECTION_TARGETS.MESSAGES_TAIL);
      }
      // Phase-aware soft workflow prompt (strictly bound to owner lead session; never leaks to unrelated sessions or subagents)
      if (!state?.isSubagent && this.flow.sync().isOwnedBy(event.sessionID)) {
        const flowSnap = this.flow.getSnapshot();
        const flowPrompt = this.composer.getFlowPhasePrompt(flowSnap);
        if (flowPrompt) {
          const wrappedFlow = `<ea-flow round="${flowSnap.round}" phase="${flowSnap.phase}">\n${flowPrompt}\n</ea-flow>`;
          injectDirective(event, wrappedFlow, INJECTION_TARGETS.MESSAGES_TAIL);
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

    const TRACKED_ACTIONS = new Set([
      "off",
      "on",
      "shadow",
      "enforce",
      "profile-standard",
      "sprint-on",
      "sprint-team-on",
      "prune-off",
      "flow-start",
      "flow-next",
      "flow-audit",
      "flow-spike",
      "flow-stop",
      "reset",
    ]);
    const syntheticResult = (action, summary, extra = {}) => {
      if (sessionID && TRACKED_ACTIONS.has(action)) {
        this.recordCommandTelemetry(sessionID, action);
      }
      return {
        handled: true,
        dispatch: "synthetic",
        action,
        summary,
        promptText: summary,
        ...extra,
      };
    };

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
        if (sessionID) this.recordCommandTelemetry(sessionID, "sprint-on", { hasTask: true });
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
        if (sessionID) this.recordCommandTelemetry(sessionID, "sprint-team-on", { hasTask: true });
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

    // Subagent listing: `/ea-agents` (also `/ea agents`)
    if (lower === "agents" || lower.startsWith("agents ")) {
      return syntheticResult("agents", this.formatAgentsList(sessionID));
    }

    // Direct steer messaging fallback (handled natively in server.js with ctx.session.prompt)
    if (lower === "send" || lower.startsWith("send ")) {
      return syntheticResult(
        "send-usage",
        "[ea] 用法：/ea-send #1 [#2|#all|#running] <指导消息>（支持 #编号、#别名、#all、#running、#idle、#parent；正文以 # 开头时用 -- 分隔）。",
      );
    }

    // Dashboard control: `/ea-dashboard [stop | status | --port <N>]` (also `/ea dashboard`)
    if (lower === "dashboard" || lower.startsWith("dashboard ")) {
      const dashArgs = trimmed.slice(9).trim();
      return syntheticResult("dashboard", `[ea] 正在处理效能遥测面板请求…`, {
        dashboardArgs: dashArgs,
      });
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
          ...(this.flow.isOwnedBy(event.sessionID) ? { flowPhase: this.flow.phase } : {}),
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
   * Schedule lossless cross-phase context pruning (keeps the current active turn intact).
   * @param {SessionEfficiencyState | null} state
   */
  #schedulePhaseAutoPrune(state) {
    if (!state || !this.config.flowAutoPrune) return null;
    const pendingWatermark = {
      pruneUpToTurn: 0,
      keepRecent: 1,
      pendingKeepRecent: 1,
      updatedAt: Date.now(),
    };
    state.pruneState = pendingWatermark;
    state.lastPruneReminderTokens = 0;
    return { op: "set", value: pendingWatermark };
  }

  /**
   * Execute a controlled lead-agent phase transition via the `ea_flow_advance` tool.
   * Enforces `gateMode` (`gates` / `auto` / `manual`), resets turn-scoped step counters,
   * schedules cross-phase auto-prune, and returns the next phase's prompt instructions.
   * @param {string | null | undefined} sessionID
   * @param {{ summary?: string, p0?: number, p1?: number, p2?: number }} [input]
   */
  executeFlowAdvanceTool(sessionID, input = {}) {
    const state = sessionID ? this.getOrCreateSession(sessionID) : null;
    if (state?.isSubagent) {
      return {
        ok: false,
        reason: "subagent_forbidden",
        text: "[ea] 子会话无权推进项目交付流，请将结果汇报给主控 Agent。",
      };
    }
    this.flow.sync();
    if (!this.flow.active) {
      return {
        ok: false,
        reason: "not_active",
        text: "[ea] 当前没有激活的项目交付流，无法推进。",
      };
    }
    if (!this.flow.isOwnedBy(sessionID)) {
      return {
        ok: false,
        reason: "session_not_owner",
        text: "[ea] 当前会话未开启交付流，无需调用此工具。如需接管其他会话的交付流，需用户执行 /ea-flow attach。",
      };
    }
    const res = this.flow.advanceByAgent({
      summary: input?.summary || "",
      p0: input?.p0,
      p1: input?.p1,
      p2: input?.p2,
      maxAutoRounds: this.config.flowMaxAutoRounds,
    });
    if (!res.ok) {
      if (res.reason === "human_gate_required" || res.reason === "manual_mode_human_gate") {
        const phaseUpper = (res.from || this.flow.phase).toUpperCase();
        const nextHint =
          res.from === FLOW_PHASES.TRIAGE
            ? "提示用户执行 /ea-next（收敛进 SHIP 或回流 DESIGN）或 /ea-spike <假设> | <指标>"
            : "提示用户执行 /ea-next（可附补充指令）推进下一阶段";
        return {
          ok: false,
          reason: res.reason,
          text: `[ea] 人工决策闸口（mode=${this.flow.gateMode}）：${phaseUpper} 阶段结束后需用户确认，禁止自动跳过。请简明汇报本阶段产物与关键取舍，并${nextHint}。`,
        };
      }
      if (res.reason === "max_auto_rounds_reached") {
        return {
          ok: false,
          reason: res.reason,
          text: `[ea] 已达到自动回流轮次上限（Round ${res.snapshot.round}/${res.maxAutoRounds}），当前仍有阻断项（P0=${res.snapshot.audit.p0}, P1=${res.snapshot.audit.p1}）。请停下向用户汇报根因与建议，等待用户决定 /ea-next 或 /ea-spike。`,
        };
      }
      if (res.reason === "audit_counts_required") {
        return {
          ok: false,
          reason: res.reason,
          text: "[ea] 推进前缺少盲评计数：请先在盲评报告首行写入 `Audit Summary: P0=<n>, P1=<n>, P2=<n>`，或在调用 `ea_flow_advance` 时传入 `p0` 和 `p1`。",
        };
      }
      return {
        ok: false,
        reason: res.reason || "not_active",
        text: "[ea] 当前没有激活的项目交付流，无法推进。",
      };
    }

    const persistPrune = this.#schedulePhaseAutoPrune(state);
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
        persistPrune,
        snapshot: res.snapshot,
        text: `[ea] 交付工作流已完成（Round ${res.snapshot.round} · SHIP 收口）。请向用户输出简洁交付清单并结束本轮。`,
      };
    }

    const nextPrompt = this.composer.getFlowPhasePrompt(res.snapshot) || "";
    const pruneNote = this.config.flowAutoPrune ? "（已预约跨阶段无损剪枝）" : "";
    return {
      ok: true,
      completed: false,
      persistPrune,
      snapshot: res.snapshot,
      text: [
        `[ea] 工作流已自动推进：Round ${res.snapshot.round} · ${String(res.from).toUpperCase()} → ${res.snapshot.phase.toUpperCase()}${pruneNote}。`,
        nextPrompt ? `\n<ea-flow round="${res.snapshot.round}" phase="${res.snapshot.phase}">\n${nextPrompt}\n</ea-flow>` : "",
      ].join("\n"),
    };
  }

  #handleFlowCommand(rawArgs, state = null) {
    this.flow.sync();
    const trimmed = rawArgs.trim();
    if (!trimmed || trimmed.toLowerCase() === "status") {
      const status = this.flow.formatStatus(state?.sessionID || null);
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

    if (sub === "attach" || sub === "resume") {
      const res = this.flow.attachSession(state?.sessionID || null);
      if (!res.ok) {
        const summary =
          res.reason === "not_active"
            ? "[ea] 当前项目没有激活的交付流可接管，请先执行 /ea-flow <目标>。"
            : "[ea] 无法识别当前会话 ID，无法接管交付流。";
        return {
          handled: true,
          dispatch: "synthetic",
          action: "flow-attach-failed",
          summary,
          promptText: summary,
        };
      }
      const snap = res.snapshot;
      const summary = `[ea] 当前会话已接管交付流：Round ${snap.round} · ${snap.phase.toUpperCase()}（mode=${snap.gateMode}${snap.goal ? `，目标：${snap.goal}` : ""}）。后续对话将自动注入本阶段指令。`;
      if (state) {
        this.recordCommandTelemetry(state.sessionID, "flow-attach", {
          round: snap.round,
          phase: snap.phase,
        });
      }
      return {
        handled: true,
        dispatch: "synthetic",
        action: "flow-attach",
        summary,
        promptText: summary,
      };
    }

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
      if (state) {
        this.recordCommandTelemetry(state.sessionID, "flow-audit", {
          round: snap.round,
          p0: snap.audit.p0,
          p1: snap.audit.p1,
          p2: snap.audit.p2,
        });
      }
      return {
        handled: true,
        dispatch: "synthetic",
        action: "flow-audit",
        summary,
        promptText: summary,
      };
    }

    if (sub === "mode") {
      const targetMode = rest.toLowerCase();
      if (!targetMode) {
        const summary = `[ea] 当前交付流门禁策略：${this.flow.gateMode}（可选：gates | auto | manual）。`;
        return {
          handled: true,
          dispatch: "synthetic",
          action: "flow-mode-status",
          summary,
          promptText: summary,
        };
      }
      const res = this.flow.setGateMode(targetMode);
      if (!res.ok) {
        const summary = "[ea] 用法：/ea-flow mode <gates | auto | manual>（gates=决策设闸流转自动，auto=全自动，manual=全手动）。";
        return {
          handled: true,
          dispatch: "synthetic",
          action: "flow-mode-invalid",
          summary,
          promptText: summary,
        };
      }
      const modeDesc =
        targetMode === FLOW_GATE_MODES.GATES
          ? "决策设闸、流转自动（DESIGN/TRIAGE 人工确认，BUILD→BLIND_AUDIT→TRIAGE 自动流转）"
          : targetMode === FLOW_GATE_MODES.AUTO
            ? `全自动推进（最多自动回流 ${this.config.flowMaxAutoRounds} 轮）`
            : "全手动推进（每阶段需 /ea-next）";
      const summary = `[ea] 交付流门禁策略已切换为 ${targetMode}：${modeDesc}。`;
      if (state) {
        this.recordCommandTelemetry(state.sessionID, "flow-mode", { gateMode: targetMode });
      }
      return {
        handled: true,
        dispatch: "synthetic",
        action: "flow-mode",
        summary,
        promptText: summary,
      };
    }

    if (sub === "next") {
      const force = /(?:^|\s)--force\b/.test(rest);
      const note = rest.replace(/(?:^|\s)--force\b/g, "").trim();
      if (this.flow.active && state?.sessionID && !this.flow.isOwnedBy(state.sessionID)) {
        this.flow.attachSession(state.sessionID);
      }
      const res = this.flow.advance({ force });
      if (!res.ok) {
        const summary =
          res.reason === "audit_counts_required"
            ? "[ea] TRIAGE 推进前需盲评计数：请执行 /ea-audit 0 0（或在盲评报告写入 Audit Summary: P0=0, P1=0），或 /ea-next --force 强制进入 SHIP。"
            : "[ea] 当前没有激活的工作流，请先执行 /ea-flow <目标>。（状态文件：.ea/flow.json）";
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
      if (state) {
        this.recordCommandTelemetry(state.sessionID, "flow-next", {
          round: res.snapshot.round,
          phase: res.snapshot.phase,
        });
      }
      if (res.completed) {
        return {
          handled: true,
          dispatch: "synthetic",
          action: "flow-next",
          summary,
          promptText: summary,
        };
      }
      const persistPrune = this.#schedulePhaseAutoPrune(state);
      if (state) state.onNewUserTurn();
      const phaseUpper = res.snapshot.phase.toUpperCase();
      const kickoff = note
        ? `推进至 Round ${res.snapshot.round} · ${phaseUpper}${autoNote}：${note}`
        : `推进至 Round ${res.snapshot.round} · ${phaseUpper}${autoNote}，开始执行本阶段任务。`;
      return {
        handled: true,
        dispatch: "prompt",
        action: "flow-next",
        summary,
        promptText: kickoff,
        ...(persistPrune ? { persistPrune } : {}),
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
        ownerSessionID: state?.sessionID || null,
      });
      if (state) state.onNewUserTurn();
      const summary = `[ea] 已启动隔离范式实验 SPIKE s${snap.spike.id}（预算 ${snap.spike.budgetSteps} 步，报告：${snap.spike.reportPath}${hypothesis ? `，假设：${hypothesis}` : ""}）。`;
      if (state) {
        this.recordCommandTelemetry(state.sessionID, "flow-spike", {
          spikeId: snap.spike.id,
        });
      }
      if (hypothesis) {
        const kickoff = `启动 SPIKE s${snap.spike.id} 隔离实验：假设「${hypothesis}」${winMetric ? `，胜出指标「${winMetric}」` : ""}。请在独立 git worktree 中按预算执行。`;
        return {
          handled: true,
          dispatch: "prompt",
          action: "flow-spike",
          summary,
          promptText: kickoff,
        };
      }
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
      if (state) {
        this.recordCommandTelemetry(state.sessionID, "flow-stop");
      }
      return {
        handled: true,
        dispatch: "synthetic",
        action: "flow-stop",
        summary,
        promptText: summary,
      };
    }

    // Default: `/ea-flow [--gates|--auto|--manual] <目标>` (also accepts `flow start <目标>`) starts Round 1 DESIGN
    let rawGoal = sub === "start" ? rest : trimmed;
    let requestedGateMode;
    const flagMatch = rawGoal.match(/(?:^|\s)--(gates|auto|manual)(?=\s|$)/i);
    if (flagMatch) {
      requestedGateMode = flagMatch[1].toLowerCase();
      rawGoal = rawGoal.replace(/(?:^|\s)--(gates|auto|manual)(?=\s|$)/gi, " ").trim();
    }
    const snap = this.flow.start(rawGoal, {
      ...(requestedGateMode ? { gateMode: requestedGateMode } : {}),
      ownerSessionID: state?.sessionID || null,
    });
    if (state) state.onNewUserTurn();
    const summary = `[ea] 已启动交付工作流：Round ${snap.round} · DESIGN（mode=${snap.gateMode}${snap.goal ? `，目标：${snap.goal}` : ""}）。状态文件：.ea/flow.json`;
    if (state) {
      this.recordCommandTelemetry(state.sessionID, "flow-start", {
        round: snap.round,
        gateMode: snap.gateMode,
        goal: snap.goal || "",
      });
    }
    if (snap.goal) {
      return {
        handled: true,
        dispatch: "prompt",
        action: "flow-start",
        summary,
        promptText: snap.goal,
      };
    }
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

    if (arg === "off" || arg === "undo" || arg === "clear" || arg === "reset") {
      if (state) {
        state.pruneState = null;
        state.lastPruneStats = null;
      }
      const summary = "[ea] 已撤销上下文剪枝，下一次请求将恢复全量原始上下文。";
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
        ? "[ea] 当前会话未开启上下文剪枝。"
        : `[ea] 固定水位线 ≤ Turn ${ps.pruneUpToTurn}（保留最近 ${ps.keepRecent} 轮）。${stats ? `上次出站移除 ${stats.removedToolCalls} 次工具调用，消息体估算 ${formatTokenCount(stats.beforeTokens)} → ${formatTokenCount(stats.afterTokens)} tokens。` : "等待出站验证。"}撤销用 /ea-prune off。`;
      return {
        handled: true,
        dispatch: "synthetic",
        action: "prune-status",
        summary,
        promptText: summary,
      };
    }

    let keepRecent = 1;
    let modeLabel = "常规剪枝（保留最近 1 轮）";
    if (arg === "" || arg === "normal" || arg === "default") {
      keepRecent = 1;
    } else if (arg === "all" || arg === "super" || arg === "0") {
      keepRecent = 0;
      modeLabel = "超级剪枝（含最近 1 轮）";
    } else if (/^\d+$/.test(arg)) {
      keepRecent = Number(arg);
      modeLabel = `自定义剪枝（保留最近 ${keepRecent} 轮）`;
    } else {
      const summary = "[ea] 用法：/ea-prune [all | <保留轮数> | off | status]";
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
        const summary = `[ea] 当前仅有 ${analysis.totalRealTurns} 个有效回合（保留最近 ${keepRecent} 轮），暂无可剪枝的历史过程。如需连最近 1 轮也压缩，可执行 /ea-prune all。`;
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
        state.pruneState = { ...watermark, trackApplication: true };
        state.lastPruneStats = null;
        state.lastPruneReminderTokens = 0;
      }
      const summary = `[ea] 已设置${modeLabel}：预计压缩 ${analysis.prunedTurns} 个历史回合，移除 ${analysis.removedToolCalls} 次工具调用。水位线已锁定（≤ Turn ${analysis.pruneUpToTurn}）。下次请求后用 /ea-prune status 查看出站结果，撤销用 /ea-prune off。`;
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
    const summary = `[ea] 已开启${modeLabel}，将在下一次请求时锁定固定水位线。撤销用 /ea-prune off。`;
    return {
      handled: true,
      dispatch: "synthetic",
      action: "prune-set",
      summary,
      promptText: summary,
      persistPrune: { op: "set", value: pendingWatermark },
    };
  }

  formatAgentsList(sessionID) {
    const children = sessionID ? this.registry.listChildren(sessionID) : [];
    if (children.length === 0) {
      return "[ea] 当前会话暂无子 Agent。使用 /ea-team 或 subagent 启动子会话后，可用 /ea-agents 查看并用 #1 / #all 控制。";
    }
    const runningCount = children.filter((c) => c.status === "running").length;
    const idleCount = children.length - runningCount;
    const lines = [
      `[ea] 当前团队 · ${children.length} 个子 Agent（运行中 ${runningCount} · 空闲 ${idleCount}）`,
    ];
    for (const child of children) {
      const st = this.sessions.get(child.sessionID);
      const profile = this.getSessionProfile(st);
      const mode = this.isSessionEnabled(st) ? this.getSessionMode(st) : "off";
      const steps = st?.totalStepsObserved || 0;
      const icon = child.status === "running" ? "●" : "○";
      const statusLabel = child.status === "running" ? "运行中" : "空闲";
      const aliasCol = child.alias ? `#${child.alias}` : "-";
      const titleCol = child.title ? `  ${child.title.slice(0, 48)}` : "";
      lines.push(
        `  #${child.index}  ${aliasCol}  ${icon} ${statusLabel}  [${profile}/${mode} · ${steps}步]${titleCol}`,
      );
    }
    lines.push("提示：/ea-send #1 <指导> · /ea-mode #1 #2 enforce · /ea-sprint #all");
    return lines.join("\n");
  }

  formatHelp() {
    return [
      "Effective Agents (/ea-*) 命令速查",
      "────────────────────────────────",
      "/ea [#目标 ...]               查看当前或指定子 Agent 状态（兼容 /ea <子命令>）",
      "/ea-agents                    查看当前会话下的子 Agent 列表与 #编号",
      "/ea-send #1 [#2] <指导>       向运行中/空闲子 Agent 发送 steer 指导（支持 #all/#running/#idle）",
      "/ea-prune [#目标] [all|N|off] 无损剪枝历史过程（默认留近1轮 / all全压 / off撤销）",
      "/ea-sprint [#目标] [任务]     单 Agent 10 步冲刺（附任务则立即执行）",
      "/ea-team [任务]               8 轮主从并发冲刺（主控会话）",
      "/ea-standard [#目标]          切回默认日常模式",
      "/ea-flow [--auto|--manual] <目标>  启动交付流并立即执行 DESIGN（mode|attach|status|stop）",
      "/ea-next [--force] [补充指令]       推进 Flow 下一阶段并立即执行（自动跨阶段剪枝）",
      "/ea-audit <p0> <p1> [p2]            手动记录盲评计数（如 /ea-audit 0 1）",
      "/ea-spike <假设> [| 指标]           启动 6 步隔离实验并立即执行（worktree）",
      "/ea-mode [#目标] <enforce|shadow|off|reset> 切换守卫模式",
      "/ea-dashboard [stop | status] 启动/查看/停止本地效能遥测 Web 面板",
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
      lines.push(this.flow.formatStatus(sessionID));
    }
    return lines.join("\n");
  }
}
