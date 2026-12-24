import { computeCheckpointDigest, isSameEpoch } from "./EpochAnchor.js";
import { WRITE_TOOLS } from "./EfficiencyPolicy.js";

const CHECKPOINT_RE = /^\s*<conversation-checkpoint>[\s\S]*<\/conversation-checkpoint>\s*$/i;
const EA_CONTROL_PREFIXES = [
  "请直接向用户确认：[ea]",
  "请直接向用户确认：[effective-agents]",
  "请原样向用户展示以下",
  "/ea",
  "/effective-agents",
];

/**
 * Flow phase transition receipts emitted via `flowReceipt()` / `notifyFlow()`.
 * Recognized purely by text signature so classification is identical in both
 * storage (`session.context`) and outgoing (`event.messages`, where OpenCode strips metadata).
 */
const FLOW_PHASE_BOUNDARY_RE =
  /^\[ea\]\s+(?:第\s*\d+\s*轮\s*·\s*\S+\s*→|.*·\s*进入第\s*\d+\s*轮|.*·\s*第\s*\d+\s*轮同轮修复|工作流完成(?:\s|$|·))/;

const FLOW_STOP_RECEIPT_RE = /^\[ea\]\s+工作流已停止(?:\s|$|·)/;
const SYSTEM_UPDATE_RE = /^\s*<system-update>[\s\S]*<\/system-update>\s*$/;
const BACKGROUND_RESULT_RE = /^\s*<background-result\b[^>]*>[\s\S]*<\/background-result>\s*$/;

const TOOL_CALL_PART_TYPES = new Set(["tool-call", "tool_use", "tool-use", "tool"]);
const TOOL_RESULT_PART_TYPES = new Set(["tool-result", "tool_result"]);
const REASONING_PART_TYPES = new Set(["reasoning", "thinking"]);
const NON_CONTEXT_SESSION_TYPES = new Set(["idle", "agent-switched", "model-switched"]);
const FILE_PATH_KEYS = ["path", "filePath", "file", "target"];
const MAX_FOOTPRINT_FILES = 5;

/**
 * Canonical message kinds shared identically across `session.context` (storage view)
 * and `event.messages` (outgoing hook view).
 */
export const MESSAGE_KINDS = Object.freeze({
  CHECKPOINT: "checkpoint",
  NON_CONTEXT: "non_context",
  SYSTEM_NOTICE: "system_notice",
  TOOL_CONTINUATION: "tool_continuation",
  EA_CONTROL_INLINE: "ea_control_inline",
  EA_CONTROL_LEGACY: "ea_control_legacy",
  PHASE_BOUNDARY: "phase_boundary",
  WORK_TRIGGER: "work_trigger",
});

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
  if (!text.includes("<ea-") && !text.includes('source="effective-agents"')) return text;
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
  if (msg.type === "shell") {
    const cmd = typeof msg.command === "string" ? msg.command : "";
    const out = typeof msg.output?.output === "string" ? msg.output.output : "";
    return [cmd, out].filter(Boolean).join("\n");
  }
  if (msg.type === "location-switched" && typeof msg.location?.directory === "string") {
    return `The working directory has been changed to ${msg.location.directory}.`;
  }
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
 * Check whether a user prompt text is a legacy `/ea` prompt-hook command or ack wrapper
 * (which expects an assistant confirmation reply).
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
 * Check whether a message is a Flow phase transition marker that begins a new Work Segment.
 * @param {any} msg
 * @returns {boolean}
 */
export function isPhaseBoundaryMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  const text = extractMessageText(msg).trim();
  if (!text) return false;
  return FLOW_PHASE_BOUNDARY_RE.test(text);
}

/**
 * Check whether a message is an inline zero-model EA synthetic receipt or persisted guard reminder.
 * These never expect an assistant turn of their own and must never hijack an active work segment.
 * @param {any} msg
 * @returns {boolean}
 */
function isInlineEaSynthetic(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (isPhaseBoundaryMessage(msg)) return false;
  const text = extractMessageText(msg).trim();
  if (msg.metadata?.source === "effective-agents") {
    // Legacy prompt-hook wrappers are handled separately so their assistant ack is dropped as a pair
    return !isControlPromptText(text);
  }
  if (!text) return false;
  if (text.startsWith("[ea] ") || text === "[ea]") return true;
  if (text.startsWith('<system-reminder source="effective-agents"')) return true;
  if (text.startsWith("<ea-prune-hint>")) return true;
  return false;
}

/**
 * Check whether a message is any EA synthetic/control receipt (inline or legacy).
 * @param {any} msg
 * @returns {boolean}
 */
export function isControlMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (isPhaseBoundaryMessage(msg)) return false;
  return isInlineEaSynthetic(msg) || isControlPromptText(extractMessageText(msg));
}

/**
 * Check whether a hook or session message is a compaction checkpoint carrier.
 * @param {any} msg
 * @returns {boolean}
 */
export function isCheckpointMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "compaction") return true;
  return (msg.role === "user" || msg.role === "system") && CHECKPOINT_RE.test(extractMessageText(msg));
}

// Instruction updates can arrive mid-conversation, including under the user role.
// Preserve them without starting a segment or changing the compaction boundary.
function isInstructionUpdate(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (msg.role === "system" || msg.type === "system") return true;
  if (msg.metadata?.notice === "instructions") return true;
  return SYSTEM_UPDATE_RE.test(extractMessageText(msg));
}

// OpenCode delivers async tool and worker results under the user role in hook messages,
// and as synthetic messages in session.context. Both stay inside the originating segment.
function isBackgroundResult(msg) {
  return BACKGROUND_RESULT_RE.test(extractMessageText(msg));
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
 * Whether an inline EA control message must be preserved even inside a pruned region
 * (e.g. explicit flow stop/mode markers).
 * @param {any} msg
 * @returns {boolean}
 */
function mustPreserveControlMessage(msg) {
  const action = msg?.metadata?.action;
  if (action === "flow-stop" || action === "flow-mode" || action === "flow-next") return true;
  return FLOW_STOP_RECEIPT_RE.test(extractMessageText(msg).trim());
}

/**
 * Canonical single-source-of-truth message classifier shared by both
 * `session.context` (view = "session") and `event.messages` (view = "hook").
 * @param {any} msg
 * @param {"hook" | "session"} view
 * @returns {string}
 */
export function classifyMessage(msg, view = "hook") {
  if (!msg || typeof msg !== "object") return MESSAGE_KINDS.NON_CONTEXT;
  if (isCheckpointMessage(msg)) return MESSAGE_KINDS.CHECKPOINT;

  if (view === "session") {
    if (NON_CONTEXT_SESSION_TYPES.has(msg.type)) return MESSAGE_KINDS.NON_CONTEXT;
    if (msg.type === "shell" && msg.metadata?.background === true) return MESSAGE_KINDS.NON_CONTEXT;
    if (msg.type === "assistant") return MESSAGE_KINDS.TOOL_CONTINUATION;
    if (isInstructionUpdate(msg)) return MESSAGE_KINDS.SYSTEM_NOTICE;
    if (isBackgroundResult(msg)) return MESSAGE_KINDS.TOOL_CONTINUATION;
    if (isPhaseBoundaryMessage(msg)) return MESSAGE_KINDS.PHASE_BOUNDARY;
    if (isInlineEaSynthetic(msg)) return MESSAGE_KINDS.EA_CONTROL_INLINE;
    if (isControlPromptText(extractMessageText(msg))) return MESSAGE_KINDS.EA_CONTROL_LEGACY;
    if (
      msg.type === "user" ||
      msg.type === "synthetic" ||
      msg.type === "skill" ||
      msg.type === "shell" ||
      msg.type === "location-switched"
    ) {
      // Match OpenCode `gm()`: empty user messages with no text/files/skills produce no outgoing message
      if (
        msg.type === "user" &&
        !msg.text &&
        !(Array.isArray(msg.files) && msg.files.length > 0) &&
        !(Array.isArray(msg.skills) && msg.skills.length > 0) &&
        !(Array.isArray(msg.content) && msg.content.length > 0)
      ) {
        return MESSAGE_KINDS.NON_CONTEXT;
      }
      return MESSAGE_KINDS.WORK_TRIGGER;
    }
    return MESSAGE_KINDS.NON_CONTEXT;
  }

  // view === "hook" (outgoing event.messages)
  if (msg.role === "assistant" || msg.role === "tool") return MESSAGE_KINDS.TOOL_CONTINUATION;
  if (isInstructionUpdate(msg)) return MESSAGE_KINDS.SYSTEM_NOTICE;
  if (isToolResultUserMessage(msg)) return MESSAGE_KINDS.TOOL_CONTINUATION;
  if (isBackgroundResult(msg)) return MESSAGE_KINDS.TOOL_CONTINUATION;
  if (isPhaseBoundaryMessage(msg)) return MESSAGE_KINDS.PHASE_BOUNDARY;
  if (isInlineEaSynthetic(msg)) return MESSAGE_KINDS.EA_CONTROL_INLINE;
  if (isControlPromptText(extractMessageText(msg))) return MESSAGE_KINDS.EA_CONTROL_LEGACY;
  if (msg.role === "user") return MESSAGE_KINDS.WORK_TRIGGER;
  return MESSAGE_KINDS.TOOL_CONTINUATION;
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
 * Format the compact 1-line deterministic footprint for a pruned segment.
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
 * Unified Work Segment summarizer for both `hook` and `session` views.
 * Extracts tool call count, modified files, removed attachment count, and final assistant text.
 * @param {any[]} segmentMessages
 * @param {"hook" | "session"} view
 */
function summarizeSegmentMessages(segmentMessages, view = "hook") {
  let toolCallCount = 0;
  let removedFiles = 0;
  /** @type {string[]} */
  const modifiedFiles = [];
  const seenFiles = new Set();
  let hasAssistant = false;
  let finalCleanText = "";
  let fallbackText = "";

  for (const msg of segmentMessages) {
    const isAssistant = view === "session" ? msg?.type === "assistant" : msg?.role === "assistant";
    if (!isAssistant) continue;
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
          if (Array.isArray(part.state?.content)) {
            removedFiles += part.state.content.filter((p) => p?.type === "file" || p?.type === "image").length;
          }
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
    removedFiles,
    modifiedFiles,
    finalText: finalCleanText || fallbackText,
    hasAssistant,
  };
}

/**
 * Single-source-of-truth segmentation engine shared by both `hook` and `session` views.
 * Segments active history (after latest compaction checkpoint) into deterministic Work Segments:
 * - Work resumed directly after compaction without a new prompt (`kind: "continuation"`)
 * - Real user prompts (`kind: "user"`)
 * - Non-EA synthetic drivers like `goal` (`kind: "driver"`)
 * - Flow phase transition boundaries (`kind: "phase"`)
 * - Legacy prompt-hook `/ea` command turns (`isControl: true`, `realIndex: -1`)
 *
 * Inline EA synthetics (receipts, persisted guard reminders) and system notices attach to the
 * active segment without starting a new segment or hijacking subsequent assistant messages.
 *
 * @param {any[]} messages
 * @param {"hook" | "session"} [view]
 */
export function segmentMessages(messages, view = "hook") {
  if (!Array.isArray(messages) || messages.length === 0) {
    return {
      prefix: [],
      turns: [],
      checkpointCount: 0,
      compactionAnchorID: null,
      realTurnCount: 0,
    };
  }

  let startIdx = 0;
  let checkpointCount = 0;
  let compactionAnchorID = null;
  for (let i = 0; i < messages.length; i += 1) {
    if (isCheckpointMessage(messages[i])) {
      startIdx = i + 1;
      checkpointCount += 1;
      compactionAnchorID = messages[i]?.id || null;
    }
  }

  const prefix = messages.slice(0, startIdx);
  /** @type {Array<{ isControl: boolean, kind: "user" | "driver" | "phase" | "control" | "continuation", realIndex: number, anchorID: string | null, userMessage: any, messages: any[] }>} */
  const turns = [];
  let currentTurn = null;
  let realTurnCount = 0;

  for (let i = startIdx; i < messages.length; i += 1) {
    const msg = messages[i];
    const kind = classifyMessage(msg, view);
    if (kind === MESSAGE_KINDS.NON_CONTEXT) continue;

    // Compaction may replace the original prompt while the agent is still running.
    // The first assistant/tool message is work, not a prompt to replay verbatim.
    if (checkpointCount && !currentTurn && kind === MESSAGE_KINDS.TOOL_CONTINUATION) {
      currentTurn = {
        isControl: false,
        kind: "continuation",
        realIndex: ++realTurnCount,
        anchorID: compactionAnchorID,
        userMessage: null,
        messages: [msg],
      };
      turns.push(currentTurn);
      continue;
    }

    if (kind === MESSAGE_KINDS.WORK_TRIGGER || kind === MESSAGE_KINDS.PHASE_BOUNDARY) {
      realTurnCount += 1;
      const segKind =
        kind === MESSAGE_KINDS.PHASE_BOUNDARY
          ? "phase"
          : view === "session" && msg.type !== "user"
            ? "driver"
            : "user";
      currentTurn = {
        isControl: false,
        kind: segKind,
        realIndex: realTurnCount,
        anchorID: typeof msg.id === "string" ? msg.id : null,
        userMessage: msg,
        messages: [msg],
      };
      turns.push(currentTurn);
      continue;
    }

    if (kind === MESSAGE_KINDS.EA_CONTROL_LEGACY) {
      currentTurn = {
        isControl: true,
        kind: "control",
        realIndex: -1,
        anchorID: typeof msg.id === "string" ? msg.id : null,
        userMessage: msg,
        messages: [msg],
      };
      turns.push(currentTurn);
      continue;
    }

    // SYSTEM_NOTICE, EA_CONTROL_INLINE, TOOL_CONTINUATION: attach to current segment (or prefix)
    if (currentTurn) {
      currentTurn.messages.push(msg);
    } else {
      prefix.push(msg);
    }
  }

  const checkpoint = startIdx ? messages[startIdx - 1] : null;
  const summary = checkpoint?.summary ?? (checkpoint && extractMessageText(checkpoint).trim()
    .replace(/^<conversation-checkpoint>|<\/conversation-checkpoint>$/gi, ""));
  const checkpointDigest = computeCheckpointDigest(summary);
  return { prefix, turns, checkpointCount, compactionAnchorID, checkpointDigest, realTurnCount };
}

/**
 * Segment outgoing hook `event.messages` using the canonical Work Segment model.
 * @param {any[]} messages
 */
export function segmentHookMessages(messages) {
  return segmentMessages(messages, "hook");
}

// A tool result needs a model response before its segment can become history.
export function safePruneLimit(seg, keepRecent, view = "hook") {
  const last = seg.turns.findLast(turn => !turn.isControl);
  const tail = last?.messages.findLast(msg => {
    if (classifyMessage(msg, view) !== MESSAGE_KINDS.TOOL_CONTINUATION) return false;
    // Usage-only assistant records carry no new work.
    return !(msg.type === "assistant" && !msg.finish && Array.isArray(msg.content) && !msg.content.length);
  });
  const assistant = view === "session" ? tail?.type === "assistant" : tail?.role === "assistant";
  const complete = assistant && tail.finish !== "tool-calls" && extractMessageText(tail).trim() &&
    !(Array.isArray(tail.content) && tail.content.some(part => TOOL_CALL_PART_TYPES.has(part?.type)));
  return Math.max(0, seg.realTurnCount - Math.max(keepRecent, complete ? 0 : 1));
}

/**
 * Deterministically prune outgoing `event.messages` up to a fixed segment watermark.
 * Never mutates persisted session history; only rewrites the outgoing model payload.
 *
 * @param {any[]} messages
 * @param {{ pruneUpToTurn: number, checkpointCount?: number }} watermark
 * @param {{ language?: string }} [options]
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
  const output = [];
  let prunedTurns = 0;
  let removedToolCalls = 0;
  let removedControlTurns = 0;
  const allModified = new Set();
  let highestSeenRealTurn = 0;

  // Preserve checkpoints and system notices in prefix; drop stale inline EA chatter before first segment
  for (const msg of prefix) {
    const k = classifyMessage(msg, "hook");
    if (k === MESSAGE_KINDS.EA_CONTROL_INLINE && !mustPreserveControlMessage(msg)) {
      removedControlTurns += 1;
      continue;
    }
    output.push(msg);
  }

  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    const isLatestTurn = i === turns.length - 1;
    if (turn.isControl) {
      // Drop historical legacy EA control chatter within the pruned region, but never drop the active final turn
      if (!isLatestTurn && !mustPreserveControlMessage(turn.userMessage) && highestSeenRealTurn <= watermark.pruneUpToTurn) {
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

    // Prune this historical work segment: keep trigger prompt (with verbose EA tags compressed)
    // + preserved system notices / flow-stop markers + 1-line footprint + final assistant text
    prunedTurns += 1;
    if (turn.userMessage) output.push(stripEaTagsFromUserMessage(turn.userMessage));

    const summary = summarizeSegmentMessages(turn.messages, "hook");
    const preservedInline = [];
    for (let mIdx = turn.userMessage ? 1 : 0; mIdx < turn.messages.length; mIdx += 1) {
      const m = turn.messages[mIdx];
      const k = classifyMessage(m, "hook");
      if (k === MESSAGE_KINDS.SYSTEM_NOTICE) {
        preservedInline.push(m);
      } else if (k === MESSAGE_KINDS.EA_CONTROL_INLINE) {
        if (mustPreserveControlMessage(m) || (isLatestTurn && mIdx === turn.messages.length - 1)) {
          preservedInline.push(m);
        } else {
          removedControlTurns += 1;
        }
      }
    }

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
    if (preservedInline.length > 0) {
      output.push(...preservedInline);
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
 * using the exact same canonical Work Segment model as `pruneHookMessages`.
 * Locks a fixed watermark and computes quantified savings before emitting the command receipt.
 *
 * @param {any[]} sessionMessages
 * @param {{ keepRecent?: number, language?: string, watermark?: number, previous?: object }} [options]
 */
export function analyzeSessionContext(sessionMessages, { keepRecent = 1, language = "en", watermark, previous } = {}) {
  const list = Array.isArray(sessionMessages) ? sessionMessages : [];
  const seg = segmentMessages(list, "session");
  const { turns, compactionAnchorID, realTurnCount } = seg;

  let startIdx = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (isCheckpointMessage(list[i])) startIdx = i + 1;
  }
  const activeSlice = list.slice(startIdx);
  const last = activeSlice.findLast((msg) => msg?.type === "assistant" && msg.tokens?.input != null);
  const usage = last?.tokens;
  const measuredInput = usage ? usage.input + (usage.cache?.read || 0) + (usage.cache?.write || 0) : null;
  const sameHistory = previous
    ? isSameEpoch(previous, {
        anchorID: compactionAnchorID,
        checkpointDigest: seg.checkpointDigest,
        checkpointCount: seg.checkpointCount,
      })
    : false;
  const configured = sameHistory ? previous.pruneUpToTurn : 0;
  // Several synthetic commands can share one measured request. Only deduct
  // the watermark already reflected in that request, not the last preview.
  const base = previous?.preview;
  const prior = sameHistory && base && base.measuredID === last?.id ? (base.prior ?? 0) : configured;

  const safeKeep = Math.max(0, Math.floor(Number(keepRecent) || 0));
  const limit = safePruneLimit(seg, safeKeep, "session");
  const pruneUpToTurn = Math.min(watermark ?? limit, limit);

  let beforeTokens = 0;
  let afterTokens = 0;
  let removedFiles = 0;
  let prunedTurns = 0;
  let removedToolCalls = 0;
  let keptToolCalls = 0;
  const modifiedFiles = new Set();
  let highestSeenRealTurn = 0;

  for (const turn of turns) {
    const turnBefore = turn.messages.reduce((n, msg) => {
      const k = classifyMessage(msg, "session");
      // Inline EA receipts (e.g. prune-set/dashboard) do not belong to user work tokens when pruned
      if (k === MESSAGE_KINDS.EA_CONTROL_INLINE && !mustPreserveControlMessage(msg)) return n;
      return n + visibleTokens(msg);
    }, 0);

    if (turn.isControl) {
      if (!prior || highestSeenRealTurn > prior) beforeTokens += turnBefore;
      if (highestSeenRealTurn <= pruneUpToTurn && pruneUpToTurn > 0 && !mustPreserveControlMessage(turn.userMessage)) {
        continue;
      }
      afterTokens += turnBefore;
      continue;
    }

    highestSeenRealTurn = turn.realIndex;
    if (turn.realIndex > prior) beforeTokens += turnBefore;
    if (turn.realIndex > pruneUpToTurn) {
      afterTokens += turnBefore;
      const keptSummary = summarizeSegmentMessages(turn.messages, "session");
      keptToolCalls += keptSummary.toolCallCount;
      continue;
    }
    if (turn.realIndex > Math.max(prior, pruneUpToTurn)) {
      continue;
    }

    const summary = summarizeSegmentMessages(turn.messages, "session");
    for (const file of summary.modifiedFiles) modifiedFiles.add(file);

    const footprint = formatFootprint(summary.toolCallCount, summary.modifiedFiles, language);
    const keptText = [footprint, summary.finalText].filter(Boolean).join("\n\n");
    const keptUserTokens = turn.userMessage ? estimateTokens(stripEaTagsFromText(extractMessageText(turn.userMessage))) : 0;
    const kept = keptUserTokens + estimateTokens(keptText);

    if (turn.realIndex <= prior) beforeTokens += kept;
    if (turn.realIndex <= pruneUpToTurn) afterTokens += kept;
    if (turn.realIndex > prior && turn.realIndex <= pruneUpToTurn) {
      prunedTurns += 1;
      removedToolCalls += summary.toolCallCount;
      removedFiles += summary.removedFiles;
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
    checkpointDigest: seg.checkpointDigest,
    prunedTurns,
    removedToolCalls,
    keptToolCalls,
    modifiedFiles: [...modifiedFiles],
    beforeTokens,
    afterTokens,
    savedPct,
  };
}
