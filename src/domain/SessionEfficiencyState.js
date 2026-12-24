import { ANTI_PATTERNS, FLOW_PHASES, INTERVENTION_LEVELS, PROFILES } from "../contracts.js";
import { WRITE_TOOLS } from "./EfficiencyPolicy.js";
import { StepMetrics } from "./StepMetrics.js";

/**
 * @typedef {Object} PendingIntervention
 * @property {number} level
 * @property {string} pattern
 * @property {number} consecutiveLowSteps
 * @property {readonly string[]} reasons
 * @property {readonly string[]} structuralSignals
 * @property {StepMetrics} latestStep
 * @property {number} [turnStep]
 * @property {number} [budgetSteps]
 * @property {number} [remainingSteps]
 */

/**
 * Aggregate root tracking efficiency state for a single OpenCode session.
 */
export class SessionEfficiencyState {
  /**
   * @param {string} sessionID
   * @param {Object} [options]
   * @param {boolean} [options.isSubagent]
   */
  constructor(sessionID, { isSubagent = false, parentID = null } = {}) {
    this.sessionID = sessionID;
    this.isSubagent = isSubagent;
    this.parentID = typeof parentID === "string" && parentID.length > 0 ? parentID : null;
    this.totalTurnsObserved = 0;
    this.metaRecorded = false;
    this.lastActivityAt = Date.now();
    /** @type {boolean | null} */
    this.enabledOverride = null;
    /** @type {"enforce" | "shadow" | null} */
    this.modeOverride = null;
    /** @type {"standard" | "sprint" | "sprint-team" | null} */
    this.profileOverride = null;
    /** @type {"standard" | "sprint" | null} */
    this.inheritedProfile = null;
    /** @type {StepMetrics[]} */
    this.recentSteps = [];
    /**
     * Rolling 3-slot I/O queue for bottom-right HUD (`in` / `out` alternating).
     * @type {Array<{ kind: "in" | "out", tokens: number, cachePct?: number, pending?: boolean, stepIndex?: number }>}
     */
    this.ioQueue = [];
    /**
     * In-memory per-step trace ring buffer (up to 100 steps) for instant TUI trace modal.
     * @type {Array<Record<string, any>>}
     */
    this.traceHistory = [];
    /** Estimated message-array tokens at the previous context hook (for live pending ΔIn). */
    this.lastContextEstTokens = null;
    this.previousTotalInputTokens = null;
    this.consecutiveLowSteps = 0;
    this.turnLowPeakStreak = 0;
    this.turnStepCount = 0;
    this.turnHasWriteOrDispatch = false;
    this.cooldownRemaining = 0;
    this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
    this.totalStepsObserved = 0;
    this.totalInterventions = 0;
    this.totalShadowTriggers = 0;
    this.suppressedByCooldown = 0;
    /** @type {Record<string, number>} */
    this.patternCounts = {};
    /** @type {PendingIntervention | null} */
    this.pendingIntervention = null;
    /**
     * Most recent guard intervention delivered (or queued) for TUI HUD display.
     * Cleared automatically when a clean non-low-efficiency step completes or on a new user turn.
     * @type {{ level: number, pattern: string, reasons: readonly string[], ts: number } | null}
     */
    this.lastGuardEvent = null;
    /** Whether the bottom-right TUI HUD status strip is visible for this session. */
    this.hudVisible = true;
    /** Monotonic revision counter for HUD push/pull reconciliation. */
    this.hudRev = 0;
    /**
     * Fixed context-pruning watermark for this session (persisted via `ctx.storage`).
     * @type {{
     *   pruneUpToTurn: number,
     *   keepRecent: number,
     *   compactionAnchorID?: string | null,
     *   pendingKeepRecent?: number | null,
     *   updatedAt: number,
     * } | null}
     */
    this.pruneState = null;
    /** @type {Record<string, any> | null} */
    this.lastPruneStats = null;
    /** Armed state for the 180k high-context prune reminder (fires once, re-arms only after dropping below threshold). */
    this.pruneReminderArmed = true;

    /**
     * Active step accumulator keyed by assistantMessageID.
     * @type {Map<string, { agent: string, toolNames: string[], targets: string[], failedCount: number, scriptBatchCount: number, callNames: Map<string, string>, callCommands: Map<string, string> }>}
     */
    this.inFlightSteps = new Map();

    /**
     * Message IDs already in-flight when an intervention was consumed.
     * When their delayed `session.step.ended` arrives on the async event bus,
     * they must not consume post-intervention cooldown or trigger a duplicate alert.
     * @type {Set<string>}
     */
    this.preInterventionMessageIDs = new Set();
  }

  /**
   * @param {string} messageID
   * @param {string} [agent]
   * @param {string | null} [model]
   */
  #ensureBucket(messageID, agent = "unknown", model = null) {
    this.lastActivityAt = Date.now();
    let bucket = this.inFlightSteps.get(messageID);
    if (!bucket) {
      bucket = {
        agent,
        model: typeof model === "string" && model.length > 0 ? model : null,
        startedAt: Date.now(),
        toolNames: [],
        targets: [],
        filesRead: new Set(),
        filesWritten: new Set(),
        filesReadCount: 0,
        filesWrittenCount: 0,
        linesAdded: 0,
        linesDeleted: 0,
        failedCount: 0,
        scriptBatchCount: 0,
        callNames: new Map(),
        callCommands: new Map(),
      };
      this.inFlightSteps.set(messageID, bucket);
    } else {
      if (agent !== "unknown" && bucket.agent === "unknown") {
        bucket.agent = agent;
      }
      if (!bucket.model && typeof model === "string" && model.length > 0) {
        bucket.model = model;
      }
    }
    return bucket;
  }

  beginStep(messageID, agent = "unknown", model = null) {
    if (!messageID) return;
    this.#ensureBucket(messageID, agent, model);
  }

  registerToolName(messageID, callID, toolName) {
    if (!messageID || !callID || !toolName) return;
    const bucket = this.#ensureBucket(messageID);
    bucket.callNames.set(callID, toolName);
  }

  /**
   * Resolve a previously registered tool name for an in-flight call.
   * @param {string} messageID
   * @param {string} callID
   * @returns {string | null}
   */
  getToolName(messageID, callID) {
    if (!messageID || !callID) return null;
    return this.inFlightSteps.get(messageID)?.callNames.get(callID) || null;
  }

  /**
   * Resolve tool name and shell command metadata for an in-flight call.
   * @param {string} messageID
   * @param {string} callID
   * @returns {{ name: string | null, command: string | null }}
   */
  getToolMeta(messageID, callID) {
    if (!messageID || !callID) return { name: null, command: null };
    const bucket = this.inFlightSteps.get(messageID);
    return {
      name: bucket?.callNames.get(callID) || null,
      command: bucket?.callCommands.get(callID) || null,
    };
  }

  recordToolEvent(
    messageID,
    {
      callID,
      toolName,
      target = null,
      command = null,
      failed = false,
      isScriptBatch = false,
      fileRead = null,
      fileWritten = null,
      linesAdded = 0,
      linesDeleted = 0,
    },
  ) {
    if (!messageID) return;
    const bucket = this.#ensureBucket(messageID);
    if (failed) {
      bucket.failedCount += 1;
      return;
    }
    const resolvedName = toolName || (callID ? bucket.callNames.get(callID) : null) || "tool";
    if (callID && resolvedName) {
      bucket.callNames.set(callID, resolvedName);
    }
    if (callID && typeof command === "string" && command.length > 0) {
      bucket.callCommands.set(callID, command);
    }
    bucket.toolNames.push(resolvedName);
    if (isScriptBatch) {
      bucket.scriptBatchCount += 1;
    }
    if (target) {
      bucket.targets.push(target);
    }
    if (fileRead) {
      bucket.filesReadCount += 1;
      if (bucket.filesRead.size < 12) bucket.filesRead.add(fileRead);
    }
    if (fileWritten) {
      bucket.filesWrittenCount += 1;
      if (bucket.filesWritten.size < 12) bucket.filesWritten.add(fileWritten);
    }
    if (linesAdded > 0) bucket.linesAdded += linesAdded;
    if (linesDeleted > 0) bucket.linesDeleted += linesDeleted;
  }

  /**
   * Reset transient turn-scoped streak, sprint turn counters, and pending intervention
   * when a fresh user prompt begins, preventing stale interventions from leaking across tasks.
   */
  onNewUserTurn() {
    this.consecutiveLowSteps = 0;
    this.turnLowPeakStreak = 0;
    this.turnStepCount = 0;
    this.turnHasWriteOrDispatch = false;
    this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
    this.pendingIntervention = null;
    this.lastGuardEvent = null;
    this.preInterventionMessageIDs.clear();
  }

  /**
   * Evaluate turn-budget pacing for `sprint`, `sprint-team`, and active `SPIKE` phase.
   * @param {string} profile
   * @param {import("./EfficiencyPolicy.js").EfficiencyPolicy} policy
   * @param {import("./EfficiencyPolicy.js").StepEvaluation} evaluation
   * @param {string | null} [flowPhase]
   * @param {number | null} [spikeBudgetSteps]
   * @returns {{ level: number, budgetSteps: number, remainingSteps: number, signal: string } | null}
   */
  #evaluateSprintPacing(profile, policy, evaluation, flowPhase = null, spikeBudgetSteps = null) {
    const isSpike = flowPhase === FLOW_PHASES.SPIKE;
    if (!isSpike && profile !== PROFILES.SPRINT && profile !== PROFILES.SPRINT_TEAM) return null;

    const budgetSteps = isSpike
      ? spikeBudgetSteps || policy.config.spikeBudgetSteps
      : profile === PROFILES.SPRINT_TEAM
        ? policy.config.sprintTeamBudgetSteps
        : policy.config.sprintBudgetSteps;
    const prefix = isSpike ? "spike" : "sprint";
    const remainingSteps = Math.max(0, budgetSteps - this.turnStepCount);

    if (this.turnStepCount >= budgetSteps) {
      return {
        level: INTERVENTION_LEVELS.ARCHITECTURE_REVIEW,
        budgetSteps,
        remainingSteps,
        signal: `${prefix}_budget_reached(${this.turnStepCount}/${budgetSteps})`,
      };
    }

    const midpoint = Math.ceil(budgetSteps / 2);
    if (!isSpike && !this.isSubagent && this.turnStepCount >= midpoint && !this.turnHasWriteOrDispatch && !evaluation.batched) {
      return {
        level: INTERVENTION_LEVELS.BATCH_REPLAN,
        budgetSteps,
        remainingSteps,
        signal: `${prefix}_no_writes(${this.turnStepCount}/${budgetSteps})`,
      };
    }

    return null;
  }

  /**
   * Complete a model step, update streak counters, apply cooldown, classify
   * anti-pattern, and decide whether an intervention should be queued.
   * @param {Object} stepPayload
   * @param {string} stepPayload.messageID
   * @param {string} [stepPayload.agent]
   * @param {string} [stepPayload.finish]
   * @param {{ input?: number, output?: number, reasoning?: number, cache?: { read?: number, write?: number } }} [stepPayload.tokens]
   * @param {import("./EfficiencyPolicy.js").EfficiencyPolicy} policy
   * @param {{ profile?: string, flowPhase?: string | null, spikeBudgetSteps?: number | null }} [options]
   */
  completeStep(stepPayload, policy, { profile = PROFILES.STANDARD, flowPhase = null, spikeBudgetSteps = null } = {}) {
    const bucket = this.inFlightSteps.get(stepPayload.messageID);
    this.inFlightSteps.delete(stepPayload.messageID);
    const preIntervention = this.preInterventionMessageIDs.delete(stepPayload.messageID);
    const prevStep = this.recentSteps.length > 0 ? this.recentSteps[this.recentSteps.length - 1] : null;

    const prevTotalInput = this.previousTotalInputTokens;
    const nowTs = Date.now();
    const durationMs = Number.isFinite(Number(stepPayload.durationMs))
      ? Math.max(0, Math.round(Number(stepPayload.durationMs)))
      : (bucket?.startedAt ? Math.max(0, nowTs - bucket.startedAt) : null);
    const step = StepMetrics.fromStepData({
      messageID: stepPayload.messageID,
      agent: stepPayload.agent || bucket?.agent || "unknown",
      finish: stepPayload.finish || "unknown",
      model: stepPayload.model || bucket?.model || null,
      durationMs,
      tokens: stepPayload.tokens,
      previousTotalInputTokens: this.previousTotalInputTokens,
      includeReasoningInOutput: policy.config.includeReasoningInOutput,
      toolActivity: bucket,
      timestamp: nowTs,
    });

    if (step.totalInputTokens > 0) {
      this.previousTotalInputTokens = step.totalInputTokens;
    }

    this.totalStepsObserved += 1;
    this.recentSteps.push(step);
    if (this.recentSteps.length > policy.config.windowSize) {
      this.recentSteps.shift();
    }

    const cacheHitRatePct = step.totalInputTokens > 0
      ? Math.min(100, Math.round((step.cacheReadTokens / step.totalInputTokens) * 100))
      : 0;
    const signedDeltaIn =
      typeof prevTotalInput === "number" && prevTotalInput > 0 && step.totalInputTokens > 0
        ? step.totalInputTokens - prevTotalInput
        : step.totalInputTokens;
    this.pushCompletedStepIo({
      deltaIn: signedDeltaIn,
      outputTokens: step.outputTokens,
      cachePct: cacheHitRatePct,
      stepIndex: this.totalStepsObserved,
    });

    if (!step.isProtocolFailure && !step.isFinalStopWithoutTools) {
      this.turnStepCount += 1;
      const didWriteOrDispatch =
        step.hasScriptBatch ||
        step.toolNames.some((name) => {
          const lower = String(name).toLowerCase();
          return WRITE_TOOLS.has(lower) || lower === "subagent";
        });
      if (didWriteOrDispatch) {
        this.turnHasWriteOrDispatch = true;
      }
    }

    const evaluation = policy.evaluateStep(step, prevStep);
    const structural = policy.detectStructuralSignals(this.recentSteps);

    if (evaluation.exempt) {
      if (!evaluation.preserveStreak && step.isFinalStopWithoutTools) {
        this.consecutiveLowSteps = 0;
        this.turnLowPeakStreak = 0;
        this.turnStepCount = 0;
        this.turnHasWriteOrDispatch = false;
        this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
        this.pendingIntervention = null;
      }
      return {
        step,
        evaluation,
        structural,
        intervention: null,
        suppressedByCooldown: false,
        preIntervention,
      };
    }

    if (preIntervention) {
      if (evaluation.lowEfficiency) {
        this.consecutiveLowSteps += 1;
      } else {
        this.consecutiveLowSteps = 0;
        this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
      }
      return {
        step,
        evaluation,
        structural,
        intervention: null,
        suppressedByCooldown: false,
        preIntervention: true,
      };
    }

    const sprintPacing = this.#evaluateSprintPacing(profile, policy, evaluation, flowPhase, spikeBudgetSteps);
    const throughputWindow = policy.config.throughputWindowSteps || 0;
    if (throughputWindow > 0) {
      if (policy.isHighThroughputStep(step)) {
        this.turnLowPeakStreak = 0;
      } else {
        this.turnLowPeakStreak += 1;
      }
    }
    const conservativeBatchRisk = throughputWindow > 0 && this.turnLowPeakStreak >= throughputWindow;
    const conservativeSignal = conservativeBatchRisk
      ? `no_peak_in_${this.turnLowPeakStreak}_steps(out<${policy.config.peakOutputTokens},din<${policy.config.peakInputDeltaTokens},tools<${policy.config.peakBatchTools})`
      : null;

    if (evaluation.lowEfficiency) {
      this.consecutiveLowSteps += 1;
    } else {
      this.consecutiveLowSteps = 0;
      this.pendingIntervention = null;
      this.lastGuardEvent = null;
      if (!sprintPacing) {
        this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
      }
      if (this.cooldownRemaining > 0) this.cooldownRemaining -= 1;

      if (structural.retryRisk && this.cooldownRemaining === 0) {
        const level = INTERVENTION_LEVELS.ARCHITECTURE_REVIEW;
        const pattern = policy.classifyAntiPattern({
          recentSteps: this.recentSteps,
          consecutiveLowSteps: 0,
          level,
          structural,
        });
        this.pendingIntervention = Object.freeze({
          level,
          pattern,
          consecutiveLowSteps: 0,
          reasons: Object.freeze(["structural_thrashing"]),
          structuralSignals: structural.signals,
          latestStep: step,
        });
        return {
          step,
          evaluation,
          structural,
          intervention: this.pendingIntervention,
          suppressedByCooldown: false,
          preIntervention: false,
        };
      }

      if (sprintPacing) {
        const isStrictEscalation = sprintPacing.level > this.lastInterventionLevel;
        if (this.cooldownRemaining > 0 && !isStrictEscalation) {
          this.suppressedByCooldown += 1;
          return {
            step,
            evaluation,
            structural,
            intervention: null,
            suppressedByCooldown: true,
            preIntervention: false,
          };
        }
        this.pendingIntervention = Object.freeze({
          level: sprintPacing.level,
          pattern: ANTI_PATTERNS.SPRINT_PACING,
          consecutiveLowSteps: 0,
          reasons: Object.freeze([sprintPacing.signal]),
          structuralSignals: Object.freeze([sprintPacing.signal, ...structural.signals]),
          latestStep: step,
          turnStep: this.turnStepCount,
          budgetSteps: sprintPacing.budgetSteps,
          remainingSteps: sprintPacing.remainingSteps,
        });
        return {
          step,
          evaluation,
          structural,
          intervention: this.pendingIntervention,
          suppressedByCooldown: false,
          preIntervention: false,
        };
      }

      if (structural.readThrashRisk && this.cooldownRemaining === 0) {
        const level = INTERVENTION_LEVELS.BATCH_REPLAN;
        const pattern = policy.classifyAntiPattern({
          recentSteps: this.recentSteps,
          consecutiveLowSteps: 0,
          level,
          structural,
        });
        this.pendingIntervention = Object.freeze({
          level,
          pattern,
          consecutiveLowSteps: 0,
          reasons: Object.freeze(["repeated_read_thrashing"]),
          structuralSignals: structural.signals,
          latestStep: step,
        });
        return {
          step,
          evaluation,
          structural,
          intervention: this.pendingIntervention,
          suppressedByCooldown: false,
          preIntervention: false,
        };
      }

      if (conservativeBatchRisk && this.cooldownRemaining === 0) {
        this.pendingIntervention = Object.freeze({
          level: INTERVENTION_LEVELS.BATCH_REPLAN,
          pattern: ANTI_PATTERNS.CONSERVATIVE_BATCHING,
          consecutiveLowSteps: this.turnLowPeakStreak,
          reasons: Object.freeze([`conservative_batching(${this.turnLowPeakStreak}/${throughputWindow})`]),
          structuralSignals: Object.freeze([conservativeSignal]),
          latestStep: step,
        });
        return {
          step,
          evaluation,
          structural,
          intervention: this.pendingIntervention,
          suppressedByCooldown: false,
          preIntervention: false,
        };
      }

      return {
        step,
        evaluation,
        structural,
        intervention: null,
        suppressedByCooldown: false,
        preIntervention: false,
      };
    }

    let level = INTERVENTION_LEVELS.NONE;
    if (
      this.consecutiveLowSteps >= policy.config.escalationThreshold ||
      structural.retryRisk ||
      (sprintPacing && sprintPacing.level >= INTERVENTION_LEVELS.ARCHITECTURE_REVIEW)
    ) {
      level = INTERVENTION_LEVELS.ARCHITECTURE_REVIEW;
    } else if (
      this.consecutiveLowSteps >= policy.config.consecutiveThreshold ||
      structural.readThrashRisk ||
      Boolean(sprintPacing) ||
      conservativeBatchRisk
    ) {
      level = INTERVENTION_LEVELS.BATCH_REPLAN;
    }

    if (level === INTERVENTION_LEVELS.NONE) {
      this.pendingIntervention = null;
      if (this.cooldownRemaining > 0) this.cooldownRemaining -= 1;
      return {
        step,
        evaluation,
        structural,
        intervention: null,
        suppressedByCooldown: false,
        preIntervention: false,
      };
    }

    const isStrictEscalation = level > this.lastInterventionLevel;
    if (this.cooldownRemaining > 0 && !isStrictEscalation) {
      this.cooldownRemaining -= 1;
      this.suppressedByCooldown += 1;
      this.pendingIntervention = null;
      return {
        step,
        evaluation,
        structural,
        intervention: null,
        suppressedByCooldown: true,
        preIntervention: false,
      };
    }

    const useSprintPacing = Boolean(sprintPacing && !structural.retryRisk);
    const useConservative = Boolean(
      !useSprintPacing &&
        !structural.retryRisk &&
        !structural.readThrashRisk &&
        this.consecutiveLowSteps < policy.config.consecutiveThreshold &&
        conservativeBatchRisk,
    );
    const pattern = useSprintPacing
      ? ANTI_PATTERNS.SPRINT_PACING
      : useConservative
        ? ANTI_PATTERNS.CONSERVATIVE_BATCHING
        : policy.classifyAntiPattern({
            recentSteps: this.recentSteps,
            consecutiveLowSteps: this.consecutiveLowSteps,
            level,
            structural,
          });

    this.pendingIntervention = Object.freeze({
      level,
      pattern,
      consecutiveLowSteps: useConservative ? this.turnLowPeakStreak : this.consecutiveLowSteps,
      reasons: useSprintPacing
        ? Object.freeze([sprintPacing.signal, ...evaluation.reasons])
        : useConservative
          ? Object.freeze([`conservative_batching(${this.turnLowPeakStreak}/${throughputWindow})`, ...evaluation.reasons])
          : evaluation.reasons,
      structuralSignals: useSprintPacing
        ? Object.freeze([sprintPacing.signal, ...structural.signals])
        : useConservative
          ? Object.freeze([conservativeSignal, ...structural.signals])
          : structural.signals,
      latestStep: step,
      ...(useSprintPacing
        ? {
            turnStep: this.turnStepCount,
            budgetSteps: sprintPacing.budgetSteps,
            remainingSteps: sprintPacing.remainingSteps,
          }
        : {}),
    });

    return {
      step,
      evaluation,
      structural,
      intervention: this.pendingIntervention,
      suppressedByCooldown: false,
      preIntervention: false,
    };
  }

  /**
   * Consume the pending intervention when injecting (or recording in shadow mode)
   * before the next model call.
   * Cancels stale interventions if an in-flight step has already batched.
   * @param {{ shadow?: boolean, cooldownSteps?: number, policy?: import("./EfficiencyPolicy.js").EfficiencyPolicy }} [options]
   * @returns {PendingIntervention | null}
   */
  consumePendingIntervention({ shadow = false, cooldownSteps = 0, policy = null } = {}) {
    const current = this.pendingIntervention;
    if (!current) return null;

    // If a step currently finishing on the async event bus already batched cleanly,
    // cancel the stale intervention instead of nagging the next turn.
    if (policy && this.inFlightSteps.size > 0 && current.pattern !== ANTI_PATTERNS.SPRINT_PACING) {
      for (const bucket of this.inFlightSteps.values()) {
        const isConservative = current.pattern === ANTI_PATTERNS.CONSERVATIVE_BATCHING;
        const inFlightHit = isConservative
          ? bucket.toolNames.length >= policy.config.peakBatchTools ||
            (bucket.failedCount === 0 &&
              (bucket.scriptBatchCount > 0 ||
                bucket.toolNames.some((n) => policy.compoundBatchTools.has(String(n).toLowerCase()))))
          : policy.classifyBatchActivity(bucket.toolNames, bucket.failedCount, bucket.scriptBatchCount).batched;
        if (inFlightHit) {
          this.pendingIntervention = null;
          this.consecutiveLowSteps = 0;
          if (isConservative) this.turnLowPeakStreak = 0;
          this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
          return null;
        }
      }
    }

    this.pendingIntervention = null;
    if (current.pattern === ANTI_PATTERNS.CONSERVATIVE_BATCHING) {
      this.turnLowPeakStreak = 0;
    }
    this.lastInterventionLevel = current.level;
    this.lastGuardEvent = {
      level: current.level,
      pattern: current.pattern,
      reasons: current.reasons,
      ts: Date.now(),
    };
    this.cooldownRemaining =
      current.pattern === ANTI_PATTERNS.RETRY_LOOP
        ? Math.min(cooldownSteps, 3)
        : cooldownSteps;
    for (const msgID of this.inFlightSteps.keys()) {
      this.preInterventionMessageIDs.add(msgID);
    }
    this.patternCounts[current.pattern] = (this.patternCounts[current.pattern] || 0) + 1;
    if (shadow) {
      this.totalShadowTriggers += 1;
    } else {
      this.totalInterventions += 1;
    }
    return current;
  }

  /**
   * Push a pending input-delta slot into the rolling 3-item I/O queue right before a model call.
   * @param {number} deltaIn
   */
  pushPendingInputIo(deltaIn) {
    const tokens = Math.round(Number(deltaIn) || 0);
    const tail = this.ioQueue[this.ioQueue.length - 1];
    if (tail && tail.kind === "in" && tail.pending) {
      tail.tokens = tokens;
      return;
    }
    this.ioQueue.push({ kind: "in", tokens, pending: true });
    while (this.ioQueue.length > 3) this.ioQueue.shift();
  }

  /**
   * Finalize the current step's input delta (replacing any pending slot) and append its output slot,
   * keeping at most the latest 3 items in the rolling queue.
   * @param {{ deltaIn: number, outputTokens: number, cachePct: number, stepIndex: number }} entry
   */
  pushCompletedStepIo({ deltaIn, outputTokens, cachePct, stepIndex }) {
    const inTokens = Math.round(Number(deltaIn) || 0);
    const outTokens = Math.max(0, Math.round(Number(outputTokens) || 0));
    const tail = this.ioQueue[this.ioQueue.length - 1];
    if (tail && tail.kind === "in" && tail.pending) {
      tail.tokens = inTokens;
      tail.pending = false;
      tail.stepIndex = stepIndex;
    } else {
      this.ioQueue.push({ kind: "in", tokens: inTokens, pending: false, stepIndex });
    }
    this.ioQueue.push({
      kind: "out",
      tokens: outTokens,
      cachePct: Math.max(0, Math.min(100, Math.round(Number(cachePct) || 0))),
      pending: false,
      stepIndex,
    });
    while (this.ioQueue.length > 3) this.ioQueue.shift();
  }

  /**
   * Record a compact step entry in the in-memory trace ring buffer (max 100 steps).
   * @param {Record<string, any>} entry
   */
  appendTraceEntry(entry) {
    if (this.traceHistory.length > 0) {
      const prev = this.traceHistory[this.traceHistory.length - 1];
      if (prev.nextDeltaIn === null && typeof entry.totalInputTokens === "number") {
        prev.nextDeltaIn = entry.totalInputTokens - prev.totalInputTokens;
      }
    }
    this.traceHistory.push({ ...entry, nextDeltaIn: null });
    if (this.traceHistory.length > 100) {
      this.traceHistory.shift();
    }
  }

  resetStreak() {
    this.consecutiveLowSteps = 0;
    this.turnLowPeakStreak = 0;
    this.turnStepCount = 0;
    this.turnHasWriteOrDispatch = false;
    this.cooldownRemaining = 0;
    this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
    this.pendingIntervention = null;
    this.lastGuardEvent = null;
    this.preInterventionMessageIDs.clear();
  }

  getSnapshot() {
    const last = this.recentSteps[this.recentSteps.length - 1] || null;
    return {
      sessionID: this.sessionID,
      isSubagent: this.isSubagent,
      enabledOverride: this.enabledOverride,
      modeOverride: this.modeOverride,
      profileOverride: this.profileOverride,
      totalStepsObserved: this.totalStepsObserved,
      turnStepCount: this.turnStepCount,
      turnHasWriteOrDispatch: this.turnHasWriteOrDispatch,
      consecutiveLowSteps: this.consecutiveLowSteps,
      cooldownRemaining: this.cooldownRemaining,
      lastInterventionLevel: this.lastInterventionLevel,
      totalInterventions: this.totalInterventions,
      totalShadowTriggers: this.totalShadowTriggers,
      suppressedByCooldown: this.suppressedByCooldown,
      patternCounts: { ...this.patternCounts },
      pendingLevel: this.pendingIntervention?.level ?? INTERVENTION_LEVELS.NONE,
      pendingPattern: this.pendingIntervention?.pattern ?? ANTI_PATTERNS.NONE,
      lastStep: last
        ? {
            messageID: last.messageID,
            outputTokens: last.outputTokens,
            inputDeltaTokens: last.inputDeltaTokens,
            toolCount: last.toolCount,
            toolNames: last.toolNames,
            failedToolCount: last.failedToolCount,
            finish: last.finish,
          }
        : null,
    };
  }
}
