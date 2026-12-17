import { ANTI_PATTERNS, INTERVENTION_LEVELS } from "../contracts.js";
import { StepMetrics } from "./StepMetrics.js";

/**
 * @typedef {Object} PendingIntervention
 * @property {number} level
 * @property {string} pattern
 * @property {number} consecutiveLowSteps
 * @property {readonly string[]} reasons
 * @property {readonly string[]} structuralSignals
 * @property {StepMetrics} latestStep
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
  constructor(sessionID, { isSubagent = false } = {}) {
    this.sessionID = sessionID;
    this.isSubagent = isSubagent;
    this.lastActivityAt = Date.now();
    /** @type {StepMetrics[]} */
    this.recentSteps = [];
    this.previousTotalInputTokens = null;
    this.consecutiveLowSteps = 0;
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
     * Active step accumulator keyed by assistantMessageID.
     * @type {Map<string, { agent: string, toolNames: string[], targets: string[], failedCount: number, scriptBatchCount: number, callNames: Map<string, string> }>}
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
   */
  #ensureBucket(messageID, agent = "unknown") {
    this.lastActivityAt = Date.now();
    let bucket = this.inFlightSteps.get(messageID);
    if (!bucket) {
      bucket = {
        agent,
        toolNames: [],
        targets: [],
        failedCount: 0,
        scriptBatchCount: 0,
        callNames: new Map(),
      };
      this.inFlightSteps.set(messageID, bucket);
    } else if (agent !== "unknown" && bucket.agent === "unknown") {
      bucket.agent = agent;
    }
    return bucket;
  }

  beginStep(messageID, agent = "unknown") {
    if (!messageID) return;
    this.#ensureBucket(messageID, agent);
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

  recordToolEvent(messageID, { callID, toolName, target = null, failed = false, isScriptBatch = false }) {
    if (!messageID) return;
    const bucket = this.#ensureBucket(messageID);
    if (failed) {
      bucket.failedCount += 1;
      return;
    }
    const resolvedName = toolName || (callID ? bucket.callNames.get(callID) : null) || "tool";
    bucket.toolNames.push(resolvedName);
    if (isScriptBatch) {
      bucket.scriptBatchCount += 1;
    }
    if (target) {
      bucket.targets.push(target);
    }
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
   */
  completeStep(stepPayload, policy) {
    const bucket = this.inFlightSteps.get(stepPayload.messageID);
    this.inFlightSteps.delete(stepPayload.messageID);
    const preIntervention = this.preInterventionMessageIDs.delete(stepPayload.messageID);

    const step = StepMetrics.fromStepData({
      messageID: stepPayload.messageID,
      agent: stepPayload.agent || bucket?.agent || "unknown",
      finish: stepPayload.finish || "unknown",
      tokens: stepPayload.tokens,
      previousTotalInputTokens: this.previousTotalInputTokens,
      includeReasoningInOutput: policy.config.includeReasoningInOutput,
      toolActivity: bucket,
    });

    if (step.totalInputTokens > 0) {
      this.previousTotalInputTokens = step.totalInputTokens;
    }

    this.totalStepsObserved += 1;
    this.recentSteps.push(step);
    if (this.recentSteps.length > policy.config.windowSize) {
      this.recentSteps.shift();
    }

    const evaluation = policy.evaluateStep(step);
    const structural = policy.detectStructuralSignals(this.recentSteps);

    if (evaluation.exempt) {
      if (step.isFinalStopWithoutTools) {
        this.consecutiveLowSteps = 0;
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
      // This step already ran before the latest intervention was injected;
      // update streak state accurately without burning post-intervention cooldown
      // or queuing a duplicate intervention.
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

    if (evaluation.lowEfficiency) {
      this.consecutiveLowSteps += 1;
    } else {
      this.consecutiveLowSteps = 0;
      this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
      this.pendingIntervention = null;
      if (this.cooldownRemaining > 0) this.cooldownRemaining -= 1;

      if (structural.structuralRisk && this.cooldownRemaining === 0) {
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
      (this.consecutiveLowSteps >= policy.config.consecutiveThreshold && structural.structuralRisk)
    ) {
      level = INTERVENTION_LEVELS.ARCHITECTURE_REVIEW;
    } else if (this.consecutiveLowSteps >= policy.config.consecutiveThreshold) {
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

    const pattern = policy.classifyAntiPattern({
      recentSteps: this.recentSteps,
      consecutiveLowSteps: this.consecutiveLowSteps,
      level,
      structural,
    });

    this.pendingIntervention = Object.freeze({
      level,
      pattern,
      consecutiveLowSteps: this.consecutiveLowSteps,
      reasons: evaluation.reasons,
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
    if (policy && this.inFlightSteps.size > 0) {
      for (const bucket of this.inFlightSteps.values()) {
        if (
          policy.classifyBatchActivity(bucket.toolNames, bucket.failedCount, bucket.scriptBatchCount)
            .batched
        ) {
          this.pendingIntervention = null;
          this.consecutiveLowSteps = 0;
          this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
          return null;
        }
      }
    }

    this.pendingIntervention = null;
    this.lastInterventionLevel = current.level;
    this.cooldownRemaining = cooldownSteps;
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

  resetStreak() {
    this.consecutiveLowSteps = 0;
    this.cooldownRemaining = 0;
    this.lastInterventionLevel = INTERVENTION_LEVELS.NONE;
    this.pendingIntervention = null;
    this.preInterventionMessageIDs.clear();
  }

  getSnapshot() {
    const last = this.recentSteps[this.recentSteps.length - 1] || null;
    return {
      sessionID: this.sessionID,
      isSubagent: this.isSubagent,
      totalStepsObserved: this.totalStepsObserved,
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
