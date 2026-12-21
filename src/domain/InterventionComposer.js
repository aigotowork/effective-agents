import { ANTI_PATTERNS, FLOW_GATE_MODES, FLOW_PHASES, PROFILES } from "../contracts.js";
import { PromptRegistry } from "./PromptRegistry.js";

const PATTERN_TO_TEMPLATE = Object.freeze({
  [ANTI_PATTERNS.SERIAL_EXPLORATION]: "serial-exploration",
  [ANTI_PATTERNS.MICRO_PATCHING]: "micro-patching",
  [ANTI_PATTERNS.RETRY_LOOP]: "retry-loop",
  [ANTI_PATTERNS.STALLED_DRIFT]: "stalled-drift",
  [ANTI_PATTERNS.SPRINT_PACING]: "sprint-pacing",
  [ANTI_PATTERNS.CONSERVATIVE_BATCHING]: "conservative-batching",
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
   * @param {boolean} [worker]
   * @returns {string | null}
   */
  getProfilePrompt(profile = this.config.profile, worker = false) {
    if (worker && profile === PROFILES.SPRINT) {
      return this.registry.render(this.config.language, "sprint-worker", { budgetSteps: this.config.sprintBudgetSteps });
    }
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
    const prevAuditPath = `${flowSnapshot.artifactDir}/rounds/r${prevRound}/audit.md`;
    const auditSummary =
      flowSnapshot.audit.p0 !== null && flowSnapshot.audit.p1 !== null
        ? `P0=${flowSnapshot.audit.p0}, P1=${flowSnapshot.audit.p1}, P2=${flowSnapshot.audit.p2 ?? 0}`
        : isEn
          ? "unrecorded"
          : "未记录";

    const spike = flowSnapshot.spike;
    const gateMode = flowSnapshot.gateMode || FLOW_GATE_MODES.AUTO;
    const auditScope = flowSnapshot.auditScope || "full";
    const transitionInstruction = this.#formatFlowTransition(flowSnapshot.phase, gateMode, isEn, auditScope);
    const auditScopeNote =
      auditScope === "targeted"
        ? isEn
          ? "**Targeted Re-Audit Scope**: verify ONLY the previously reported P0/P1 findings and the fix diff. Do not run a full re-audit of unrelated areas."
          : "**定向增量盲评范围**：仅核销上一轮未清零的 P0/P1 问题清单及本次修复 diff，不要对无关模块做全量重审。"
        : isEn
          ? "**Full Blind Audit Scope**: evaluate the delivered product as a whole."
          : "**全量盲评范围**：从产品全局独立评估实际交付质量。";
    const buildModeNote =
      auditScope === "none"
        ? isEn
          ? "This is a same-round targeted fix pass; once full verification passes, advance directly to `SHIP` without another blind audit."
          : "本轮为同轮局部修复；全量验证通过后直接进入 `SHIP` 收口，无需再做盲评。"
        : auditScope === "targeted"
          ? isEn
            ? "After fixing and verifying, advance to a targeted incremental `BLIND_AUDIT` focused on prior P0/P1 findings."
            : "修复并验证通过后，进入定向增量 `BLIND_AUDIT` 仅复核上次 P0/P1 问题。"
          : isEn
            ? "Design boundaries are frozen from `DESIGN`; focus strictly on high-density implementation, integration, and unified verification."
            : "设计边界已在 `DESIGN` 冻结，本阶段专注高密度实现、集成装配与全量验证。";
    return this.registry.render(this.config.language, templateName, {
      round: flowSnapshot.round,
      nextRound: flowSnapshot.round + 1,
      goalSuffix,
      artifactDir: flowSnapshot.artifactDir,
      gateMode,
      auditScope,
      auditScopeNote,
      buildModeNote,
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
      spikeReportPath: spike?.reportPath || `${flowSnapshot.artifactDir}/spikes/s1.md`,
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
  #formatFlowTransition(phase, gateMode, isEn, auditScope = "full") {
    const autoInGates =
      phase === FLOW_PHASES.BUILD ||
      phase === FLOW_PHASES.BLIND_AUDIT ||
      phase === FLOW_PHASES.SHIP;
    const canAuto =
      gateMode === FLOW_GATE_MODES.AUTO ||
      (gateMode === FLOW_GATE_MODES.GATES && autoInGates);

    const buildNext = auditScope === "none" ? "SHIP" : auditScope === "targeted" ? (isEn ? "targeted BLIND_AUDIT" : "定向增量 BLIND_AUDIT") : "BLIND_AUDIT";
    const nextLabelMap = {
      [FLOW_PHASES.DESIGN]: "BUILD",
      [FLOW_PHASES.BUILD]: buildNext,
      [FLOW_PHASES.BLIND_AUDIT]: "TRIAGE",
      [FLOW_PHASES.TRIAGE]: isEn ? "SHIP, same-round BUILD, or next DESIGN" : "SHIP、同轮 BUILD 或下一轮 DESIGN",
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
      return isEn
        ? `Use judgment. Skip unnecessary work; ask only for consequential decisions. When ready, call ea_flow_advance to continue to ${nextTarget}. Counts are optional; pass p0/p1 for blockers requiring another round.`
        : `自行判断，略过无价值的步骤，仅在关键取舍需要用户决定时询问。就绪后调用 ea_flow_advance 继续到 ${nextTarget}。计数可选；有阻断需回流时传 p0/p1。`;
    }

    if (phase === FLOW_PHASES.TRIAGE) {
      return isEn
        ? "**Human Decision Gate**: stop after presenting the root-cause summary; ask the user to run `/ea-next` (converge to `SHIP` or reloop `DESIGN`) or `/ea-spike <hypothesis> | <winMetric>`."
        : "**人工决策闸口**：输出根因归类后停下，提示用户执行 `/ea-next`（清零进 `SHIP` 或回流下一轮 `DESIGN`）或 `/ea-spike <假设> | <指标>`。";
    }
    return isEn
      ? `**Human Decision Gate**: present key artifacts and trade-offs concisely, then stop and ask the user to run \`/ea-next\` (optionally with extra notes) to enter \`${nextTarget}\`.`
      : `**人工决策闸口**：简明汇报本阶段核心产物与关键取舍后停下，提示用户执行 \`/ea-next\`（可附补充指令）进入 \`${nextTarget}\`。`;
  }

  /**
   * Render a targeted intervention directive for the classified anti-pattern.
   * @param {import("./SessionEfficiencyState.js").PendingIntervention} intervention
   * @param {boolean} [worker]
   * @returns {string}
   */
  compose(intervention, worker = false) {
    const templateName = PATTERN_TO_TEMPLATE[intervention.pattern] || "micro-patching";
    const signals =
      intervention.structuralSignals.length > 0
        ? intervention.structuralSignals.join(", ")
        : "none";

    if (worker && intervention.pattern === ANTI_PATTERNS.SPRINT_PACING) {
      const hint = this.config.language === "en"
        ? "Wrap up your assignment. Batch any remaining checks and return evidence, gaps and blockers to the lead."
        : "收尾当前分工。一次发起剩余必要检查，向主控汇报证据、未完成项和阻塞。";
      return `<system-reminder source="effective-agents" pattern="sprint-pacing">${signals}: ${hint}</system-reminder>`;
    }
    if (signals.includes("spike_budget_reached(")) {
      const hint = this.config.language === "en"
        ? "Experiment budget reached. Compare evidence with the hypothesis and summarize the result or remaining uncertainty."
        : "实验已到预算。对照假设和已有证据，汇报结果或仍然存在的不确定性。";
      return `<system-reminder source="effective-agents" pattern="sprint-pacing">${signals}: ${hint}</system-reminder>`;
    }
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
