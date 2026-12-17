/**
 * Immutable value object capturing efficiency metrics for a single completed model step.
 */
export class StepMetrics {
  /**
   * @param {Object} params
   * @param {string} params.messageID
   * @param {string} params.agent
   * @param {string} params.finish
   * @param {number} params.outputTokens
   * @param {number} params.reasoningTokens
   * @param {number} params.totalInputTokens
   * @param {number | null} params.inputDeltaTokens
   * @param {number} params.toolCount
   * @param {number} params.failedToolCount
   * @param {number} params.scriptBatchCount
   * @param {readonly string[]} params.toolNames
   * @param {readonly string[]} params.targets
   * @param {number} params.timestamp
   */
  constructor(params) {
    this.messageID = params.messageID;
    this.agent = params.agent;
    this.finish = params.finish;
    this.outputTokens = params.outputTokens;
    this.reasoningTokens = params.reasoningTokens;
    this.totalInputTokens = params.totalInputTokens;
    this.inputDeltaTokens = params.inputDeltaTokens;
    this.toolCount = params.toolCount;
    this.failedToolCount = params.failedToolCount;
    this.scriptBatchCount = params.scriptBatchCount;
    this.toolNames = Object.freeze([...params.toolNames]);
    this.targets = Object.freeze([...params.targets]);
    this.timestamp = params.timestamp;
    Object.freeze(this);
  }

  /**
   * Build StepMetrics from raw OpenCode V2 token usage and step tool telemetry.
   * @param {Object} input
   * @param {string} input.messageID
   * @param {string} [input.agent]
   * @param {string} [input.finish]
   * @param {{ input?: number, output?: number, reasoning?: number, cache?: { read?: number, write?: number } }} [input.tokens]
   * @param {number | null} [input.previousTotalInputTokens]
   * @param {boolean} [input.includeReasoningInOutput]
   * @param {{ toolNames?: string[], targets?: string[], failedCount?: number, scriptBatchCount?: number }} [input.toolActivity]
   * @param {number} [input.timestamp]
   * @returns {StepMetrics}
   */
  static fromStepData({
    messageID,
    agent = "unknown",
    finish = "unknown",
    tokens = {},
    previousTotalInputTokens = null,
    includeReasoningInOutput = false,
    toolActivity = {},
    timestamp = Date.now(),
  }) {
    const rawInput = Number(tokens.input) || 0;
    const cacheRead = Number(tokens.cache?.read) || 0;
    const cacheWrite = Number(tokens.cache?.write) || 0;
    const rawOutput = Number(tokens.output) || 0;
    const reasoningTokens = Number(tokens.reasoning) || 0;

    const totalInputTokens = rawInput + cacheRead + cacheWrite;
    const outputTokens = includeReasoningInOutput ? rawOutput + reasoningTokens : rawOutput;

    // Input delta measures new context introduced since the previous step.
    // If compaction shrunk the context window (negative delta), treat as unknown (null).
    let inputDeltaTokens = null;
    if (typeof previousTotalInputTokens === "number" && totalInputTokens >= previousTotalInputTokens) {
      inputDeltaTokens = totalInputTokens - previousTotalInputTokens;
    }

    const toolNames = Array.isArray(toolActivity.toolNames) ? toolActivity.toolNames : [];
    const targets = Array.isArray(toolActivity.targets) ? toolActivity.targets : [];
    const failedToolCount = Number(toolActivity.failedCount) || 0;
    const scriptBatchCount = Number(toolActivity.scriptBatchCount) || 0;

    return new StepMetrics({
      messageID,
      agent,
      finish,
      outputTokens,
      reasoningTokens,
      totalInputTokens,
      inputDeltaTokens,
      toolCount: toolNames.length,
      failedToolCount,
      scriptBatchCount,
      toolNames,
      targets,
      timestamp,
    });
  }

  /**
   * True when the step invoked at least one file-backed or multi-step batch script.
   */
  get hasScriptBatch() {
    return this.scriptBatchCount > 0;
  }

  /**
   * True when the step ended a turn with a direct text response and no tool calls.
   */
  get isFinalStopWithoutTools() {
    return this.finish === "stop" && this.toolCount === 0;
  }

  /**
   * True when the step failed at the provider/protocol level.
   */
  get isProtocolFailure() {
    return this.finish === "error" || this.finish === "content-filter";
  }
}
