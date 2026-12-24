/**
 * Immutable value object capturing efficiency & telemetry metrics for a single completed model step.
 */
export class StepMetrics {
  /**
   * @param {Object} params
   * @param {string} params.messageID
   * @param {string} params.agent
   * @param {string} params.finish
   * @param {number} params.outputTokens
   * @param {number} params.reasoningTokens
   * @param {number} params.rawInputTokens
   * @param {number} params.cacheReadTokens
   * @param {number} params.cacheWriteTokens
   * @param {number} params.totalInputTokens
   * @param {number | null} params.inputDeltaTokens
   * @param {number} params.toolCount
   * @param {number} params.failedToolCount
   * @param {number} params.scriptBatchCount
   * @param {readonly string[]} params.toolNames
   * @param {readonly string[]} params.targets
   * @param {readonly string[]} params.filesRead
   * @param {readonly string[]} params.filesWritten
   * @param {number} params.filesReadCount
   * @param {number} params.filesWrittenCount
   * @param {number} params.linesAdded
   * @param {number} params.linesDeleted
   * @param {number} params.timestamp
   * @param {string | null} [params.model]
   * @param {number | null} [params.durationMs]
   */
  constructor(params) {
    this.messageID = params.messageID;
    this.agent = params.agent;
    this.finish = params.finish;
    this.model = typeof params.model === "string" && params.model.length > 0 ? params.model : null;
    this.durationMs = Number.isFinite(Number(params.durationMs)) && Number(params.durationMs) >= 0
      ? Math.round(Number(params.durationMs))
      : null;
    this.outputTokens = params.outputTokens;
    this.reasoningTokens = params.reasoningTokens;
    this.rawInputTokens = params.rawInputTokens;
    this.cacheReadTokens = params.cacheReadTokens;
    this.cacheWriteTokens = params.cacheWriteTokens;
    this.totalInputTokens = params.totalInputTokens;
    this.inputDeltaTokens = params.inputDeltaTokens;
    this.toolCount = params.toolCount;
    this.failedToolCount = params.failedToolCount;
    this.scriptBatchCount = params.scriptBatchCount;
    this.toolNames = Object.freeze([...params.toolNames]);
    this.targets = Object.freeze([...params.targets]);
    this.filesRead = Object.freeze([...(params.filesRead || [])]);
    this.filesWritten = Object.freeze([...(params.filesWritten || [])]);
    this.filesReadCount = params.filesReadCount || 0;
    this.filesWrittenCount = params.filesWrittenCount || 0;
    this.linesAdded = params.linesAdded || 0;
    this.linesDeleted = params.linesDeleted || 0;
    this.timestamp = params.timestamp;
    Object.freeze(this);
  }

  /**
   * Build StepMetrics from raw OpenCode V2 token usage and step tool telemetry.
   */
  static fromStepData({
    messageID,
    agent = "unknown",
    finish = "unknown",
    model = null,
    durationMs = null,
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
    const filesRead = toolActivity.filesRead instanceof Set
      ? [...toolActivity.filesRead]
      : Array.isArray(toolActivity.filesRead)
        ? toolActivity.filesRead
        : [];
    const filesWritten = toolActivity.filesWritten instanceof Set
      ? [...toolActivity.filesWritten]
      : Array.isArray(toolActivity.filesWritten)
        ? toolActivity.filesWritten
        : [];
    const filesReadCount = Number(toolActivity.filesReadCount) || filesRead.length;
    const filesWrittenCount = Number(toolActivity.filesWrittenCount) || filesWritten.length;
    const linesAdded = Number(toolActivity.linesAdded) || 0;
    const linesDeleted = Number(toolActivity.linesDeleted) || 0;

    return new StepMetrics({
      messageID,
      agent,
      finish,
      model,
      durationMs,
      outputTokens,
      reasoningTokens,
      rawInputTokens: rawInput,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      totalInputTokens,
      inputDeltaTokens,
      toolCount: toolNames.length,
      failedToolCount,
      scriptBatchCount,
      toolNames,
      targets,
      filesRead,
      filesWritten,
      filesReadCount,
      filesWrittenCount,
      linesAdded,
      linesDeleted,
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
