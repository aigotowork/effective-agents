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

export const WRITE_TOOLS = new Set([
  "write",
  "write_to_file",
  "edit",
  "replace_file_content",
  "apply_patch",
  "multiedit",
  "patch",
]);

export const EXEC_TOOLS = new Set(["shell", "bash", "execute", "terminal"]);

const FILE_SCRIPT_EXEC_RE =
  /^(?:[A-Z_][A-Z0-9_]*=\S+\s+)*(?:env\s+)?(?:python3?|node|bun|deno|tsx|ts-node|bash|sh|zsh)\s+(?:-[a-zA-Z0-9]+\s+)*(?:"[^"*?]+\.(?:py|mjs|cjs|js|ts|sh|bash|zsh)"|'[^'*?]+\.(?:py|mjs|cjs|js|ts|sh|bash|zsh)'|[^\s"'*?]+\.(?:py|mjs|cjs|js|ts|sh|bash|zsh))(?:\s|$)/;

const DIRECT_SCRIPT_EXEC_RE =
  /^(?:[A-Z_][A-Z0-9_]*=\S+\s+)*(?:\.\/|\/)[^\s"'*?]+\.(?:py|mjs|cjs|js|ts|sh|bash|zsh)(?:\s|$)/;

const HEREDOC_RE = /<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_]*['"]?/;

const READ_ONLY_SHELL_RE =
  /^(?:[A-Z_][A-Z0-9_]*=\S+\s+)*(?:git\s+(?:diff|log|show|status|branch|rev-parse|ls-files)|rg|grep|egrep|fgrep|cat|head|tail|ls|find|wc|tree|stat|file|which|pwd|sed\s+-n)(?:\s|$)/;

/**
 * True when a shell command is purely read-only inspection (e.g. `git diff`, `rg`, `cat`).
 * Used to prevent stdout containing source-code error strings from falsely counting as failures.
 * @param {string | null | undefined} command
 * @returns {boolean}
 */
export function isReadOnlyShellCommand(command) {
  if (typeof command !== "string") return false;
  return READ_ONLY_SHELL_RE.test(command.trim());
}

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
 * @property {boolean} preserveStreak
 * @property {boolean} lowEfficiency
 * @property {boolean} batched
 * @property {readonly string[]} reasons
 */

/**
 * @typedef {Object} StructuralSignals
 * @property {boolean} structuralRisk
 * @property {boolean} retryRisk
 * @property {boolean} readThrashRisk
 * @property {readonly string[]} signals
 * @property {readonly string[]} retrySignals
 * @property {readonly string[]} readThrashSignals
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
   * True when a step reaches a high-throughput peak (macro window reset):
   * - outputTokens >= peakOutputTokens (default 5000), OR
   * - inputDeltaTokens >= peakInputDeltaTokens (default 8000), OR
   * - toolCount >= peakBatchTools (default 6), OR
   * - failure-free compound batch tool / file-backed batch script.
   * @param {import("./StepMetrics.js").StepMetrics} step
   * @returns {boolean}
   */
  isHighThroughputStep(step) {
    if (!step) return false;
    if (step.outputTokens >= this.config.peakOutputTokens) return true;
    if (typeof step.inputDeltaTokens === "number" && step.inputDeltaTokens >= this.config.peakInputDeltaTokens) {
      return true;
    }
    if (step.toolCount >= this.config.peakBatchTools) return true;
    if (step.failedToolCount === 0) {
      if (step.scriptBatchCount > 0) return true;
      for (const name of step.toolNames) {
        if (this.compoundBatchTools.has(String(name).toLowerCase())) return true;
      }
    }
    return false;
  }

  /**
   * True when a single failure-free exec step immediately verifies a preceding write step.
   * Exempt as neutral (preserves streak without incrementing) so clean 1-file edit->test
   * fixes never falsely trigger micro-patching, while repeated edit->test->edit->test
   * still accumulates streak on the edit steps.
   * @param {import("./StepMetrics.js").StepMetrics} step
   * @param {import("./StepMetrics.js").StepMetrics | null} prevStep
   * @returns {boolean}
   */
  isHealthyEditVerifyStep(step, prevStep) {
    if (!prevStep || step.failedToolCount > 0 || step.toolCount !== 1) return false;
    const toolLower = String(step.toolNames[0] || "").toLowerCase();
    if (!EXEC_TOOLS.has(toolLower)) return false;
    return prevStep.toolNames.some((name) => WRITE_TOOLS.has(String(name).toLowerCase()));
  }

  /**
   * Evaluate a single completed step against configured token and behavioral thresholds.
   * @param {import("./StepMetrics.js").StepMetrics} step
   * @param {import("./StepMetrics.js").StepMetrics | null} [prevStep]
   * @returns {StepEvaluation}
   */
  evaluateStep(step, prevStep = null) {
    if (step.isProtocolFailure) {
      return Object.freeze({
        exempt: true,
        preserveStreak: true,
        lowEfficiency: false,
        batched: false,
        reasons: Object.freeze([]),
      });
    }

    if (this.config.ignoreFinalStopWithoutTools && step.isFinalStopWithoutTools) {
      return Object.freeze({
        exempt: true,
        preserveStreak: false,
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
        preserveStreak: false,
        lowEfficiency: false,
        batched: true,
        reasons: Object.freeze([batchActivity.reason]),
      });
    }

    if (this.isHealthyEditVerifyStep(step, prevStep)) {
      return Object.freeze({
        exempt: true,
        preserveStreak: true,
        lowEfficiency: false,
        batched: false,
        reasons: Object.freeze(["healthy_edit_verify"]),
      });
    }

    const lowOutput = step.outputTokens < this.config.minOutputTokens;
    const hasInputDelta = typeof step.inputDeltaTokens === "number";
    const lowInputDelta = hasInputDelta && step.inputDeltaTokens < this.config.minInputDeltaTokens;
    const isSingleRead =
      step.toolCount === 1 && READ_ONLY_TOOLS.has(String(step.toolNames[0] || "").toLowerCase());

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
        // Also flag serial single-tool reads regardless of file size (high inputDelta)
        // when output stays below minOutputTokens.
        lowEfficiency = hasInputDelta && lowOutput && (lowInputDelta || isSingleRead);
        break;
    }

    const reasons = [];
    if (lowOutput) {
      reasons.push(`output(${step.outputTokens}) < ${this.config.minOutputTokens}`);
    }
    if (lowInputDelta) {
      reasons.push(`input_delta(${step.inputDeltaTokens}) < ${this.config.minInputDeltaTokens}`);
    } else if (isSingleRead && lowEfficiency) {
      reasons.push(`serial_single_read(${step.toolNames[0]})`);
    }
    if (step.toolCount === 1 && lowEfficiency && !isSingleRead) {
      reasons.push(`single_tool(${step.toolNames[0] || "tool"})`);
    }

    return Object.freeze({
      exempt: false,
      preserveStreak: false,
      lowEfficiency,
      batched: false,
      reasons: Object.freeze(reasons),
    });
  }

  /**
   * Detect structural thrashing across a sliding window of recent steps:
   * - Consecutive tool failures (`consecutive_tool_failures`)
   * - Alternating/windowed tool failures (`windowed_tool_failures`, e.g. fail -> edit -> fail)
   * - Repeatedly modifying or executing the same target (`repeated_target` -> retryRisk)
   * - Repeatedly reading the exact same unpaginated/same-slice target (`repeated_read` -> readThrashRisk)
   * @param {readonly import("./StepMetrics.js").StepMetrics[]} recentSteps
   * @returns {StructuralSignals}
   */
  detectStructuralSignals(recentSteps) {
    const retrySignals = [];
    const readThrashSignals = [];
    if (recentSteps.length === 0) {
      return Object.freeze({
        structuralRisk: false,
        retryRisk: false,
        readThrashRisk: false,
        signals: Object.freeze([]),
        retrySignals: Object.freeze([]),
        readThrashSignals: Object.freeze([]),
      });
    }

    const latestStep = recentSteps[recentSteps.length - 1];
    const latestTargets = new Set(latestStep.targets);

    let consecutiveFailureSteps = 0;
    for (let i = recentSteps.length - 1; i >= 0; i -= 1) {
      if (recentSteps[i].failedToolCount > 0) {
        consecutiveFailureSteps += 1;
      } else {
        break;
      }
    }
    if (consecutiveFailureSteps >= this.config.repeatedFailureThreshold) {
      retrySignals.push(`consecutive_tool_failures(${consecutiveFailureSteps})`);
    } else if (latestStep.failedToolCount > 0) {
      const failWindow = recentSteps.slice(-this.config.failureWindowSteps);
      let windowedFailures = 0;
      for (const s of failWindow) {
        if (s.failedToolCount > 0) windowedFailures += 1;
      }
      if (windowedFailures >= this.config.repeatedFailureThreshold) {
        retrySignals.push(`windowed_tool_failures(${windowedFailures}/${failWindow.length})`);
      }
    }

    const targetLookback = Math.max(
      this.config.repeatedTargetThreshold * 2 - 1,
      this.config.repeatedTargetThreshold,
    );
    const tail = recentSteps.slice(-targetLookback);
    const targetCounts = new Map();
    for (const step of tail) {
      const uniqueTargetsInStep = new Set(step.targets);
      for (const target of uniqueTargetsInStep) {
        targetCounts.set(target, (targetCounts.get(target) || 0) + 1);
      }
    }
    for (const [target, count] of targetCounts.entries()) {
      if (count >= this.config.repeatedTargetThreshold && latestTargets.has(target)) {
        if (target.startsWith("read:")) {
          readThrashSignals.push(`repeated_read(${target} x${count})`);
        } else {
          retrySignals.push(`repeated_target(${target} x${count})`);
        }
      }
    }

    const signals = [...retrySignals, ...readThrashSignals];
    return Object.freeze({
      structuralRisk: retrySignals.length > 0,
      retryRisk: retrySignals.length > 0,
      readThrashRisk: readThrashSignals.length > 0,
      signals: Object.freeze(signals),
      retrySignals: Object.freeze(retrySignals),
      readThrashSignals: Object.freeze(readThrashSignals),
    });
  }

  /**
   * Classify the dominant execution anti-pattern for targeted intervention.
   * @param {Object} params
   * @param {readonly import("./StepMetrics.js").StepMetrics[]} params.recentSteps
   * @param {number} params.consecutiveLowSteps
   * @param {number} params.level
   * @param {StructuralSignals} params.structural
   * @returns {string}
   */
  classifyAntiPattern({ recentSteps, consecutiveLowSteps, level, structural }) {
    if (level === INTERVENTION_LEVELS.NONE) {
      return ANTI_PATTERNS.NONE;
    }

    if (structural.retryRisk) {
      return ANTI_PATTERNS.RETRY_LOOP;
    }

    if (structural.readThrashRisk) {
      return level >= INTERVENTION_LEVELS.ARCHITECTURE_REVIEW
        ? ANTI_PATTERNS.STALLED_DRIFT
        : ANTI_PATTERNS.SERIAL_EXPLORATION;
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
      // Escalated without failure/same-target retry evidence: distinguish fragmented
      // multi-file micro-patching from non-writing stalled drift.
      return writeCount > 0 ? ANTI_PATTERNS.MICRO_PATCHING : ANTI_PATTERNS.STALLED_DRIFT;
    }

    // Level 1: distinguish pure serial exploration vs fragmented micro-patching
    if (totalTools > 0 && readOnlyCount === totalTools) {
      return ANTI_PATTERNS.SERIAL_EXPLORATION;
    }

    return ANTI_PATTERNS.MICRO_PATCHING;
  }
}
