import { ANTI_PATTERNS } from "../contracts.js";
import { PromptRegistry } from "./PromptRegistry.js";

const PATTERN_TO_TEMPLATE = Object.freeze({
  [ANTI_PATTERNS.SERIAL_EXPLORATION]: "serial-exploration",
  [ANTI_PATTERNS.MICRO_PATCHING]: "micro-patching",
  [ANTI_PATTERNS.RETRY_LOOP]: "retry-loop",
  [ANTI_PATTERNS.STALLED_DRIFT]: "stalled-drift",
});

/**
 * Composes static baseline instructions and targeted anti-pattern interventions
 * backed by versioned Markdown templates in `prompts/`.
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
