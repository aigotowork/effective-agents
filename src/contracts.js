import os from "node:os";
import path from "node:path";

/**
 * Domain contracts and configuration normalization for effective-agents.
 */

export const PLUGIN_ID = "effective-agents";
export const DEFAULT_TELEMETRY_LOG_PATH = path.join(
  os.homedir(),
  ".local",
  "share",
  "opencode",
  "effective-agents.jsonl",
);

export const RUNTIME_MODES = Object.freeze({
  ENFORCE: "enforce",
  SHADOW: "shadow",
});

export const INJECTION_TARGETS = Object.freeze({
  MESSAGES_TAIL: "messages-tail",
  SYSTEM: "system",
});

export const INTERVENTION_LEVELS = Object.freeze({
  NONE: 0,
  BATCH_REPLAN: 1,
  ARCHITECTURE_REVIEW: 2,
});

export const ANTI_PATTERNS = Object.freeze({
  NONE: "none",
  SERIAL_EXPLORATION: "serial-exploration",
  MICRO_PATCHING: "micro-patching",
  RETRY_LOOP: "retry-loop",
  STALLED_DRIFT: "stalled-drift",
});

export const TOKEN_MATCH_MODES = Object.freeze({
  BOTH: "both",
  EITHER: "either",
  OUTPUT_ONLY: "output-only",
  INPUT_DELTA_ONLY: "input-delta-only",
});

export const DEFAULT_COMPOUND_BATCH_TOOLS = Object.freeze([
  "browser_batch",
  "execute",
  "multiedit",
  "apply_patch",
]);

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  mode: RUNTIME_MODES.ENFORCE,
  enableBaseline: true,
  enableRuntimeGuard: true,
  injectionTarget: INJECTION_TARGETS.MESSAGES_TAIL,
  minOutputTokens: 2000,
  minInputDeltaTokens: 2000,
  batchToolThreshold: 3,
  compoundBatchTools: DEFAULT_COMPOUND_BATCH_TOOLS,
  consecutiveThreshold: 2,
  escalationThreshold: 4,
  cooldownSteps: 2,
  tokenMatchMode: TOKEN_MATCH_MODES.BOTH,
  includeReasoningInOutput: false,
  ignoreFinalStopWithoutTools: true,
  ignoreSubagents: false,
  repeatedTargetThreshold: 3,
  repeatedFailureThreshold: 2,
  windowSize: 12,
  language: "zh-CN",
  commandPrefix: "/effective-agents",
  telemetryLogPath: null,
});

/**
 * @typedef {Object} EffectiveAgentsConfig
 * @property {boolean} enabled
 * @property {"enforce"|"shadow"} mode
 * @property {boolean} enableBaseline
 * @property {boolean} enableRuntimeGuard
 * @property {"messages-tail"|"system"} injectionTarget
 * @property {number} minOutputTokens
 * @property {number} minInputDeltaTokens
 * @property {number} batchToolThreshold
 * @property {readonly string[]} compoundBatchTools
 * @property {number} consecutiveThreshold
 * @property {number} escalationThreshold
 * @property {number} cooldownSteps
 * @property {"both"|"either"|"output-only"|"input-delta-only"} tokenMatchMode
 * @property {boolean} includeReasoningInOutput
 * @property {boolean} ignoreFinalStopWithoutTools
 * @property {boolean} ignoreSubagents
 * @property {number} repeatedTargetThreshold
 * @property {number} repeatedFailureThreshold
 * @property {number} windowSize
 * @property {"zh-CN"|"en"} language
 * @property {string} commandPrefix
 * @property {string | null} telemetryLogPath
 */

function asPositiveInt(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 1 ? Math.floor(num) : fallback;
}

function asNonNegativeInt(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : fallback;
}

/**
 * Normalize raw plugin options into a validated immutable configuration object.
 * @param {Record<string, unknown>} [raw]
 * @returns {Readonly<EffectiveAgentsConfig>}
 */
export function normalizeConfig(raw = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const consecutiveThreshold = asPositiveInt(
    source.consecutiveThreshold,
    DEFAULT_CONFIG.consecutiveThreshold,
  );
  const escalationThreshold = Math.max(
    consecutiveThreshold + 1,
    asPositiveInt(source.escalationThreshold, DEFAULT_CONFIG.escalationThreshold),
  );

  const validTokenModes = new Set(Object.values(TOKEN_MATCH_MODES));
  const tokenMatchMode = validTokenModes.has(source.tokenMatchMode)
    ? source.tokenMatchMode
    : DEFAULT_CONFIG.tokenMatchMode;

  const validRuntimeModes = new Set(Object.values(RUNTIME_MODES));
  const mode = validRuntimeModes.has(source.mode) ? source.mode : DEFAULT_CONFIG.mode;

  const validTargets = new Set(Object.values(INJECTION_TARGETS));
  const injectionTarget = validTargets.has(source.injectionTarget)
    ? source.injectionTarget
    : DEFAULT_CONFIG.injectionTarget;

  const language = source.language === "en" ? "en" : "zh-CN";
  let telemetryLogPath = DEFAULT_CONFIG.telemetryLogPath;
  if (source.telemetryLogPath === false || source.telemetryLogPath === null || source.telemetryLogPath === "") {
    telemetryLogPath = null;
  } else if (typeof source.telemetryLogPath === "string" && source.telemetryLogPath.trim().length > 0) {
    telemetryLogPath = source.telemetryLogPath.trim();
  }

  return Object.freeze({
    enabled: source.enabled !== false,
    mode,
    enableBaseline: source.enableBaseline !== false,
    enableRuntimeGuard: source.enableRuntimeGuard !== false,
    injectionTarget,
    minOutputTokens: asNonNegativeInt(source.minOutputTokens, DEFAULT_CONFIG.minOutputTokens),
    minInputDeltaTokens: asNonNegativeInt(
      source.minInputDeltaTokens,
      DEFAULT_CONFIG.minInputDeltaTokens,
    ),
    batchToolThreshold: asPositiveInt(
      source.batchToolThreshold,
      DEFAULT_CONFIG.batchToolThreshold,
    ),
    compoundBatchTools: Object.freeze(
      Array.isArray(source.compoundBatchTools)
        ? source.compoundBatchTools
            .filter((name) => typeof name === "string" && name.trim().length > 0)
            .map((name) => name.trim().toLowerCase())
        : [...DEFAULT_COMPOUND_BATCH_TOOLS],
    ),
    consecutiveThreshold,
    escalationThreshold,
    cooldownSteps: asNonNegativeInt(source.cooldownSteps, DEFAULT_CONFIG.cooldownSteps),
    tokenMatchMode,
    includeReasoningInOutput: source.includeReasoningInOutput === true,
    ignoreFinalStopWithoutTools: source.ignoreFinalStopWithoutTools !== false,
    ignoreSubagents: source.ignoreSubagents === true,
    repeatedTargetThreshold: asPositiveInt(
      source.repeatedTargetThreshold,
      DEFAULT_CONFIG.repeatedTargetThreshold,
    ),
    repeatedFailureThreshold: asPositiveInt(
      source.repeatedFailureThreshold,
      DEFAULT_CONFIG.repeatedFailureThreshold,
    ),
    windowSize: Math.max(
      escalationThreshold + 2,
      asPositiveInt(source.windowSize, DEFAULT_CONFIG.windowSize),
    ),
    language,
    commandPrefix:
      typeof source.commandPrefix === "string" && source.commandPrefix.startsWith("/")
        ? source.commandPrefix
        : DEFAULT_CONFIG.commandPrefix,
    telemetryLogPath,
  });
}
