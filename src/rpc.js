import { PLUGIN_ID } from "./contracts.js";

export const EA_RPC_ID = PLUGIN_ID;

const IO_SLOT_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string" },
    tokens: { type: "integer" },
    cachePct: { type: "integer" },
    pending: { type: "boolean" },
    stepIndex: { type: "integer" },
  },
  required: ["kind", "tokens"],
  additionalProperties: false,
};

const HUD_SNAPSHOT_SCHEMA = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    enabled: { type: "boolean" },
    hudVisible: { type: "boolean" },
    mode: { type: "string" },
    profile: { type: "string" },
    flowPhase: { type: "string" },
    flowRound: { type: "integer" },
    stepIndex: { type: "integer" },
    turnIndex: { type: "integer" },
    prevToolCount: { type: ["integer", "null"] },
    toolCount: { type: "integer" },
    failedToolCount: { type: "integer" },
    totalInputTokens: { type: "integer" },
    cacheReadTokens: { type: "integer" },
    cacheHitRatePct: { type: "integer" },
    outputTokens: { type: "integer" },
    reasoningTokens: { type: "integer" },
    inputDeltaTokens: { type: "integer" },
    ioQueue: { type: "array", items: IO_SLOT_SCHEMA },
    batched: { type: "boolean" },
    lowEfficiency: { type: "boolean" },
    guardLevel: { type: "integer" },
    guardPattern: { type: "string" },
    guardReasons: { type: "array", items: { type: "string" } },
    rev: { type: "integer" },
    updatedAt: { type: "integer" },
  },
  required: [
    "sessionID",
    "enabled",
    "hudVisible",
    "mode",
    "profile",
    "stepIndex",
    "turnIndex",
    "toolCount",
    "totalInputTokens",
    "cacheReadTokens",
    "cacheHitRatePct",
    "outputTokens",
    "ioQueue",
    "guardLevel",
    "guardPattern",
    "updatedAt",
  ],
  additionalProperties: false,
};

const TRACE_STEP_SCHEMA = {
  type: "object",
  properties: {
    index: { type: "integer" },
    turnIndex: { type: "integer" },
    ts: { type: "integer" },
    toolCount: { type: "integer" },
    failedToolCount: { type: "integer" },
    batched: { type: "boolean" },
    lowEfficiency: { type: "boolean" },
    totalInputTokens: { type: "integer" },
    inputDeltaTokens: { type: ["integer", "null"] },
    nextDeltaIn: { type: ["integer", "null"] },
    cacheHitRatePct: { type: "integer" },
    outputTokens: { type: "integer" },
    reasoningTokens: { type: "integer" },
    guardLevel: { type: "integer" },
    guardPattern: { type: "string" },
    toolNames: { type: "array", items: { type: "string" } },
    finish: { type: "string" },
  },
  required: [
    "index",
    "turnIndex",
    "toolCount",
    "totalInputTokens",
    "outputTokens",
    "cacheHitRatePct",
  ],
  additionalProperties: false,
};

const TRACE_TURN_SCHEMA = {
  type: "object",
  properties: {
    turnIndex: { type: "integer" },
    stepStart: { type: "integer" },
    stepEnd: { type: "integer" },
    stepCount: { type: "integer" },
    startInputTokens: { type: "integer" },
    peakInputTokens: { type: "integer" },
    cacheHitRatePct: { type: "integer" },
    outputTokens: { type: "integer" },
    toolCalls: { type: "integer" },
    nextTurnDeltaIn: { type: ["integer", "null"] },
  },
  required: [
    "turnIndex",
    "stepStart",
    "stepEnd",
    "stepCount",
    "startInputTokens",
    "peakInputTokens",
    "cacheHitRatePct",
    "outputTokens",
    "toolCalls",
  ],
  additionalProperties: false,
};

const SESSION_TRACE_SCHEMA = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    profile: { type: "string" },
    mode: { type: "string" },
    totalSteps: { type: "integer" },
    totalTurns: { type: "integer" },
    totalTools: { type: "integer" },
    avgToolsPerStep: { type: "number" },
    avgOutputPerStep: { type: "integer" },
    avgDeltaInPerStep: { type: "integer" },
    cacheHitRatePct: { type: "integer" },
    interventions: { type: "integer" },
    steps: { type: "array", items: TRACE_STEP_SCHEMA },
    turns: { type: "array", items: TRACE_TURN_SCHEMA },
  },
  required: [
    "sessionID",
    "profile",
    "mode",
    "totalSteps",
    "totalTurns",
    "totalTools",
    "avgToolsPerStep",
    "avgOutputPerStep",
    "avgDeltaInPerStep",
    "cacheHitRatePct",
    "interventions",
    "steps",
    "turns",
  ],
  additionalProperties: false,
};

const GUARD_ALERT_SCHEMA = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    kind: { type: "string" },
    level: { type: "integer" },
    pattern: { type: "string" },
    title: { type: "string" },
    message: { type: "string" },
    variant: { type: "string" },
    duration: { type: "integer" },
    stepIndex: { type: "integer" },
    totalInputTokens: { type: "integer" },
    ts: { type: "integer" },
  },
  required: ["sessionID", "kind", "level", "pattern", "title", "message", "variant", "ts"],
  additionalProperties: false,
};

export const EA_RPC_DEFINITION = {
  id: EA_RPC_ID,
  methods: {
    getSessionHud: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: HUD_SNAPSHOT_SCHEMA,
    },
    getSessionTrace: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: SESSION_TRACE_SCHEMA,
    },
    setHudVisibility: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          visible: { type: "boolean" },
        },
        required: ["sessionID", "visible"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          visible: { type: "boolean" },
        },
        required: ["sessionID", "visible"],
        additionalProperties: false,
      },
    },
  },
  events: {
    hud_updated: {
      schema: HUD_SNAPSHOT_SCHEMA,
    },
    guard_alert: {
      schema: GUARD_ALERT_SCHEMA,
    },
  },
};

/**
 * Build a typed OpenCode RPC contract using the host's `Rpc.define`,
 * falling back to the plain definition object in standalone Node tests.
 * @param {{ define?: (def: any) => any } | null | undefined} Rpc
 */
export function createEaRpc(Rpc) {
  if (Rpc && typeof Rpc.define === "function") {
    return Rpc.define(EA_RPC_DEFINITION);
  }
  return EA_RPC_DEFINITION;
}

let cachedRpcPromise = null;

/**
 * Dynamically load `@opencode/plugin/rpc` inside OpenCode's server runtime
 * without breaking zero-dependency Node unit tests.
 */
export async function loadEaRpc() {
  if (!cachedRpcPromise) {
    cachedRpcPromise = import("@opencode/plugin/rpc")
      .then((mod) => createEaRpc(mod?.Rpc))
      .catch(() => EA_RPC_DEFINITION);
  }
  return cachedRpcPromise;
}
