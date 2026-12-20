import { ANTI_PATTERNS, FLOW_GATE_MODES, FLOW_PHASES, PROFILES } from "../contracts.js";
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
    const gateMode = flowSnapshot.gateMode || FLOW_GATE_MODES.GATES;
    const transitionInstruction = this.#formatFlowTransition(flowSnapshot.phase, gateMode, isEn);
    return this.registry.render(this.config.language, templateName, {
      round: flowSnapshot.round,
      nextRound: flowSnapshot.round + 1,
      goalSuffix,
      gateMode,
      transitionInstruction,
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
   * Build phase- and gateMode-aware transition instructions so the lead agent
   * knows whether to call `ea_flow_advance` autonomously or stop at a human gate.
   * @param {string} phase
   * @param {string} gateMode
   * @param {boolean} isEn
   * @returns {string}
   */
  #formatFlowTransition(phase, gateMode, isEn) {
    const autoInGates =
      phase === FLOW_PHASES.BUILD ||
      phase === FLOW_PHASES.BLIND_AUDIT ||
      phase === FLOW_PHASES.SHIP;
    const canAuto =
      gateMode === FLOW_GATE_MODES.AUTO ||
      (gateMode === FLOW_GATE_MODES.GATES && autoInGates);

    const nextLabelMap = {
      [FLOW_PHASES.DESIGN]: "BUILD",
      [FLOW_PHASES.BUILD]: "BLIND_AUDIT",
      [FLOW_PHASES.BLIND_AUDIT]: "TRIAGE",
      [FLOW_PHASES.TRIAGE]: isEn ? "SHIP or next DESIGN" : "SHIP 或下一轮 DESIGN",
      [FLOW_PHASES.SPIKE]: isEn ? "next DESIGN" : "下一轮 DESIGN",
      [FLOW_PHASES.SHIP]: isEn ? "workflow completion" : "完成并关闭工作流",
    };
    const nextTarget = nextLabelMap[phase] || "NEXT";

    if (canAuto) {
      if (phase === FLOW_PHASES.SHIP) {
        return isEn
          ? "Once final verification passes and the handoff summary is ready, call `ea_flow_advance` directly to close the workflow."
          : "最终验证通过并准备好交付清单后，直接调用 `ea_flow_advance` 自动完成并关闭工作流。";
      }
      if (phase === FLOW_PHASES.BLIND_AUDIT) {
        return isEn
          ? "Once the report and `Audit Summary: P0=<n>, P1=<n>, P2=<n>` are written, call `ea_flow_advance` directly (passing `p0`/`p1`/`p2`) to enter `TRIAGE` and continue immediately — do not pause for `/ea-next`."
          : "报告及首行 `Audit Summary: P0=<数>, P1=<数>, P2=<数>` 落盘后，直接调用 `ea_flow_advance`（传入 `p0`/`p1`/`p2`）自动进入 `TRIAGE` 并继续归因，无需停下等待 `/ea-next`。";
      }
      return isEn
        ? `Once exit criteria for this phase are met, call \`ea_flow_advance\` directly to enter \`${nextTarget}\` and continue immediately — do not pause for \`/ea-next\`.`
        : `满足本阶段出口条件后，直接调用 \`ea_flow_advance\` 自动推进至 \`${nextTarget}\` 并立即继续执行，无需停下等待 \`/ea-next\`。`;
    }

    if (phase === FLOW_PHASES.TRIAGE) {
      return isEn
        ? "**Human Decision Gate**: stop after presenting the root-cause summary and P0/P1 counts; ask the user to run `/ea-next` (converge to `SHIP` or reloop `DESIGN`) or `/ea-spike <hypothesis> | <winMetric>`."
        : "**人工决策闸口**：输出根因归类与 P0/P1 计数后停下，提示用户执行 `/ea-next`（清零进 `SHIP` 或回流下一轮 `DESIGN`）或 `/ea-spike <假设> | <指标>`。";
    }
    return isEn
      ? `**Human Decision Gate**: present key artifacts and trade-offs concisely, then stop and ask the user to run \`/ea-next\` (optionally with extra notes) to enter \`${nextTarget}\`.`
      : `**人工决策闸口**：简明汇报本阶段核心产物与关键取舍后停下，提示用户执行 \`/ea-next\`（可附补充指令）进入 \`${nextTarget}\`。`;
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
