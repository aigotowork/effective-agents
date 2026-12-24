import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_OPENCODE_DB_PATH = path.join(
  os.homedir(),
  ".local",
  "share",
  "opencode",
  "opencode.db",
);

let cachedDatabaseSync = null;
try {
  const mod = await import("node:sqlite");
  cachedDatabaseSync = mod.DatabaseSync || null;
} catch {
  cachedDatabaseSync = null;
}
const sqliteModulePromise = Promise.resolve(cachedDatabaseSync);

function dbSignature(dbPath) {
  if (!dbPath) return "none";
  try {
    const main = fs.statSync(dbPath);
    let walSig = "0:0";
    try {
      const wal = fs.statSync(`${dbPath}-wal`);
      walSig = `${wal.mtimeMs}:${wal.size}`;
    } catch {
      // no wal
    }
    return `${main.mtimeMs}:${main.size}|${walSig}`;
  } catch {
    return "missing";
  }
}

function parseModelName(rawModel) {
  if (!rawModel) return null;
  if (typeof rawModel === "string") {
    const trimmed = rawModel.trim();
    if (trimmed.startsWith("{")) {
      try {
        const obj = JSON.parse(trimmed);
        return obj?.id || obj?.modelID || null;
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }
  if (typeof rawModel === "object") {
    return rawModel.id || rawModel.modelID || null;
  }
  return null;
}

function queryTable(db, tableName, outMap) {
  try {
    const exists = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?")
      .get(tableName);
    if (!exists) return;
    const cols = new Set(
      db.prepare(`PRAGMA table_info(${tableName})`).all().map((c) => c.name),
    );
    const selectParts = ["id"];
    const optionalCols = [
      "parent_id",
      "title",
      "directory",
      "agent",
      "model",
      "summary_additions",
      "summary_deletions",
      "summary_files",
      "tokens_input",
      "tokens_output",
      "tokens_reasoning",
      "tokens_cache_read",
      "tokens_cache_write",
      "time_created",
      "time_updated",
    ];
    for (const col of optionalCols) {
      if (cols.has(col)) selectParts.push(col);
    }
    const rows = db.prepare(`SELECT ${selectParts.join(", ")} FROM ${tableName}`).all();
    for (const r of rows) {
      if (!r || typeof r.id !== "string") continue;
      const existing = outMap.get(r.id);
      const entry = {
        id: r.id,
        parentID: r.parent_id || existing?.parentID || null,
        title: (typeof r.title === "string" && r.title.trim()) || existing?.title || null,
        directory: (typeof r.directory === "string" && r.directory.trim()) || existing?.directory || null,
        agent: r.agent || existing?.agent || null,
        model: parseModelName(r.model) || existing?.model || null,
        summaryAdditions: Number(r.summary_additions) || existing?.summaryAdditions || 0,
        summaryDeletions: Number(r.summary_deletions) || existing?.summaryDeletions || 0,
        summaryFiles: Number(r.summary_files) || existing?.summaryFiles || 0,
        tokensInput: Number(r.tokens_input) || existing?.tokensInput || 0,
        tokensOutput: Number(r.tokens_output) || existing?.tokensOutput || 0,
        tokensReasoning: Number(r.tokens_reasoning) || existing?.tokensReasoning || 0,
        tokensCacheRead: Number(r.tokens_cache_read) || existing?.tokensCacheRead || 0,
        tokensCacheWrite: Number(r.tokens_cache_write) || existing?.tokensCacheWrite || 0,
        timeCreated: Number(r.time_created) || existing?.timeCreated || 0,
        timeUpdated: Number(r.time_updated) || existing?.timeUpdated || 0,
      };
      outMap.set(r.id, entry);
    }
  } catch {
    // Ignore schema differences or transient SQLite busy errors
  }
}

/**
 * Read-only, mtime+WAL-cached metadata reader for OpenCode's SQLite database.
 * Enriches telemetry sessions with human-readable titles, project directories, parent links, and model names.
 * Never writes to opencode.db and gracefully returns an empty map when unavailable.
 */
export class OpencodeDbReader {
  /**
   * @param {string | null} [dbPath]
   */
  constructor(dbPath = DEFAULT_OPENCODE_DB_PATH) {
    this.dbPath = dbPath;
    this._sig = null;
    /** @type {Map<string, any>} */
    this._cache = new Map();
    this._stepSig = null;
    this._stepMinTs = null;
    /** @type {Map<string, { model: string | null, durationMs: number | null }>} */
    this._stepCache = new Map();
  }

  async ready() {
    await sqliteModulePromise;
  }

  getSignature() {
    return dbSignature(this.dbPath);
  }

  /**
   * Load session metadata map keyed by sessionID.
   * @returns {Map<string, any>}
   */
  loadSessionMap() {
    if (!this.dbPath || !cachedDatabaseSync) return this._cache;
    const sig = this.getSignature();
    if (sig === "missing") {
      this._sig = sig;
      this._cache = new Map();
      return this._cache;
    }
    if (this._sig === sig && this._cache.size > 0) {
      return this._cache;
    }
    const map = new Map();
    let db = null;
    try {
      db = new cachedDatabaseSync(this.dbPath, { readOnly: true });
      // Read legacy `session` first, then `session_v2` so v2 wins on overlap.
      queryTable(db, "session", map);
      queryTable(db, "session_v2", map);
      this._sig = sig;
      this._cache = map;
    } catch {
      // Keep last known good cache if DB is momentarily locked
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
    return this._cache;
  }

  /**
   * Load per-step model and duration metadata from `session_message` (for messages >= minTs).
   * Enables accurate per-step model attribution even when a session switches models mid-flight.
   * @param {number} [minTs]
   * @returns {Map<string, { model: string | null, durationMs: number | null }>}
   */
  loadStepMetaMap(minTs = 0) {
    if (!this.dbPath || !cachedDatabaseSync) return this._stepCache;
    const sig = this.getSignature();
    if (sig === "missing") {
      this._stepSig = sig;
      this._stepMinTs = minTs;
      this._stepCache = new Map();
      return this._stepCache;
    }
    if (this._stepSig === sig && this._stepMinTs !== null && minTs >= this._stepMinTs && this._stepCache.size > 0) {
      return this._stepCache;
    }
    const map = new Map();
    let db = null;
    try {
      db = new cachedDatabaseSync(this.dbPath, { readOnly: true });
      const exists = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = 'session_message'")
        .get();
      if (exists) {
        const floorTs = minTs > 0 ? Math.max(0, minTs - 60_000) : 0;
        const rows = db.prepare(`
          SELECT
            id,
            json_extract(data, '$.model.id') AS model_id,
            json_extract(data, '$.time.created') AS t_created,
            COALESCE(json_extract(data, '$.time.streamed'), json_extract(data, '$.time.completed')) AS t_end
          FROM session_message
          WHERE type = 'assistant' AND time_created >= ?
        `).all(floorTs);
        for (const r of rows) {
          if (!r || typeof r.id !== "string") continue;
          const model = parseModelName(r.model_id);
          const t0 = Number(r.t_created);
          const t1 = Number(r.t_end);
          const durationMs = Number.isFinite(t0) && Number.isFinite(t1) && t1 >= t0 && (t1 - t0) < 600_000
            ? Math.round(t1 - t0)
            : null;
          if (model || durationMs !== null) {
            map.set(r.id, { model, durationMs });
          }
        }
      }
      this._stepSig = sig;
      this._stepMinTs = minTs;
      this._stepCache = map;
    } catch {
      // Keep last known good cache if DB is momentarily locked
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
    return this._stepCache;
  }
}
