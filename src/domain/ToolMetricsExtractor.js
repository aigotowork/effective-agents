import crypto from "node:crypto";
import {
  EXEC_TOOLS,
  READ_ONLY_TOOLS,
  WRITE_TOOLS,
  isReadOnlyShellCommand,
} from "./EfficiencyPolicy.js";

const EXPLICIT_NONZERO_EXIT_RE = /(?:^|\n)Exit code:\s*[1-9]\d*\b/;
const IMPLICIT_CONTENT_FAILURE_RE =
  /\bERR_ASSERTION\b|\bCommand failed\b|\bSyntaxError:|\bTypeError:|\bReferenceError:|\bAssertionError\b|Traceback \(most recent call last\):|\berror TS\d{4}:|\berror\[E\d{4}\]:|(?:^|\n)--- FAIL:|(?:^|\n)npm ERR!/;

const TARGET_PATH_KEYS = ["path", "filePath", "file", "uri", "target", "url"];

/**
 * Count newline-delimited lines in a string (0 for empty/non-string).
 * @param {unknown} str
 * @returns {number}
 */
export function countLines(str) {
  if (typeof str !== "string" || str.length === 0) return 0;
  let n = 1;
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) === 10) n += 1;
  }
  return n;
}

/**
 * Zero-I/O file & line-diff metrics extractor from tool call input arguments.
 * @param {string | null} toolName
 * @param {Record<string, unknown> | undefined} input
 * @returns {{ fileRead: string | null, fileWritten: string | null, linesAdded: number, linesDeleted: number }}
 */
export function extractToolFileMetrics(toolName, input) {
  if (!toolName || !input || typeof input !== "object") {
    return { fileRead: null, fileWritten: null, linesAdded: 0, linesDeleted: 0 };
  }
  const lower = String(toolName).toLowerCase();
  const rawPath =
    typeof input.path === "string" ? input.path.trim()
    : typeof input.filePath === "string" ? input.filePath.trim()
    : typeof input.file === "string" ? input.file.trim()
    : null;

  if (lower === "read" || lower === "view_file") {
    return { fileRead: rawPath, fileWritten: null, linesAdded: 0, linesDeleted: 0 };
  }
  if (lower === "edit" || lower === "replace_file_content") {
    const oldText = typeof input.oldString === "string" ? input.oldString : (typeof input.TargetContent === "string" ? input.TargetContent : "");
    const newText = typeof input.newString === "string" ? input.newString : (typeof input.ReplacementContent === "string" ? input.ReplacementContent : "");
    const oldLines = countLines(oldText);
    const newLines = countLines(newText);
    const linesAdded = newLines >= oldLines ? newLines - oldLines : 0;
    const linesDeleted = oldLines > newLines ? oldLines - newLines : 0;
    // For in-place edits of same line count, count changed lines conservatively as modified (added+deleted)
    if (oldText !== newText && linesAdded === 0 && linesDeleted === 0 && newLines > 0) {
      const a = oldText.split("\n");
      const b = newText.split("\n");
      let diff = 0;
      for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
        if (a[i] !== b[i]) diff += 1;
      }
      return { fileRead: null, fileWritten: rawPath, linesAdded: diff, linesDeleted: diff };
    }
    return { fileRead: null, fileWritten: rawPath, linesAdded, linesDeleted };
  }
  if (lower === "write" || lower === "write_to_file") {
    const content = typeof input.content === "string" ? input.content : (typeof input.CodeContent === "string" ? input.CodeContent : "");
    return { fileRead: null, fileWritten: rawPath, linesAdded: countLines(content), linesDeleted: 0 };
  }
  if (lower === "apply_patch" || lower === "multiedit") {
    const patchText = typeof input.patch === "string" ? input.patch : (typeof input.patchText === "string" ? input.patchText : "");
    let linesAdded = 0;
    let linesDeleted = 0;
    if (patchText) {
      for (const line of patchText.split("\n")) {
        if (line.startsWith("+") && !line.startsWith("+++")) linesAdded += 1;
        else if (line.startsWith("-") && !line.startsWith("---")) linesDeleted += 1;
      }
    }
    return { fileRead: null, fileWritten: rawPath, linesAdded, linesDeleted };
  }
  return { fileRead: null, fileWritten: null, linesAdded: 0, linesDeleted: 0 };
}

/**
 * Detect non-zero exits or test/build failures inside `session.tool.success` payloads
 * for execution tools only (never read-only tools, and never stdout text matches on
 * read-only shell inspection commands like `git diff` or `rg`).
 * @param {string | null} toolName
 * @param {string | null} command
 * @param {unknown} content
 * @returns {boolean}
 */
export function isImplicitExecFailure(toolName, command, content) {
  if (!toolName || !EXEC_TOOLS.has(String(toolName).toLowerCase())) return false;
  if (!Array.isArray(content)) return false;
  const text = content
    .map((part) => (part && typeof part.text === "string" ? part.text : ""))
    .join("\n");
  if (EXPLICIT_NONZERO_EXIT_RE.test(text)) return true;
  if (isReadOnlyShellCommand(command)) return false;
  return IMPLICIT_CONTENT_FAILURE_RE.test(text);
}

/**
 * Extract a normalized, intent-scoped target identifier (`read:<path>[@offset:limit]`,
 * `write:<path>`, `cmd:<label>#<hash>`) so healthy read->edit sequences and paginated
 * reads of large files never falsely trigger repeated-target thrashing, while repeated
 * identical reads, repeated writes, or repeated commands do.
 * @param {string | null} toolName
 * @param {Record<string, unknown> | undefined} input
 * @returns {string | null}
 */
export function extractToolTarget(toolName, input) {
  if (!input || typeof input !== "object") return null;
  const lower = toolName ? String(toolName).toLowerCase() : "";
  const scope = WRITE_TOOLS.has(lower)
    ? "write"
    : READ_ONLY_TOOLS.has(lower)
      ? "read"
      : "target";

  for (const key of TARGET_PATH_KEYS) {
    const val = input[key];
    if (typeof val === "string" && val.trim().length > 0) {
      const base = val.trim();
      if (scope === "read" && (input.offset !== undefined || input.limit !== undefined)) {
        const offset = input.offset ?? "";
        const limit = input.limit ?? "";
        return `read:${base}@${offset}:${limit}`;
      }
      return `${scope}:${base}`;
    }
  }
  if (typeof input.command === "string" && input.command.trim().length > 0) {
    const normalized = input.command.trim().replace(/\s+/g, " ");
    const hash = crypto.createHash("sha1").update(normalized).digest("hex").slice(0, 8);
    const label = normalized.slice(0, 32);
    return `cmd:${label}#${hash}`;
  }
  return null;
}
