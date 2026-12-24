import { FLOW_PHASES, INJECTION_TARGETS, RUNTIME_MODES } from "../contracts.js";
import {
  estimateTokens,
  extractMessageText,
  formatTokenCount,
  isCheckpointMessage,
  pruneHookMessages,
} from "../domain/ContextPruner.js";
import { isSameEpoch } from "../domain/EpochAnchor.js";
import { normalizeTranscript, verifyPruneInvariants } from "../domain/TranscriptIR.js";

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
export function injectDirective(event, directive, target) {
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
 * Ordered, Fail-Safe outbound context transformation pipeline:
 *   1. Normalize(TranscriptIR)
 *   2. ValidateEpoch & PruneStage (with PostInvariantCheck, Fail-Open on violation)
 *   3. PendingIoStage (HUD live ΔIn)
 *   4. FlowRestoreStage (recover lost phase/goal after compaction or prune)
 *   5. BaselineAndProfileStage (KV-cache-friendly static baseline + profile tail)
 *   6. GuardAndReminderStage (pending intervention or 180k prune reminder)
 */
export class ContextPipeline {
  /**
   * @param {import("./EfficiencyCoordinator.js").EfficiencyCoordinator} coordinator
   */
  constructor(coordinator) {
    this.coordinator = coordinator;
  }

  /**
   * Execute the full outbound context pipeline.
   * @param {any} event
   * @returns {{ directive: string | null, storagePromise: Promise<void> | null }}
   */
  run(event) {
    if (!event || !event.sessionID) return { directive: null, storagePromise: null };
    const c = this.coordinator;
    const state = c.getOrCreateSession(event.sessionID);
    let storagePromise = null;

    // Stage 1 & 2: Normalize -> ValidateEpoch -> PruneStage -> PostInvariantCheck
    if (state?.pruneState && Array.isArray(event.messages) && event.messages.length > 0) {
      storagePromise = this.#runPruneStage(event, state);
    }

    // Stage 3: Pending I/O delta for live HUD
    if (Array.isArray(event.messages) && event.messages.length > 0) {
      let curEst = 0;
      for (const m of event.messages) curEst += estimateTokens(m?.content ?? m);
      const pendingDelta = state.lastContextEstTokens !== null
        ? curEst - state.lastContextEstTokens
        : curEst;
      state.lastContextEstTokens = curEst;
      state.pushPendingInputIo(pendingDelta);
      c.emitHudUpdate(event.sessionID);
    }

    if (!c.isSessionEnabled(state)) return { directive: null, storagePromise };
    if (state && c.config.ignoreSubagents && state.isSubagent) return { directive: null, storagePromise };

    const sessionMode = c.getSessionMode(state);
    const isShadow = sessionMode === RUNTIME_MODES.SHADOW;

    // Stage 4: Flow phase restoration after compaction/prune
    if (!isShadow && !state.isSubagent && state.flow.active && Array.isArray(event.messages)) {
      this.#restorePhaseAfterHistoryLoss(state, event.messages);
    }

    // Stage 5: Static KV-cache-friendly baseline & profile
    if (!isShadow && c.config.enableBaseline && Array.isArray(event.system)) {
      const baseline = c.composer.getBaseline();
      const hasBaseline = event.system.some(
        (part) => part && typeof part.text === "string" && part.text === baseline,
      );
      if (!hasBaseline) {
        event.system.push({ type: "text", text: baseline });
      }
    }

    if (!isShadow && c.config.enableBaseline && !state.flow.active && Array.isArray(event.messages)) {
      const activeProfile = c.getSessionProfile(state);
      const profilePrompt = c.composer.getProfilePrompt(activeProfile, state.isSubagent);
      if (profilePrompt) {
        const wrappedProfile = `<ea-profile name="${activeProfile}">\n${profilePrompt}\n</ea-profile>`;
        injectDirective(event, wrappedProfile, INJECTION_TARGETS.MESSAGES_TAIL);
      }
    }

    // Stage 6: Runtime guard intervention or 180k prune reminder
    const directive = this.#runGuardAndReminderStage(event, state, isShadow);
    return { directive, storagePromise };
  }

  /**
   * @param {any} event
   * @param {import("../domain/SessionEfficiencyState.js").SessionEfficiencyState} state
   * @returns {Promise<void> | null}
   */
  #runPruneStage(event, state) {
    const c = this.coordinator;
    const ir = normalizeTranscript(event.messages, "hook");
    const priorUpdatedAt = state.pruneState?.updatedAt ?? null;
    let pendingStoragePromise = null;

    if (typeof state.pruneState.pendingKeepRecent === "number") {
      const keepRecent = Math.max(0, state.pruneState.pendingKeepRecent);
      const nextRecord = {
        pruneUpToTurn: ir.safePruneLimit(keepRecent),
        compactionAnchorID: ir.epoch.anchorID,
        checkpointDigest: ir.epoch.checkpointDigest,
        keepRecent,
        checkpointCount: ir.epoch.checkpointCount,
        updatedAt: Date.now(),
      };
      pendingStoragePromise = c.store.setPruneState(event.sessionID, nextRecord, { persist: true }) || null;
    }

    const epochValid = isSameEpoch(state.pruneState, ir.epoch);
    const turnRegression = ir.checkpointCount > 0 && ir.realTurnCount < state.pruneState.pruneUpToTurn;
    if (!epochValid || turnRegression) {
      c.telemetry.record({ kind: "prune.reset", sessionID: event.sessionID, reason: "compaction" });
      return c.store.clearPruneState(event.sessionID, { priorUpdatedAt, persist: true }) || null;
    }

    if (state.pruneState.pruneUpToTurn > 0 && ir.realTurnCount >= state.pruneState.pruneUpToTurn) {
      if (typeof state.pruneState.checkpointCount !== "number") {
        state.pruneState.checkpointCount = ir.checkpointCount;
      }
      const limit = ir.safePruneLimit(state.pruneState.keepRecent);
      const pruneUpToTurn = Math.min(state.pruneState.pruneUpToTurn, limit);
      const pruned = pruneHookMessages(event.messages, { pruneUpToTurn }, {
        language: c.config.language,
      });

      // Fail-Safe Post-Invariant Check: never corrupt checkpoints or drop live tool tails
      const check = verifyPruneInvariants(event.messages, pruned.messages, ir);
      if (!check.ok) {
        c.telemetry.record({
          kind: "prune.invariant_violation",
          sessionID: event.sessionID,
          violations: check.violations,
        });
        return pendingStoragePromise;
      }

      if (!state.lastPruneStats && state.pruneState.trackApplication) {
        const prior = Math.min(state.pruneState.preview?.prior || 0, pruneUpToTurn);
        const previous = prior
          ? pruneHookMessages(event.messages, { pruneUpToTurn: prior }, { language: c.config.language }).stats
          : null;
        const beforeTokens = previous?.afterTokens ?? pruned.stats.beforeTokens;
        const savedTokens = Math.max(0, beforeTokens - pruned.stats.afterTokens);
        c.recordCommandTelemetry(event.sessionID, "prune-set", {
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
    return pendingStoragePromise;
  }

  #restorePhaseAfterHistoryLoss(state, messages) {
    const c = this.coordinator;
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
      messages.splice(anchor, 0, userTextMessage(c.buildPhaseMessage(flow.getSnapshot(), needsGoal)));
    }
  }

  #runGuardAndReminderStage(event, state, isShadow) {
    const c = this.coordinator;
    if (!c.config.enableRuntimeGuard || !state) return null;

    const curInputTokens = state.previousTotalInputTokens || 0;
    if (c.config.pruneReminderTokens > 0 && curInputTokens > 0 && curInputTokens < c.config.pruneReminderTokens) {
      state.pruneReminderArmed = true;
    }

    const pending = state.consumePendingIntervention({
      shadow: isShadow,
      cooldownSteps: c.config.cooldownSteps,
      policy: c.policy,
    });
    if (!pending) {
      if (
        !isShadow &&
        !state.isSubagent &&
        c.config.pruneReminderTokens > 0 &&
        state.pruneReminderArmed &&
        Array.isArray(event.messages) &&
        curInputTokens >= c.config.pruneReminderTokens
      ) {
        const ir = normalizeTranscript(event.messages, "hook");
        const watermarkTurn = state.pruneState?.pruneUpToTurn || 0;
        const unprunedOlderTurns = Math.max(0, ir.realTurnCount - 1 - watermarkTurn);
        if (unprunedOlderTurns >= c.config.pruneReminderMinTurns) {
          state.pruneReminderArmed = false;
          const hint =
            c.config.language === "en"
              ? `<ea-prune-hint>Context is ~${formatTokenCount(state.previousTotalInputTokens)} tokens with ${unprunedOlderTurns} prunable historical turns. Mention briefly at the end of your reply that /ea-prune (or /ea-prune all) can trim old tool outputs.</ea-prune-hint>`
              : `<ea-prune-hint>当前上下文约 ${formatTokenCount(state.previousTotalInputTokens)} tokens，有 ${unprunedOlderTurns} 个历史回合可无损剪枝。可在回复末尾简短提醒用户执行 /ea-prune（或 /ea-prune all）清理旧过程输出。</ea-prune-hint>`;
          injectDirective(event, hint, INJECTION_TARGETS.MESSAGES_TAIL);
          c.telemetry.record({
            kind: "prune.reminder",
            sessionID: event.sessionID,
            totalInputTokens: state.previousTotalInputTokens,
            unprunedOlderTurns,
          });
          c.emitGuardAlert({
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

    const directive = c.composer.compose(pending, state.isSubagent);
    if (isShadow) {
      c.telemetry.record({
        kind: "intervention.shadow",
        sessionID: event.sessionID,
        level: pending.level,
        pattern: pending.pattern,
        consecutiveLowSteps: pending.consecutiveLowSteps,
        reasons: pending.reasons,
        structuralSignals: pending.structuralSignals,
      });
      c.emitHudUpdate(event.sessionID);
      c.emitGuardAlert({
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

    const injectedInto = injectDirective(event, directive, c.config.injectionTarget);
    if (c.guardPersistListener && event.sessionID) {
      try {
        c.guardPersistListener(event.sessionID, directive, pending);
      } catch {
        // Best-effort persistence into session history
      }
    }
    c.telemetry.record({
      kind: "intervention.enforced",
      sessionID: event.sessionID,
      level: pending.level,
      pattern: pending.pattern,
      injectedInto,
      consecutiveLowSteps: pending.consecutiveLowSteps,
      reasons: pending.reasons,
      structuralSignals: pending.structuralSignals,
    });
    c.emitHudUpdate(event.sessionID);
    c.emitGuardAlert({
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
}
