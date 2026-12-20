/**
 * Subagent registry and `#target` addressing parser for Effective Agents.
 *
 * Provides:
 *  - Permanent, monotonic `#1`, `#2`, ... numbering per parent session
 *  - Alias / agent-name / sessionID lookup with duplicate disambiguation
 *  - Built-in selectors: `#all`, `#running`, `#idle`, `#self`, `#parent`
 *  - Leading-only `#target` parser with `--` body separator
 *  - Hydration from OpenCode V2 `ctx.session.list({ parentID })`
 */

export const TARGETABLE_SUBCOMMANDS = Object.freeze(
  new Set([
    "",
    "status",
    "mode",
    "enforce",
    "shadow",
    "off",
    "on",
    "disable",
    "enable",
    "reset",
    "sprint",
    "standard",
    "std",
    "prune",
  ]),
);

export const LEAD_ONLY_SUBCOMMANDS = Object.freeze(
  new Set(["team", "sprint-team", "flow", "next", "audit", "spike", "dashboard"]),
);

const RESERVED_SELECTORS = new Set(["all", "running", "idle", "self", "parent"]);
const TARGET_TOKEN_RE = /^#([A-Za-z0-9][A-Za-z0-9._:-]*)$/;

/**
 * Parse consecutive leading `#target` tokens from an argument string.
 * Stops at the first non-`#target` token or an explicit `--` separator.
 * `#` tokens inside the remaining body are left untouched.
 *
 * @param {string} rawArgs
 * @returns {{ targets: string[], rest: string }}
 */
export function parseLeadingTargets(rawArgs = "") {
  const input = typeof rawArgs === "string" ? rawArgs.trim() : "";
  if (!input) return { targets: [], rest: "" };

  const targets = [];
  let cursor = 0;
  const len = input.length;

  while (cursor < len) {
    while (cursor < len && /\s/.test(input[cursor])) cursor += 1;
    if (cursor >= len) break;

    let end = cursor;
    while (end < len && !/\s/.test(input[end])) end += 1;
    const token = input.slice(cursor, end);

    if (token === "--") {
      cursor = end;
      while (cursor < len && /\s/.test(input[cursor])) cursor += 1;
      return { targets, rest: input.slice(cursor) };
    }

    if (!TARGET_TOKEN_RE.test(token)) {
      return { targets, rest: input.slice(cursor) };
    }

    targets.push(token);
    cursor = end;
  }

  return { targets, rest: "" };
}

/**
 * Split a raw `/ea` argument string into subcommand, leading `#target` tokens,
 * and remaining payload arguments.
 *
 * Examples:
 *  - `"send #1 #2 hello"` -> `{ subcommand: "send", targets: ["#1", "#2"], rest: "hello" }`
 *  - `"mode #1 enforce"`  -> `{ subcommand: "mode", targets: ["#1"], rest: "enforce" }`
 *  - `"#1"`               -> `{ subcommand: "", targets: ["#1"], rest: "" }`
 *
 * @param {string} rawArgs
 * @returns {{ subcommand: string, targets: string[], rest: string }}
 */
export function parseCommandWithTargets(rawArgs = "") {
  const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
  if (!trimmed) return { subcommand: "", targets: [], rest: "" };

  if (trimmed.startsWith("#")) {
    const { targets, rest } = parseLeadingTargets(trimmed);
    return { subcommand: "", targets, rest };
  }

  const match = trimmed.match(/^([A-Za-z-]+)(?:\s+([\s\S]*))?$/);
  if (!match) return { subcommand: "", targets: [], rest: trimmed };

  const subcommand = match[1].toLowerCase();
  const afterSub = (match[2] || "").trim();
  const { targets, rest } = parseLeadingTargets(afterSub);
  return { subcommand, targets, rest };
}

function sanitizeAlias(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned || /^\d+$/.test(cleaned) || RESERVED_SELECTORS.has(cleaned)) return null;
  return cleaned;
}

function deriveStatusFromInfo(info, fallback = "idle") {
  const busy = Number(info?.time?.busy || 0);
  const idle = Number(info?.time?.idle || 0);
  if (busy > 0 && busy >= idle) return "running";
  if (idle > 0 && idle > busy) return "idle";
  return fallback;
}

function extractSessionList(raw) {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.items)) return raw.items;
  if (Array.isArray(raw?.data)) return raw.data;
  return [];
}

/**
 * @typedef {Object} TrackedAgent
 * @property {string} sessionID
 * @property {string | null} parentID
 * @property {number | null} index
 * @property {string | null} alias
 * @property {string | null} agent
 * @property {string} title
 * @property {"running" | "idle"} status
 * @property {boolean} deleted
 * @property {number} createdAt
 * @property {number} updatedAt
 */

export class SubagentRegistry {
  constructor() {
    /** @type {Map<string, TrackedAgent>} */
    this.records = new Map();
    /** @type {Map<string, { nextIndex: number, childIDs: string[] }>} */
    this.childrenByParent = new Map();
  }

  #ensureParentBucket(parentID) {
    let bucket = this.childrenByParent.get(parentID);
    if (!bucket) {
      bucket = { nextIndex: 1, childIDs: [] };
      this.childrenByParent.set(parentID, bucket);
    }
    return bucket;
  }

  /**
   * Register or update a session record. Assigns a permanent 1-based `#index`
   * under its `parentID` the first time it is seen.
   * @param {{
   *   sessionID: string,
   *   parentID?: string | null,
   *   agent?: string | null,
   *   title?: string | null,
   *   status?: "running" | "idle",
   *   createdAt?: number,
   *   updatedAt?: number,
   * }} info
   * @returns {TrackedAgent | null}
   */
  registerSession(info) {
    const sessionID = typeof info?.sessionID === "string" ? info.sessionID.trim() : "";
    if (!sessionID) return null;

    const now = Date.now();
    const parentID = typeof info.parentID === "string" && info.parentID.trim() ? info.parentID.trim() : null;
    const agent = typeof info.agent === "string" && info.agent.trim() ? info.agent.trim() : null;
    const title = typeof info.title === "string" ? info.title.trim() : "";
    const existing = this.records.get(sessionID);

    if (!existing) {
      let index = null;
      if (parentID) {
        const bucket = this.#ensureParentBucket(parentID);
        index = bucket.nextIndex;
        bucket.nextIndex += 1;
        bucket.childIDs.push(sessionID);
      }
      const record = {
        sessionID,
        parentID,
        index,
        alias: sanitizeAlias(agent),
        agent,
        title,
        status: info.status === "running" ? "running" : "idle",
        deleted: false,
        createdAt: Number(info.createdAt) || now,
        updatedAt: Number(info.updatedAt) || now,
      };
      this.records.set(sessionID, record);
      return record;
    }

    existing.deleted = false;
    if (parentID && !existing.parentID) {
      existing.parentID = parentID;
      const bucket = this.#ensureParentBucket(parentID);
      if (existing.index == null) {
        existing.index = bucket.nextIndex;
        bucket.nextIndex += 1;
      }
      if (!bucket.childIDs.includes(sessionID)) {
        bucket.childIDs.push(sessionID);
      }
    }
    if (agent) {
      existing.agent = agent;
      if (!existing.alias) existing.alias = sanitizeAlias(agent);
    }
    if (title) existing.title = title;
    if (info.status === "running" || info.status === "idle") {
      existing.status = info.status;
    }
    existing.updatedAt = Number(info.updatedAt) || now;
    return existing;
  }

  /**
   * Hydrate direct child sessions from an OpenCode `ctx.session.list({ parentID })` response.
   * Preserves existing permanent `#index` assignments and assigns new indices in creation order.
   * @param {string} parentID
   * @param {any} rawListResponse
   * @returns {TrackedAgent[]}
   */
  syncChildrenFromList(parentID, rawListResponse) {
    if (!parentID) return [];
    const items = extractSessionList(rawListResponse)
      .filter((item) => item && typeof item.id === "string" && (!item.parentID || item.parentID === parentID))
      .sort((a, b) => Number(a?.time?.created || 0) - Number(b?.time?.created || 0));

    for (const item of items) {
      this.registerSession({
        sessionID: item.id,
        parentID: item.parentID || parentID,
        agent: typeof item.agent === "string" ? item.agent : null,
        title: typeof item.title === "string" ? item.title : "",
        status: deriveStatusFromInfo(item, this.records.get(item.id)?.status || "idle"),
        createdAt: Number(item?.time?.created) || undefined,
        updatedAt: Number(item?.time?.updated) || undefined,
      });
    }
    return this.listChildren(parentID);
  }

  /**
   * Mark a session as actively running a step.
   * @param {string} sessionID
   * @param {string | null} [agent]
   */
  markStepStarted(sessionID, agent = null) {
    if (!sessionID) return;
    const rec = this.records.get(sessionID);
    if (rec) {
      rec.status = "running";
      if (agent && agent !== "unknown") {
        rec.agent = agent;
        if (!rec.alias) rec.alias = sanitizeAlias(agent);
      }
      rec.updatedAt = Date.now();
    } else {
      this.registerSession({ sessionID, agent: agent && agent !== "unknown" ? agent : null, status: "running" });
    }
  }

  /**
   * Update running/idle state on `session.step.ended`.
   * When `finish === "tool-calls"`, the agent is still mid-turn; otherwise it transitions to idle.
   * @param {string} sessionID
   * @param {string | null} [finish]
   */
  markStepEnded(sessionID, finish = null) {
    if (!sessionID) return;
    const rec = this.records.get(sessionID);
    if (!rec) return;
    rec.status = finish === "tool-calls" ? "running" : "idle";
    rec.updatedAt = Date.now();
  }

  /**
   * Soft-delete a session so it is excluded from listing/resolution while keeping
   * the parent's `#index` sequence strictly monotonic.
   * @param {string} sessionID
   */
  markDeleted(sessionID) {
    if (!sessionID) return;
    const rec = this.records.get(sessionID);
    if (rec) {
      rec.deleted = true;
      rec.status = "idle";
      rec.updatedAt = Date.now();
    }
  }

  /**
   * @param {string} sessionID
   * @returns {TrackedAgent | null}
   */
  getSession(sessionID) {
    const rec = this.records.get(sessionID);
    return rec && !rec.deleted ? rec : null;
  }

  /**
   * List active (non-deleted) direct child sessions in stable `#index` order.
   * @param {string} parentID
   * @returns {TrackedAgent[]}
   */
  listChildren(parentID) {
    if (!parentID) return [];
    const bucket = this.childrenByParent.get(parentID);
    if (!bucket) return [];
    const out = [];
    for (const childID of bucket.childIDs) {
      const rec = this.records.get(childID);
      if (rec && !rec.deleted) out.push(rec);
    }
    return out;
  }

  /**
   * Format a human-readable label for a resolved target (e.g. `#1 (explore)` or `#self`).
   * @param {TrackedAgent | { sessionID: string, index?: number | null, alias?: string | null, special?: string }} target
   * @returns {string}
   */
  formatLabel(target) {
    if (!target) return "#unknown";
    if (target.special) return `#${target.special}`;
    if (typeof target.index === "number") {
      return target.alias ? `#${target.index} (${target.alias})` : `#${target.index}`;
    }
    return `#${target.sessionID.slice(0, 12)}`;
  }

  /**
   * Resolve one or more `#target` tokens relative to `currentSessionID`.
   * Fails fast on any unknown, ambiguous, or empty selector before side effects run.
   * Automatically deduplicates resolved sessionIDs while preserving order.
   *
   * @param {string} currentSessionID
   * @param {string[]} targetTokens
   * @returns {{
   *   ok: true,
   *   targets: Array<{ sessionID: string, index: number | null, alias: string | null, agent: string | null, title: string, status: "running" | "idle", label: string }>
   * } | {
   *   ok: false,
   *   error: string,
   * }}
   */
  resolveTargets(currentSessionID, targetTokens) {
    if (!Array.isArray(targetTokens) || targetTokens.length === 0) {
      return { ok: false, error: "[ea] 未指定目标 Agent（例如 #1、#all、#running）。" };
    }

    const children = this.listChildren(currentSessionID);
    const current = this.records.get(currentSessionID) || null;
    const availableHint = () => {
      if (children.length === 0) return "当前会话暂无子 Agent。";
      return `可用目标：${children.map((c) => (c.alias ? `#${c.index}(${c.alias})` : `#${c.index}`)).join(" ")}`;
    };

    const resolved = [];
    const seen = new Set();
    const addTarget = (entry) => {
      if (!entry || seen.has(entry.sessionID)) return;
      seen.add(entry.sessionID);
      resolved.push({
        sessionID: entry.sessionID,
        index: entry.index ?? null,
        alias: entry.alias ?? null,
        agent: entry.agent ?? null,
        title: entry.title || "",
        status: entry.status || "idle",
        label: this.formatLabel(entry),
      });
    };

    for (const rawToken of targetTokens) {
      const match = typeof rawToken === "string" ? rawToken.match(TARGET_TOKEN_RE) : null;
      if (!match) {
        return { ok: false, error: `[ea] 无效目标格式：${rawToken}。${availableHint()}` };
      }
      const key = match[1];
      const lower = key.toLowerCase();

      if (lower === "self") {
        addTarget({
          sessionID: currentSessionID,
          index: current?.index ?? null,
          alias: current?.alias ?? null,
          agent: current?.agent ?? null,
          title: current?.title || "",
          status: current?.status || "running",
          special: "self",
        });
        continue;
      }

      if (lower === "parent") {
        if (!current?.parentID) {
          return { ok: false, error: "[ea] 当前为主会话，没有可用的 #parent 目标。" };
        }
        const parentRec = this.records.get(current.parentID);
        addTarget({
          sessionID: current.parentID,
          index: null,
          alias: parentRec?.alias ?? null,
          agent: parentRec?.agent ?? null,
          title: parentRec?.title || "",
          status: parentRec?.status || "idle",
          special: "parent",
        });
        continue;
      }

      if (lower === "all") {
        if (children.length === 0) {
          return { ok: false, error: "[ea] 当前会话暂无子 Agent，无法展开 #all。" };
        }
        for (const child of children) addTarget(child);
        continue;
      }

      if (lower === "running") {
        const running = children.filter((c) => c.status === "running");
        if (running.length === 0) {
          return { ok: false, error: `[ea] 当前没有运行中的子 Agent（#running 为空）。${availableHint()}` };
        }
        for (const child of running) addTarget(child);
        continue;
      }

      if (lower === "idle") {
        const idle = children.filter((c) => c.status === "idle");
        if (idle.length === 0) {
          return { ok: false, error: `[ea] 当前没有空闲的子 Agent（#idle 为空）。${availableHint()}` };
        }
        for (const child of idle) addTarget(child);
        continue;
      }

      // Numeric stable index: #1, #2, ...
      if (/^\d+$/.test(key)) {
        const idx = Number(key);
        const found = children.find((c) => c.index === idx);
        if (!found) {
          return { ok: false, error: `[ea] 未找到目标 #${idx}，操作已取消。${availableHint()}` };
        }
        addTarget(found);
        continue;
      }

      // Exact sessionID match
      const exactID = children.find((c) => c.sessionID === key);
      if (exactID) {
        addTarget(exactID);
        continue;
      }

      // Alias / agent name match (disambiguate when multiple children share the same alias)
      const byAlias = children.filter(
        (c) =>
          (c.alias && c.alias.toLowerCase() === lower) ||
          (c.agent && c.agent.toLowerCase() === lower),
      );
      if (byAlias.length === 1) {
        addTarget(byAlias[0]);
        continue;
      }
      if (byAlias.length > 1) {
        const choices = byAlias
          .map((c) => `#${c.index}${c.title ? ` (${c.title.slice(0, 28)})` : ""}`)
          .join("、");
        return {
          ok: false,
          error: `[ea] 目标 #${key} 匹配到 ${byAlias.length} 个子 Agent，请改用编号指定：${choices}。`,
        };
      }

      // Unique sessionID prefix match (>= 6 chars)
      if (key.length >= 6) {
        const byPrefix = children.filter((c) => c.sessionID.startsWith(key));
        if (byPrefix.length === 1) {
          addTarget(byPrefix[0]);
          continue;
        }
      }

      return { ok: false, error: `[ea] 未找到目标 #${key}，操作已取消。${availableHint()}` };
    }

    return { ok: true, targets: resolved };
  }
}
