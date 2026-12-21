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

export const PROFILES = Object.freeze({
  STANDARD: "standard",
  SPRINT: "sprint",
  SPRINT_TEAM: "sprint-team",
});

export const FLOW_PHASES = Object.freeze({
  DESIGN: "design",
  BUILD: "build",
  BLIND_AUDIT: "blind-audit",
  TRIAGE: "triage",
  SPIKE: "spike",
  SHIP: "ship",
});

export const FLOW_PHASE_ORDER = Object.freeze([
  FLOW_PHASES.DESIGN,
  FLOW_PHASES.BUILD,
  FLOW_PHASES.BLIND_AUDIT,
  FLOW_PHASES.TRIAGE,
  FLOW_PHASES.SPIKE,
  FLOW_PHASES.SHIP,
]);

export const FLOW_GATE_MODES = Object.freeze({
  GATES: "gates",
  AUTO: "auto",
  MANUAL: "manual",
});

export const FLOW_AUDIT_SCOPES = Object.freeze({
  FULL: "full",
  TARGETED: "targeted",
  NONE: "none",
});

export const FLOW_STATE_REL_PATH = "flow.json";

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
  SPRINT_PACING: "sprint-pacing",
  CONSERVATIVE_BATCHING: "conservative-batching",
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
  "subagent",
]);

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  mode: RUNTIME_MODES.ENFORCE,
  profile: PROFILES.STANDARD,
  enableBaseline: true,
  enableRuntimeGuard: true,
  injectionTarget: INJECTION_TARGETS.MESSAGES_TAIL,
  minOutputTokens: 2000,
  minInputDeltaTokens: 2000,
  batchToolThreshold: 3,
  compoundBatchTools: DEFAULT_COMPOUND_BATCH_TOOLS,
  consecutiveThreshold: 2,
  escalationThreshold: 4,
  cooldownSteps: 12,
  tokenMatchMode: TOKEN_MATCH_MODES.BOTH,
  includeReasoningInOutput: false,
  ignoreFinalStopWithoutTools: true,
  ignoreSubagents: false,
  repeatedTargetThreshold: 3,
  repeatedFailureThreshold: 2,
  failureWindowSteps: 4,
  sprintBudgetSteps: 10,
  sprintTeamBudgetSteps: 8,
  spikeBudgetSteps: 6,
  flowGateMode: FLOW_GATE_MODES.AUTO,
  flowAutoPrune: false,
  flowMaxAutoRounds: 3,
  flowSevereP0Threshold: 2,
  flowSevereP1Threshold: 5,
  throughputWindowSteps: 5,
  peakOutputTokens: 5000,
  peakInputDeltaTokens: 8000,
  peakBatchTools: 6,
  pruneReminderTokens: 180_000,
  pruneReminderMinTurns: 3,
  windowSize: 12,
  language: "en",
  commandPrefix: "/ea",
  telemetryLogPath: null,
  telemetryMaxBytes: 10 * 1024 * 1024,
  projectDir: null,
});

/**
 * @typedef {Object} EffectiveAgentsConfig
 * @property {boolean} enabled
 * @property {"enforce"|"shadow"} mode
 * @property {"standard"|"sprint"|"sprint-team"} profile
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
 * @property {number} failureWindowSteps
 * @property {number} sprintBudgetSteps
 * @property {number} sprintTeamBudgetSteps
 * @property {number} spikeBudgetSteps
 * @property {"gates"|"auto"|"manual"} flowGateMode
 * @property {boolean} flowAutoPrune
 * @property {number} flowMaxAutoRounds
 * @property {number} flowSevereP0Threshold
 * @property {number} flowSevereP1Threshold
 * @property {number} throughputWindowSteps
 * @property {number} peakOutputTokens
 * @property {number} peakInputDeltaTokens
 * @property {number} peakBatchTools
 * @property {number} pruneReminderTokens
 * @property {number} pruneReminderMinTurns
 * @property {number} windowSize
 * @property {"zh-CN"|"en"} language
 * @property {string} commandPrefix
 * @property {string | null} telemetryLogPath
 * @property {number} telemetryMaxBytes
 * @property {string | null} projectDir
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

  const validProfiles = new Set(Object.values(PROFILES));
  const profile = validProfiles.has(source.profile) ? source.profile : DEFAULT_CONFIG.profile;

  const validTargets = new Set(Object.values(INJECTION_TARGETS));
  const injectionTarget = validTargets.has(source.injectionTarget)
    ? source.injectionTarget
    : DEFAULT_CONFIG.injectionTarget;

  const validFlowGateModes = new Set(Object.values(FLOW_GATE_MODES));
  const flowGateMode = validFlowGateModes.has(source.flowGateMode)
    ? source.flowGateMode
    : DEFAULT_CONFIG.flowGateMode;

  const language = source.language === "zh-CN" ? "zh-CN" : "en";
  let telemetryLogPath = DEFAULT_CONFIG.telemetryLogPath;
  if (source.telemetryLogPath === false || source.telemetryLogPath === null || source.telemetryLogPath === "") {
    telemetryLogPath = null;
  } else if (typeof source.telemetryLogPath === "string" && source.telemetryLogPath.trim().length > 0) {
    telemetryLogPath = source.telemetryLogPath.trim();
  }

  const repeatedFailureThreshold = asPositiveInt(
    source.repeatedFailureThreshold,
    DEFAULT_CONFIG.repeatedFailureThreshold,
  );
  const failureWindowSteps = Math.max(
    repeatedFailureThreshold,
    asPositiveInt(source.failureWindowSteps, DEFAULT_CONFIG.failureWindowSteps),
  );

  return Object.freeze({
    enabled: source.enabled !== false,
    mode,
    profile,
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
    repeatedFailureThreshold,
    failureWindowSteps,
    sprintBudgetSteps: asPositiveInt(source.sprintBudgetSteps, DEFAULT_CONFIG.sprintBudgetSteps),
    sprintTeamBudgetSteps: asPositiveInt(
      source.sprintTeamBudgetSteps,
      DEFAULT_CONFIG.sprintTeamBudgetSteps,
    ),
    spikeBudgetSteps: asPositiveInt(source.spikeBudgetSteps, DEFAULT_CONFIG.spikeBudgetSteps),
    flowGateMode,
    flowAutoPrune: source.flowAutoPrune === true,
    flowMaxAutoRounds: asPositiveInt(source.flowMaxAutoRounds, DEFAULT_CONFIG.flowMaxAutoRounds),
    flowSevereP0Threshold: asPositiveInt(
      source.flowSevereP0Threshold,
      DEFAULT_CONFIG.flowSevereP0Threshold,
    ),
    flowSevereP1Threshold: asPositiveInt(
      source.flowSevereP1Threshold,
      DEFAULT_CONFIG.flowSevereP1Threshold,
    ),
    throughputWindowSteps: asNonNegativeInt(
      source.throughputWindowSteps,
      DEFAULT_CONFIG.throughputWindowSteps,
    ),
    peakOutputTokens: asNonNegativeInt(source.peakOutputTokens, DEFAULT_CONFIG.peakOutputTokens),
    peakInputDeltaTokens: asNonNegativeInt(
      source.peakInputDeltaTokens,
      DEFAULT_CONFIG.peakInputDeltaTokens,
    ),
    peakBatchTools: asPositiveInt(source.peakBatchTools, DEFAULT_CONFIG.peakBatchTools),
    pruneReminderTokens: asNonNegativeInt(
      source.pruneReminderTokens,
      DEFAULT_CONFIG.pruneReminderTokens,
    ),
    pruneReminderMinTurns: asPositiveInt(
      source.pruneReminderMinTurns,
      DEFAULT_CONFIG.pruneReminderMinTurns,
    ),
    windowSize: Math.max(
      escalationThreshold + 2,
      failureWindowSteps + 2,
      asPositiveInt(source.windowSize, DEFAULT_CONFIG.windowSize),
    ),
    language,
    commandPrefix:
      typeof source.commandPrefix === "string" && source.commandPrefix.startsWith("/")
        ? source.commandPrefix
        : DEFAULT_CONFIG.commandPrefix,
    telemetryLogPath,
    telemetryMaxBytes: asNonNegativeInt(
      source.telemetryMaxBytes,
      DEFAULT_CONFIG.telemetryMaxBytes,
    ),
    projectDir:
      typeof source.projectDir === "string" && source.projectDir.trim().length > 0
        ? source.projectDir.trim()
        : null,
  });
}
