import crypto from "node:crypto";
import { INJECTION_TARGETS, RUNTIME_MODES, normalizeConfig } from "../contracts.js";
import {
  EXEC_TOOLS,
  EfficiencyPolicy,
  READ_ONLY_TOOLS,
  WRITE_TOOLS,
  isBatchShellCommand,
} from "../domain/EfficiencyPolicy.js";
import { InterventionComposer } from "../domain/InterventionComposer.js";
import { SessionEfficiencyState } from "../domain/SessionEfficiencyState.js";
import { TelemetryRecorder } from "./TelemetryRecorder.js";

const MAX_TRACKED_SESSIONS = 200;
const IMPLICIT_FAILURE_RE =
  /(?:^|\n)Exit code:\s*[1-9]\d*\b|\bERR_ASSERTION\b|\bCommand failed\b|\bSyntaxError:|\bTypeError:|\bReferenceError:|\bAssertionError\b|Traceback \(most recent call last\):|\berror TS\d{4}:/;

/**
 * Detect non-zero exits or test/build failures inside `session.tool.success` payloads
 * for execution tools only (never read-only tools whose file contents may mention errors).
 * @param {string | null} toolName
 * @param {unknown} content
 * @returns {boolean}
 */
function isImplicitExecFailure(toolName, content) {
  if (!toolName || !EXEC_TOOLS.has(String(toolName).toLowerCase())) return false;
  if (!Array.isArray(content)) return false;
  const text = content
    .map((part) => (part && typeof part.text === "string" ? part.text : ""))
    .join("\n");
  return IMPLICIT_FAILURE_RE.test(text);
}

/**
 * Extract a normalized, intent-scoped target identifier (`read:<path>`, `write:<path>`,
 * `cmd:<label>#<hash>`) so healthy read->edit sequences on the same file never falsely
 * trigger repeated-target thrashing, while repeated reads or repeated edits do.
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
      return `${scope}:${val.trim()}`;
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
    this.policy = new EfficiencyPolicy(this.config);
    this.composer = new InterventionComposer(this.config);
    this.telemetry = new TelemetryRecorder(this.config.telemetryLogPath);
    /** @type {Map<string, SessionEfficiencyState>} */
    this.sessions = new Map();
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
        const isExec = Boolean(resolvedToolName && EXEC_TOOLS.has(resolvedToolName.toLowerCase()));
        const isScriptBatch =
          isExec && typeof data.input?.command === "string" && isBatchShellCommand(data.input.command);
        state.recordToolEvent(data.assistantMessageID, {
          callID,
          toolName: resolvedToolName || undefined,
          target: extractToolTarget(resolvedToolName, data.input),
          failed: false,
          isScriptBatch,
        });
        return null;
      }
      case "session.tool.success": {
        if (!sessionID || !data.assistantMessageID) return null;
        const state = this.getOrCreateSession(sessionID);
        const callID = typeof data.id === "string" ? data.id : undefined;
        const toolName = callID ? state.getToolName(data.assistantMessageID, callID) : null;
        if (isImplicitExecFailure(toolName, data.content)) {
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
        if (!this.enabled || !this.config.enableRuntimeGuard || !sessionID || !data.assistantMessageID) {
          return null;
        }
        const state = this.getOrCreateSession(sessionID);
        if (this.config.ignoreSubagents && state.isSubagent) return null;
        const outcome = state.completeStep(
          {
            messageID: data.assistantMessageID,
            finish: data.finish,
            tokens: data.tokens,
          },
          this.policy,
        );
        this.telemetry.record({
          kind: "step.ended",
          sessionID,
          mode: this.mode,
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
   * Handle `ctx.session.hook("context")` immediately before a model call.
   * 1. In `enforce` mode with `enableBaseline`, pushes the static baseline into `event.system`.
   * 2. If a runtime anti-pattern intervention is pending, injects it into `messages-tail` (or records in shadow).
   * @param {any} event
   * @returns {string | null} The injected runtime intervention directive (null if none or shadow).
   */
  handleContextHook(event) {
    if (!this.enabled || !event || !event.sessionID) return null;
    const state = this.sessions.get(event.sessionID);
    if (state && this.config.ignoreSubagents && state.isSubagent) return null;

    const isShadow = this.mode === RUNTIME_MODES.SHADOW;

    // Layer 1: static KV-cache-friendly baseline in system prompt (idempotent per event)
    if (!isShadow && this.config.enableBaseline && Array.isArray(event.system)) {
      const baseline = this.composer.getBaseline();
      const alreadyInjected = event.system.some(
        (part) => part && typeof part.text === "string" && part.text === baseline,
      );
      if (!alreadyInjected) {
        event.system.push({ type: "text", text: baseline });
      }
    }

    // Layer 2 & 3: runtime targeted intervention
    if (!this.config.enableRuntimeGuard || !state) return null;

    const pending = state.consumePendingIntervention({
      shadow: isShadow,
      cooldownSteps: this.config.cooldownSteps,
      policy: this.policy,
    });
    if (!pending) return null;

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
   * Handle inline user control commands inside `ctx.session.hook("prompt")`.
   * @param {any} event
   * @returns {{ handled: boolean, action?: string, summary?: string }}
   */
  handlePromptHook(event) {
    const text = event?.prompt?.text;
    if (typeof text !== "string") return { handled: false };

    const trimmed = text.trim();
    const prefix = this.config.commandPrefix;
    if (trimmed !== prefix && !trimmed.startsWith(`${prefix} `)) {
      return { handled: false };
    }

    const arg = trimmed.slice(prefix.length).trim().toLowerCase() || "status";
    const state = event.sessionID ? this.getOrCreateSession(event.sessionID) : null;

    if (arg === "off" || arg === "disable") {
      this.enabled = false;
      state?.resetStreak();
      const summary = "[effective-agents] 已关闭效率守卫。";
      event.prompt.text = `请直接向用户确认：${summary}`;
      return { handled: true, action: "off", summary };
    }

    if (arg === "on" || arg === "enable") {
      this.enabled = true;
      const summary = `[effective-agents] 已开启效率守卫（mode=${this.mode}）。`;
      event.prompt.text = `请直接向用户确认：${summary}`;
      return { handled: true, action: "on", summary };
    }

    if (arg === "shadow") {
      this.enabled = true;
      this.mode = RUNTIME_MODES.SHADOW;
      const summary = "[effective-agents] 已切换为 shadow 观测模式（仅记录，不注入提示）。";
      event.prompt.text = `请直接向用户确认：${summary}`;
      return { handled: true, action: "shadow", summary };
    }

    if (arg === "enforce") {
      this.enabled = true;
      this.mode = RUNTIME_MODES.ENFORCE;
      const summary = "[effective-agents] 已切换为 enforce 拦截模式。";
      event.prompt.text = `请直接向用户确认：${summary}`;
      return { handled: true, action: "enforce", summary };
    }

    if (arg === "reset") {
      state?.resetStreak();
      const summary = "[effective-agents] 已重置当前会话的低效计数与冷却状态。";
      event.prompt.text = `请直接向用户确认：${summary}`;
      return { handled: true, action: "reset", summary };
    }

    const status = this.formatStatus(event.sessionID);
    event.prompt.text = `请原样向用户展示以下插件状态（不要多余解释）：\n\n${status}`;
    return { handled: true, action: "status", summary: status };
  }

  formatStatus(sessionID) {
    const snapshot = sessionID ? this.sessions.get(sessionID)?.getSnapshot() : null;
    const lines = [
      `effective-agents: ${this.enabled ? "enabled" : "disabled"} (mode=${this.mode}, baseline=${this.config.enableBaseline}, runtime=${this.config.enableRuntimeGuard}, inject=${this.config.injectionTarget})`,
      `thresholds: output < ${this.config.minOutputTokens} tok, input_delta < ${this.config.minInputDeltaTokens} tok (${this.config.tokenMatchMode}), batch_exempt >= ${this.config.batchToolThreshold} tools`,
      `triggers: level1 >= ${this.config.consecutiveThreshold} steps, level2 >= ${this.config.escalationThreshold} steps, cooldown=${this.config.cooldownSteps}`,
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
    return lines.join("\n");
  }
}
