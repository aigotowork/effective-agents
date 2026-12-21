import { WRITE_TOOLS } from "./EfficiencyPolicy.js";

const CHECKPOINT_RE = /^\s*<conversation-checkpoint>[\s\S]*<\/conversation-checkpoint>\s*$/i;
const EA_CONTROL_PREFIXES = [
  "请直接向用户确认：[ea]",
  "请直接向用户确认：[effective-agents]",
  "请原样向用户展示以下",
  "/ea",
  "/effective-agents",
];

const TOOL_CALL_PART_TYPES = new Set(["tool-call", "tool_use", "tool-use", "tool"]);
const TOOL_RESULT_PART_TYPES = new Set(["tool-result", "tool_result"]);
const REASONING_PART_TYPES = new Set(["reasoning", "thinking"]);
const FILE_PATH_KEYS = ["path", "filePath", "file", "target"];
const MAX_FOOTPRINT_FILES = 5;

/**
 * Lightweight deterministic token estimator for mixed CJK/ASCII payloads.
 * CJK characters average ~1.5 chars/token; ASCII averages ~4 chars/token.
 * @param {unknown} value
 * @returns {number}
 */
export function estimateTokens(value) {
  if (value === null || value === undefined) return 0;
  const text = typeof value === "string" ? value : safeStringify(value);
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
      cjk += 1;
    }
  }
  const other = text.length - cjk;
  return Math.max(1, Math.ceil(cjk / 1.5 + other / 4));
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function safeStringify(value) {
  try {
    return JSON.stringify(value) || "";
  } catch {
    return String(value ?? "");
  }
}

const EA_FLOW_BLOCK_RE = /<ea-flow\s+round="(\d+)"\s+phase="([^"]+)"[^>]*>[\s\S]*?<\/ea-flow>/gi;
const EA_PROFILE_BLOCK_RE = /<ea-profile\s+name="([^"]+)"[^>]*>[\s\S]*?<\/ea-profile>/gi;
const EA_REMINDER_BLOCK_RE = /<system-reminder\s+source="effective-agents"[^>]*>[\s\S]*?<\/system-reminder>/gi;
const EA_PRUNE_HINT_BLOCK_RE = /<ea-prune-hint>[\s\S]*?<\/ea-prune-hint>/gi;

/**
 * Replace verbose EA-injected mode/flow blocks inside a pruned historical user message
 * with compact 1-line mode markers, preserving the user's original prompt text intact.
 * @param {string} text
 * @returns {string}
 */
export function stripEaTagsFromText(text) {
  if (typeof text !== "string" || !text) return text;
  if (!text.includes("<ea-") && !text.includes("source=\"effective-agents\"")) return text;
  const cleaned = text
    .replace(EA_FLOW_BLOCK_RE, (_, round, phase) => `[ea-flow: r${round} ${phase}]`)
    .replace(EA_PROFILE_BLOCK_RE, (_, name) => `[ea-profile: ${name}]`)
    .replace(EA_REMINDER_BLOCK_RE, "")
    .replace(EA_PRUNE_HINT_BLOCK_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned;
}

/**
 * Return a shallow copy of a pruned historical user message with verbose EA directive
 * tags compressed to compact markers (never mutates original message object).
 * @param {any} msg
 * @returns {any}
 */
export function stripEaTagsFromUserMessage(msg) {
  if (!msg || typeof msg !== "object") return msg;
  if (typeof msg.content === "string") {
    const next = stripEaTagsFromText(msg.content);
    return next === msg.content ? msg : { ...msg, content: next };
  }
  if (Array.isArray(msg.content)) {
    let changed = false;
    const nextParts = [];
    for (const part of msg.content) {
      if (part && typeof part === "object" && part.type === "text" && typeof part.text === "string") {
        const next = stripEaTagsFromText(part.text);
        if (next !== part.text) {
          changed = true;
          if (next) nextParts.push({ ...part, text: next });
        } else {
          nextParts.push(part);
        }
      } else {
        nextParts.push(part);
      }
    }
    if (!changed) return msg;
    return { ...msg, content: nextParts.length > 0 ? nextParts : [{ type: "text", text: "[ea]" }] };
  }
  return msg;
}

/**
 * Extract plain text from a Hook Message (`role`/`content`) or SessionMessageInfo.
 * @param {any} msg
 * @returns {string}
 */
export function extractMessageText(msg) {
  if (!msg || typeof msg !== "object") return "";
  if (typeof msg.text === "string") return msg.text;
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    const chunks = [];
    for (const part of msg.content) {
      if (!part || typeof part !== "object") continue;
      if (part.type === "text" && typeof part.text === "string") {
        chunks.push(part.text);
      }
    }
    return chunks.join("\n");
  }
  return "";
}

/**
 * Check whether a user prompt text is an internal `/ea` control command or ack wrapper.
 * @param {string} text
 * @returns {boolean}
 */
export function isControlPromptText(text) {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^\/ea-[a-z-]+(?:\s|$)/i.test(trimmed)) return true;
  return EA_CONTROL_PREFIXES.some((prefix) => {
    if (prefix === "/ea" || prefix === "/effective-agents") {
      return trimmed === prefix || trimmed.startsWith(`${prefix} `);
    }
    return trimmed.startsWith(prefix);
  });
}

/**
 * Check whether a message is an EA synthetic/control receipt.
 * @param {any} msg
 * @returns {boolean}
 */
export function isControlMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (msg.metadata?.source === "effective-agents") return true;
  if (msg.type === "synthetic" && typeof msg.text === "string" && msg.text.trim().startsWith("[ea]")) {
    return true;
  }
  return isControlPromptText(extractMessageText(msg));
}

/**
 * Check whether a hook message is a compaction checkpoint carrier that must always be kept.
 * @param {any} msg
 * @returns {boolean}
 */
export function isCheckpointMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "compaction") return true;
  return (msg.role === "user" || msg.role === "system") && CHECKPOINT_RE.test(extractMessageText(msg));
}

// Instruction updates can arrive mid-conversation, including under the user role.
// Preserve them without starting a turn or changing the compaction boundary.
function isInstructionUpdate(msg) {
  return msg.role === "system" || (msg.role === "user" && (
    msg.metadata?.notice === "instructions" ||
    /^\s*<system-update>[\s\S]*<\/system-update>\s*$/.test(extractMessageText(msg))
  ));
}

// OpenCode delivers async tool and worker results under the user role, but
// session.context records them as synthetic messages within the current turn.
function isBackgroundResult(msg) {
  return /^\s*<background-result\b[^>]*>[\s\S]*<\/background-result>\s*$/.test(extractMessageText(msg));
}

/**
 * Detect Anthropic-style tool_result messages encoded under `role: "user"`.
 * @param {any} msg
 * @returns {boolean}
 */
function isToolResultUserMessage(msg) {
  if (!msg || msg.role !== "user" || !Array.isArray(msg.content) || msg.content.length === 0) {
    return false;
  }
  return msg.content.every(
    (part) => part && typeof part === "object" && TOOL_RESULT_PART_TYPES.has(part.type),
  );
}

/**
 * Extract a modified file path if the tool call is a write/edit operation.
 * @param {string} toolName
 * @param {any} input
 * @returns {string | null}
 */
function extractModifiedFile(toolName, input) {
  if (!toolName || !WRITE_TOOLS.has(String(toolName).toLowerCase())) return null;
  if (!input || typeof input !== "object") return null;
  for (const key of FILE_PATH_KEYS) {
    const val = input[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

/**
 * Format the compact 1-line deterministic footprint for a pruned turn.
 * @param {number} toolCallCount
 * @param {string[]} modifiedFiles
 * @param {string} [language]
 * @returns {string}
 */
export function formatFootprint(toolCallCount, modifiedFiles, language = "en") {
  if (toolCallCount <= 0) return "";
  const shown = modifiedFiles.slice(0, MAX_FOOTPRINT_FILES);
  const extra = modifiedFiles.length - shown.length;
  if (language === "en") {
    const fileNote =
      shown.length > 0
        ? ` | modified: ${shown.join(", ")}${extra > 0 ? ` (+${extra} more)` : ""}`
        : "";
    return `[pruned: ${toolCallCount} tool ${toolCallCount === 1 ? "call" : "calls"}${fileNote}]`;
  }
  const fileNote =
    shown.length > 0
      ? ` | 修改: ${shown.join(", ")}${extra > 0 ? ` 等 ${modifiedFiles.length} 个文件` : ""}`
      : "";
  return `[已剪枝: ${toolCallCount} 次工具调用${fileNote}]`;
}

/**
 * Format a token count in human-readable form (e.g. `72.4k` or `850`).
 * @param {number} tokens
 * @returns {string}
 */
export function formatTokenCount(tokens) {
  if (!Number.isFinite(tokens) || tokens < 0) return "0";
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`;
  }
  return String(Math.round(tokens));
}

/**
 * Collect tool call count, modified files, and final assistant text from a turn's messages.
 * @param {any[]} turnMessages
 * @returns {{ toolCallCount: number, modifiedFiles: string[], finalText: string, hasAssistant: boolean }}
 */
function summarizeHookTurn(turnMessages) {
  let toolCallCount = 0;
  /** @type {string[]} */
  const modifiedFiles = [];
  const seenFiles = new Set();
  let hasAssistant = false;
  let finalCleanText = "";
  let fallbackText = "";

  for (const msg of turnMessages) {
    if (!msg || msg.role !== "assistant") continue;
    hasAssistant = true;
    let msgHasToolCall = false;
    const textParts = [];

    if (typeof msg.content === "string") {
      if (msg.content.trim()) textParts.push(msg.content.trim());
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (!part || typeof part !== "object") continue;
        if (TOOL_CALL_PART_TYPES.has(part.type)) {
          msgHasToolCall = true;
          toolCallCount += 1;
          const name = part.toolName || part.name || "tool";
          const input = part.input || part.args || part.arguments || part.state?.input;
          const mod = extractModifiedFile(name, input);
          if (mod && !seenFiles.has(mod)) {
            seenFiles.add(mod);
            modifiedFiles.push(mod);
          }
        } else if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
          textParts.push(part.text.trim());
        } else if (REASONING_PART_TYPES.has(part.type)) {
          // Reasoning is intentionally stripped during pruning
        }
      }
    }

    if (textParts.length > 0) {
      const joined = textParts.join("\n\n");
      fallbackText = joined;
      if (!msgHasToolCall) {
        finalCleanText = joined;
      }
    }
  }

  return {
    toolCallCount,
    modifiedFiles,
    finalText: finalCleanText || fallbackText,
    hasAssistant,
  };
}

/**
 * Segment outgoing hook `event.messages` into pre-turn prefix (checkpoints/system)
 * and user-anchored turns (separating real user turns from `/ea` control turns).
 * @param {any[]} messages
 */
export function segmentHookMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { prefix: [], turns: [], checkpointCount: 0, realTurnCount: 0 };
  }

  let startIdx = 0;
  let checkpointCount = 0;
  for (let i = 0; i < messages.length; i += 1) {
    if (isCheckpointMessage(messages[i])) {
      startIdx = i + 1;
      checkpointCount += 1;
    }
  }

  const prefix = messages.slice(0, startIdx);
  /** @type {Array<{ isControl: boolean, realIndex: number, userMessage: any, messages: any[] }>} */
  const turns = [];
  let currentTurn = null;
  let realTurnCount = 0;

  for (let i = startIdx; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object") continue;

    const isNewUserTurn = msg.role === "user" && !isToolResultUserMessage(msg) && !isInstructionUpdate(msg) && !isBackgroundResult(msg);
    if (isNewUserTurn) {
      const isControl = isControlMessage(msg);
      if (!isControl) {
        realTurnCount += 1;
      }
      currentTurn = {
        isControl,
        realIndex: isControl ? -1 : realTurnCount,
        userMessage: msg,
        messages: [msg],
      };
      turns.push(currentTurn);
    } else if (currentTurn) {
      currentTurn.messages.push(msg);
    } else {
      prefix.push(msg);
    }
  }

  return { prefix, turns, checkpointCount, realTurnCount };
}

/**
 * Deterministically prune outgoing `event.messages` up to a fixed turn watermark.
 * Never mutates persisted session history; only rewrites the outgoing model payload.
 *
 * @param {any[]} messages
 * @param {{ pruneUpToTurn: number, checkpointCount?: number }} watermark
 * @param {{ language?: string }} [options]
 * @returns {{
 *   messages: any[],
 *   stats: {
 *     totalRealTurns: number,
 *     prunedTurns: number,
 *     removedToolCalls: number,
 *     removedControlTurns: number,
 *     beforeTokens: number,
 *     afterTokens: number,
 *     savedPct: number,
 *     modifiedFiles: string[],
 *   }
 * }}
 */
export function pruneHookMessages(messages, watermark, { language = "en" } = {}) {
  const beforeTokens = estimateTokens(messages);
  if (!Array.isArray(messages) || !watermark || watermark.pruneUpToTurn <= 0) {
    return {
      messages: Array.isArray(messages) ? messages : [],
      stats: {
        totalRealTurns: segmentHookMessages(messages).realTurnCount,
        prunedTurns: 0,
        removedToolCalls: 0,
        removedControlTurns: 0,
        beforeTokens,
        afterTokens: beforeTokens,
        savedPct: 0,
        modifiedFiles: [],
      },
    };
  }

  const { prefix, turns, realTurnCount } = segmentHookMessages(messages);
  const output = [...prefix];
  let prunedTurns = 0;
  let removedToolCalls = 0;
  let removedControlTurns = 0;
  const allModified = new Set();
  let highestSeenRealTurn = 0;

  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    const isLatestTurn = i === turns.length - 1;
    if (turn.isControl) {
      // Drop historical EA control chatter within the pruned region, but never drop the active final turn
      const action = turn.userMessage.metadata?.action;
      const endsFlow = action === "flow-stop" || action === "flow-mode" || action === "flow-next";
      if (!isLatestTurn && !endsFlow && highestSeenRealTurn <= watermark.pruneUpToTurn) {
        removedControlTurns += 1;
        output.push(...turn.messages.filter(isInstructionUpdate));
        continue;
      }
      output.push(...turn.messages);
      continue;
    }

    highestSeenRealTurn = turn.realIndex;
    if (turn.realIndex > watermark.pruneUpToTurn) {
      // Keep intact (all tool calls, tool results, reasoning, and text)
      output.push(...turn.messages);
      continue;
    }

    // Prune this historical turn: keep user prompt (with verbose EA tags compressed) + 1-line footprint + final assistant text
    prunedTurns += 1;
    output.push(stripEaTagsFromUserMessage(turn.userMessage));

    const summary = summarizeHookTurn(turn.messages);
    output.push(...turn.messages.filter(isInstructionUpdate));
    removedToolCalls += summary.toolCallCount;
    for (const file of summary.modifiedFiles) allModified.add(file);

    if (summary.hasAssistant) {
      const footprint = formatFootprint(summary.toolCallCount, summary.modifiedFiles, language);
      let text = "";
      if (footprint && summary.finalText) {
        text = `${footprint}\n\n${summary.finalText}`;
      } else if (footprint) {
        text = footprint;
      } else if (summary.finalText) {
        text = summary.finalText;
      }
      if (text) {
        output.push({
          role: "assistant",
          content: [{ type: "text", text }],
        });
      }
    }
  }

  const afterTokens = estimateTokens(output);
  const savedPct =
    beforeTokens > 0 ? Math.max(0, Math.round(((beforeTokens - afterTokens) / beforeTokens) * 100)) : 0;

  return {
    messages: output,
    stats: {
      totalRealTurns: realTurnCount,
      prunedTurns,
      removedToolCalls,
      removedControlTurns,
      beforeTokens,
      afterTokens,
      savedPct,
      modifiedFiles: [...allModified],
    },
  };
}

// Session records contain snapshots, native payloads and UI metadata that are not model input.
function visibleTokens(msg) {
  let count = estimateTokens(extractMessageText(msg));
  for (const part of Array.isArray(msg.content) ? msg.content : []) {
    if (part.type !== "tool") continue;
    const state = part.state || {};
    count += estimateTokens(part.name) + estimateTokens(state.input);
    count += estimateTokens(extractMessageText(state) || state.error);
  }
  return count;
}

/**
 * Analyze OpenCode's `ctx.session.context({ sessionID })` (`SessionMessageInfo[]`)
 * to lock a fixed watermark and compute immediate quantified savings before submitting
 * the command confirmation.
 *
 * @param {any[]} sessionMessages
 * @param {{ keepRecent: number, language?: string, watermark?: number, previous?: object }} options
 */
export function analyzeSessionContext(sessionMessages, { keepRecent = 1, language = "en", watermark, previous } = {}) {
  const list = Array.isArray(sessionMessages) ? sessionMessages : [];
  let startIdx = 0;
  let compactionAnchorID = null;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i]?.type === "compaction") {
      startIdx = i + 1;
      compactionAnchorID = list[i].id || null;
    }
  }

  const activeSlice = list.slice(startIdx);
  const last = activeSlice.findLast((msg) => msg?.type === "assistant" && msg.tokens?.input != null);
  const usage = last?.tokens;
  const measuredInput = usage ? usage.input + (usage.cache?.read || 0) + (usage.cache?.write || 0) : null;
  const sameHistory = previous?.compactionAnchorID === compactionAnchorID;
  const configured = sameHistory ? previous.pruneUpToTurn : 0;
  // Several synthetic commands can share one measured request. Only deduct
  // the watermark already reflected in that request, not the last preview.
  const base = previous?.preview;
  const prior = sameHistory && base && base.measuredID === last?.id
    ? base.prior ?? 0 : configured;
  /** @type {Array<{ isControl: boolean, realIndex: number, userMsg: any, backgroundTokens: number, assistantMsgs: any[] }>} */
  const turns = [];
  let current = null;
  let realTurnCount = 0;

  for (const msg of activeSlice) {
    if (!msg || typeof msg !== "object") continue;
    if (msg.type === "synthetic") {
      if (current && isBackgroundResult(msg)) current.backgroundTokens += visibleTokens(msg);
      continue;
    }
    if (msg.type === "user") {
      const isControl = isControlMessage(msg);
      if (!isControl) {
        realTurnCount += 1;
      }
      current = {
        isControl,
        realIndex: isControl ? -1 : realTurnCount,
        userMsg: msg,
        backgroundTokens: 0,
        assistantMsgs: [],
      };
      turns.push(current);
    } else if (msg.type === "assistant" && current) {
      current.assistantMsgs.push(msg);
    }
  }

  const safeKeep = Math.max(0, Math.floor(Number(keepRecent) || 0));
  const pruneUpToTurn = watermark ?? Math.max(0, realTurnCount - safeKeep);

  let beforeTokens = 0;
  let afterTokens = 0;
  let removedFiles = 0;
  let prunedTurns = 0;
  let removedToolCalls = 0;
  const modifiedFiles = new Set();
  let highestSeenRealTurn = 0;

  for (const turn of turns) {
    const userTokens = visibleTokens(turn.userMsg);
    const turnBefore = turn.assistantMsgs.reduce((n, msg) => n + visibleTokens(msg), userTokens + turn.backgroundTokens);

    if (turn.isControl) {
      if (!prior || highestSeenRealTurn > prior) beforeTokens += turnBefore;
      if (highestSeenRealTurn <= pruneUpToTurn && pruneUpToTurn > 0) {
        continue;
      }
      afterTokens += turnBefore;
      continue;
    }

    highestSeenRealTurn = turn.realIndex;
    if (turn.realIndex > prior) beforeTokens += turnBefore;
    if (turn.realIndex > pruneUpToTurn) afterTokens += turnBefore;
    if (turn.realIndex > Math.max(prior, pruneUpToTurn)) {
      continue;
    }

    let turnToolCalls = 0;
    const turnFiles = [];
    const seenTurnFiles = new Set();
    let finalCleanText = "";
    let fallbackText = "";

    for (const amsg of turn.assistantMsgs) {
      const parts = Array.isArray(amsg.content) ? amsg.content : [];
      let hasTool = false;
      const texts = [];
      for (const part of parts) {
        if (!part || typeof part !== "object") continue;
        if (part.type === "tool") {
          hasTool = true;
          turnToolCalls += 1;
          if (turn.realIndex > prior && turn.realIndex <= pruneUpToTurn && Array.isArray(part.state?.content)) {
            removedFiles += part.state.content.filter(p => p?.type === "file" || p?.type === "image").length;
          }
          const mod = extractModifiedFile(part.name, part.state?.input);
          if (mod && !seenTurnFiles.has(mod)) {
            seenTurnFiles.add(mod);
            turnFiles.push(mod);
            modifiedFiles.add(mod);
          }
        } else if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
          texts.push(part.text.trim());
        }
      }
      if (texts.length > 0) {
        const joined = texts.join("\n\n");
        fallbackText = joined;
        if (!hasTool) finalCleanText = joined;
      }
    }

    const footprint = formatFootprint(turnToolCalls, turnFiles, language);
    const keptText = [footprint, finalCleanText || fallbackText].filter(Boolean).join("\n\n");
    const keptUserTokens = estimateTokens(stripEaTagsFromText(extractMessageText(turn.userMsg)));
    const kept = keptUserTokens + estimateTokens(keptText);
    if (turn.realIndex <= prior) beforeTokens += kept;
    if (turn.realIndex <= pruneUpToTurn) afterTokens += kept;
    if (turn.realIndex > prior && turn.realIndex <= pruneUpToTurn) {
      prunedTurns += 1;
      removedToolCalls += turnToolCalls;
    }
  }

  const savedPct =
    beforeTokens > 0 ? Math.max(0, Math.round(((beforeTokens - afterTokens) / beforeTokens) * 100)) : 0;

  return {
    totalRealTurns: realTurnCount,
    keepRecent: safeKeep,
    measuredInput,
    measuredID: last?.id,
    configured,
    removedFiles,
    prior,
    pruneUpToTurn,
    compactionAnchorID,
    prunedTurns,
    removedToolCalls,
    modifiedFiles: [...modifiedFiles],
    beforeTokens,
    afterTokens,
    savedPct,
  };
}
