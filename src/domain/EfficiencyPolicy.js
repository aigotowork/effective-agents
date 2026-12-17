import { ANTI_PATTERNS, INTERVENTION_LEVELS, TOKEN_MATCH_MODES } from "../contracts.js";

export const READ_ONLY_TOOLS = new Set([
  "read",
  "grep",
  "glob",
  "webfetch",
  "websearch",
  "skill",
  "list",
  "search",
]);

export const WRITE_TOOLS = new Set(["write", "edit", "apply_patch", "multiedit", "patch"]);

export const EXEC_TOOLS = new Set(["shell", "bash", "execute", "terminal"]);

const FILE_SCRIPT_EXEC_RE =
  /^(?:[A-Z_][A-Z0-9_]*=\S+\s+)*(?:env\s+)?(?:python3?|node|bun|deno|tsx|ts-node|bash|sh|zsh)\s+(?:-[a-zA-Z0-9]+\s+)*(?:"[^"*?]+\.(?:py|mjs|cjs|js|ts|sh|bash|zsh)"|'[^'*?]+\.(?:py|mjs|cjs|js|ts|sh|bash|zsh)'|[^\s"'*?]+\.(?:py|mjs|cjs|js|ts|sh|bash|zsh))(?:\s|$)/;

const DIRECT_SCRIPT_EXEC_RE =
  /^(?:[A-Z_][A-Z0-9_]*=\S+\s+)*(?:\.\/|\/)[^\s"'*?]+\.(?:py|mjs|cjs|js|ts|sh|bash|zsh)(?:\s|$)/;

const HEREDOC_RE = /<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_]*['"]?/;

/**
 * Identify shell commands that orchestrate a batch workflow:
 * - Executing a file-backed Python / Node.js / bash script (e.g. `node tmp/batch.mjs`, `python3 scripts/fix.py`, `./run.sh`)
 * - Multi-step compound orchestration (`>= 3` chained `&&` segments, `>= 3` non-empty script lines, or heredoc)
 * Excludes test runner invocations like `node --test ...` so single-command test retries remain tracked.
 * @param {string} command
 * @returns {boolean}
 */
export function isBatchShellCommand(command) {
  if (typeof command !== "string") return false;
  const trimmed = command.trim();
  if (!trimmed) return false;

  if (HEREDOC_RE.test(trimmed)) return true;

  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  if (nonEmptyLines.length >= 3) return true;

  const chainedSegments = trimmed
    .split(/\s*&&\s*/)
    .map((seg) => seg.trim())
    .filter(Boolean);
  if (chainedSegments.length >= 3) return true;

  // Single-line script file execution (excluding `node --test`)
  if (/\bnode\s+--test\b/.test(trimmed)) return false;
  return FILE_SCRIPT_EXEC_RE.test(trimmed) || DIRECT_SCRIPT_EXEC_RE.test(trimmed);
}

/**
 * @typedef {Object} StepEvaluation
 * @property {boolean} exempt
 * @property {boolean} lowEfficiency
 * @property {boolean} batched
 * @property {readonly string[]} reasons
 */

/**
 * Policy contract for judging whether a single model step is low-efficiency,
 * detecting structural loop patterns, and classifying the dominant anti-pattern.
 */
export class EfficiencyPolicy {
  /**
   * @param {Readonly<import("../contracts.js").EffectiveAgentsConfig>} config
   */
  constructor(config) {
    this.config = config;
    this.compoundBatchTools = new Set(
      (config.compoundBatchTools || []).map((name) => String(name).toLowerCase()),
    );
  }

  /**
   * True when a step's tool invocations represent high-density batched work:
   * - `>= batchToolThreshold` parallel calls
   * - a failure-free compound batch tool (e.g. `browser_batch`, `execute`, `multiedit`, `apply_patch`)
   * - a failure-free file-backed or multi-step batch script execution
   * @param {readonly string[]} toolNames
   * @param {number} [failedCount]
   * @param {number} [scriptBatchCount]
   * @returns {{ batched: boolean, reason: string | null }}
   */
  classifyBatchActivity(toolNames, failedCount = 0, scriptBatchCount = 0) {
    const list = Array.isArray(toolNames) ? toolNames : [];
    if (list.length >= this.config.batchToolThreshold) {
      return { batched: true, reason: `batched_tools(${list.length})` };
    }
    if (failedCount === 0) {
      for (const name of list) {
        const lower = String(name).toLowerCase();
        if (this.compoundBatchTools.has(lower)) {
          return { batched: true, reason: `compound_batch(${lower})` };
        }
      }
      if (scriptBatchCount > 0) {
        return { batched: true, reason: `script_batch(${scriptBatchCount})` };
      }
    }
    return { batched: false, reason: null };
  }

  /**
   * Evaluate a single completed step against configured token and batching thresholds.
   * @param {import("./StepMetrics.js").StepMetrics} step
   * @returns {StepEvaluation}
   */
  evaluateStep(step) {
    if (step.isProtocolFailure) {
      return Object.freeze({
        exempt: true,
        lowEfficiency: false,
        batched: false,
        reasons: Object.freeze([]),
      });
    }

    if (this.config.ignoreFinalStopWithoutTools && step.isFinalStopWithoutTools) {
      return Object.freeze({
        exempt: true,
        lowEfficiency: false,
        batched: false,
        reasons: Object.freeze([]),
      });
    }

    const batchActivity = this.classifyBatchActivity(
      step.toolNames,
      step.failedToolCount,
      step.scriptBatchCount,
    );
    if (batchActivity.batched) {
      return Object.freeze({
        exempt: false,
        lowEfficiency: false,
        batched: true,
        reasons: Object.freeze([batchActivity.reason]),
      });
    }

    const lowOutput = step.outputTokens < this.config.minOutputTokens;
    const hasInputDelta = typeof step.inputDeltaTokens === "number";
    const lowInputDelta = hasInputDelta && step.inputDeltaTokens < this.config.minInputDeltaTokens;

    let lowEfficiency = false;
    switch (this.config.tokenMatchMode) {
      case TOKEN_MATCH_MODES.EITHER:
        lowEfficiency = lowOutput || lowInputDelta;
        break;
      case TOKEN_MATCH_MODES.OUTPUT_ONLY:
        lowEfficiency = lowOutput;
        break;
      case TOKEN_MATCH_MODES.INPUT_DELTA_ONLY:
        lowEfficiency = lowInputDelta;
        break;
      case TOKEN_MATCH_MODES.BOTH:
      default:
        // Require a measured inputDelta baseline (step 2+ or post-compaction) so
        // normal session cold-start reads do not falsely trigger on tiny tasks.
        lowEfficiency = hasInputDelta && lowOutput && lowInputDelta;
        break;
    }

    const reasons = [];
    if (lowOutput) {
      reasons.push(`output(${step.outputTokens}) < ${this.config.minOutputTokens}`);
    }
    if (lowInputDelta) {
      reasons.push(`input_delta(${step.inputDeltaTokens}) < ${this.config.minInputDeltaTokens}`);
    }
    if (step.toolCount === 1 && lowEfficiency) {
      reasons.push(`single_tool(${step.toolNames[0] || "tool"})`);
    }

    return Object.freeze({
      exempt: false,
      lowEfficiency,
      batched: false,
      reasons: Object.freeze(reasons),
    });
  }

  /**
   * Detect structural thrashing across a sliding window of recent steps:
   * - Consecutive tool failures (patch-retry loop)
   * - Repeatedly touching the same scoped target (read/write/cmd) across separate steps
   * @param {readonly import("./StepMetrics.js").StepMetrics[]} recentSteps
   * @returns {{ structuralRisk: boolean, signals: readonly string[] }}
   */
  detectStructuralSignals(recentSteps) {
    const signals = [];
    if (recentSteps.length === 0) {
      return Object.freeze({ structuralRisk: false, signals: Object.freeze(signals) });
    }

    const lookback = Math.max(
      this.config.repeatedFailureThreshold,
      this.config.repeatedTargetThreshold,
    );
    const tail = recentSteps.slice(-lookback);

    let consecutiveFailureSteps = 0;
    for (let i = recentSteps.length - 1; i >= 0; i -= 1) {
      if (recentSteps[i].failedToolCount > 0) {
        consecutiveFailureSteps += 1;
      } else {
        break;
      }
    }
    if (consecutiveFailureSteps >= this.config.repeatedFailureThreshold) {
      signals.push(`consecutive_tool_failures(${consecutiveFailureSteps})`);
    }

    const targetCounts = new Map();
    for (const step of tail) {
      const uniqueTargetsInStep = new Set(step.targets);
      for (const target of uniqueTargetsInStep) {
        targetCounts.set(target, (targetCounts.get(target) || 0) + 1);
      }
    }
    for (const [target, count] of targetCounts.entries()) {
      if (count >= this.config.repeatedTargetThreshold) {
        signals.push(`repeated_target(${target} x${count})`);
      }
    }

    return Object.freeze({
      structuralRisk: signals.length > 0,
      signals: Object.freeze(signals),
    });
  }

  /**
   * Classify the dominant execution anti-pattern for targeted intervention.
   * @param {Object} params
   * @param {readonly import("./StepMetrics.js").StepMetrics[]} params.recentSteps
   * @param {number} params.consecutiveLowSteps
   * @param {number} params.level
   * @param {{ structuralRisk: boolean, signals: readonly string[] }} params.structural
   * @returns {string}
   */
  classifyAntiPattern({ recentSteps, consecutiveLowSteps, level, structural }) {
    if (level === INTERVENTION_LEVELS.NONE) {
      return ANTI_PATTERNS.NONE;
    }

    if (structural.structuralRisk) {
      return ANTI_PATTERNS.RETRY_LOOP;
    }

    const windowLen = Math.max(2, Math.min(consecutiveLowSteps || 2, recentSteps.length));
    const streakSteps = recentSteps.slice(-windowLen);

    let readOnlyCount = 0;
    let writeCount = 0;
    let totalTools = 0;

    for (const step of streakSteps) {
      for (const name of step.toolNames) {
        totalTools += 1;
        const lower = String(name).toLowerCase();
        if (READ_ONLY_TOOLS.has(lower)) readOnlyCount += 1;
        if (WRITE_TOOLS.has(lower)) writeCount += 1;
      }
    }

    if (level >= INTERVENTION_LEVELS.ARCHITECTURE_REVIEW) {
      // Escalated without explicit failure/same-target signal: long stall without convergence
      return writeCount > 0 ? ANTI_PATTERNS.RETRY_LOOP : ANTI_PATTERNS.STALLED_DRIFT;
    }

    // Level 1: distinguish pure serial exploration vs fragmented micro-patching
    if (totalTools > 0 && readOnlyCount === totalTools) {
      return ANTI_PATTERNS.SERIAL_EXPLORATION;
    }

    return ANTI_PATTERNS.MICRO_PATCHING;
  }
}
