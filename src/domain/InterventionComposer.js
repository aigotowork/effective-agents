import { ANTI_PATTERNS, FLOW_PHASES, PROFILES } from "../contracts.js";
import { PromptRegistry } from "./PromptRegistry.js";

const PATTERN_TO_TEMPLATE = Object.freeze({
  [ANTI_PATTERNS.SERIAL_EXPLORATION]: "serial-exploration",
  [ANTI_PATTERNS.MICRO_PATCHING]: "micro-patching",
  [ANTI_PATTERNS.RETRY_LOOP]: "retry-loop",
  [ANTI_PATTERNS.STALLED_DRIFT]: "stalled-drift",
  [ANTI_PATTERNS.SPRINT_PACING]: "sprint-pacing",
});

const PROFILE_TO_TEMPLATE = Object.freeze({
  [PROFILES.SPRINT]: "sprint",
  [PROFILES.SPRINT_TEAM]: "sprint-team",
});

const FLOW_PHASE_TO_TEMPLATE = Object.freeze({
  [FLOW_PHASES.DESIGN]: "flow-design",
  [FLOW_PHASES.BUILD]: "flow-build",
  [FLOW_PHASES.BLIND_AUDIT]: "flow-blind-audit",
  [FLOW_PHASES.TRIAGE]: "flow-triage",
  [FLOW_PHASES.SPIKE]: "flow-spike",
  [FLOW_PHASES.SHIP]: "flow-ship",
});

/**
 * Composes static baseline instructions, optional sprint profiles,
 * phase-aware workflow prompts, and targeted anti-pattern interventions.
 */
export class InterventionComposer {
  /**
   * @param {Readonly<import("../contracts.js").EffectiveAgentsConfig>} config
   * @param {PromptRegistry} [registry]
   */
  constructor(config, registry = new PromptRegistry()) {
    this.config = config;
    this.registry = registry;
  }

  /**
   * Return the static KV-cache-friendly baseline execution discipline prompt.
   * @returns {string}
   */
  getBaseline() {
    return this.registry.getTemplate(this.config.language, "baseline");
  }

  /**
   * Return the optional profile prompt (`sprint`, `sprint-team`), or null for `standard`.
   * @param {string} [profile]
   * @returns {string | null}
   */
  getProfilePrompt(profile = this.config.profile) {
    const templateName = PROFILE_TO_TEMPLATE[profile];
    if (!templateName) return null;
    return this.registry.getTemplate(this.config.language, templateName);
  }

  /**
   * Render the active workflow phase prompt (stable within a phase for KV-cache reuse).
   * @param {ReturnType<import("./FlowState.js").FlowState["getSnapshot"]> | null} flowSnapshot
   * @returns {string | null}
   */
  getFlowPhasePrompt(flowSnapshot) {
    if (!flowSnapshot || !flowSnapshot.active) return null;
    const templateName = FLOW_PHASE_TO_TEMPLATE[flowSnapshot.phase];
    if (!templateName) return null;
    const isEn = this.config.language === "en";
    const goalSuffix = flowSnapshot.goal
      ? isEn
        ? ` (Goal: ${flowSnapshot.goal})`
        : `（目标：${flowSnapshot.goal}）`
      : "";
    const prevRound = Math.max(1, flowSnapshot.round - 1);
    const prevAuditPath = `.ea/rounds/r${prevRound}/audit.md`;
    const auditSummary =
      flowSnapshot.audit.p0 !== null && flowSnapshot.audit.p1 !== null
        ? `P0=${flowSnapshot.audit.p0}, P1=${flowSnapshot.audit.p1}, P2=${flowSnapshot.audit.p2 ?? 0}`
        : isEn
          ? "unrecorded"
          : "未记录";

    const spike = flowSnapshot.spike;
    return this.registry.render(this.config.language, templateName, {
      round: flowSnapshot.round,
      nextRound: flowSnapshot.round + 1,
      goalSuffix,
      auditReportPath: flowSnapshot.auditReportPath,
      prevAuditPath,
      auditSummary,
      spikeId: spike?.id ?? 1,
      spikeHypothesis: spike?.hypothesis || (isEn ? "(define in spike report)" : "（请在实验报告中明确）"),
      spikeWinMetric:
        spike?.winMetric ||
        (isEn ? "(define quantifiable win metric before coding)" : "（动手前先写死可量化胜出指标）"),
      spikeBudgetSteps: spike?.budgetSteps ?? this.config.spikeBudgetSteps,
      spikeReportPath: spike?.reportPath || ".ea/spikes/s1.md",
    });
  }

  /**
   * Render a targeted intervention directive for the classified anti-pattern.
   * @param {import("./SessionEfficiencyState.js").PendingIntervention} intervention
   * @returns {string}
   */
  compose(intervention) {
    const templateName = PATTERN_TO_TEMPLATE[intervention.pattern] || "micro-patching";
    const signals =
      intervention.structuralSignals.length > 0
        ? intervention.structuralSignals.join(", ")
        : "none";

    return this.registry.render(this.config.language, templateName, {
      level: intervention.level,
      consecutiveLowSteps: intervention.consecutiveLowSteps,
      metrics: this.#formatMetrics(intervention),
      signals,
      turnStep: intervention.turnStep ?? 0,
      budgetSteps: intervention.budgetSteps ?? 0,
      remainingSteps: intervention.remainingSteps ?? 0,
    });
  }

  /**
   * @param {import("./SessionEfficiencyState.js").PendingIntervention} intervention
   * @returns {string}
   */
  #formatMetrics(intervention) {
    const step = intervention.latestStep;
    const parts = [`output=${step.outputTokens} tok`];
    if (typeof step.inputDeltaTokens === "number") {
      parts.push(`input_delta=${step.inputDeltaTokens} tok`);
    }
    parts.push(`tools=${step.toolCount}`);
    if (intervention.reasons.length > 0) {
      parts.push(intervention.reasons.join("; "));
    }
    return parts.join(", ");
  }
}
