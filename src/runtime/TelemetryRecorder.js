import fs from "node:fs";
import path from "node:path";
import { compactHotLogToRollup, deriveRollupPath } from "../dashboard/TelemetryRollup.js";

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB hot JSONL cap; older detail compacts into ~1 MiB rollup.json
const ROTATE_CHECK_EVERY = 50;

/**
 * Append-only JSONL recorder with hot/cold tiered compaction.
 * - Hot layer (`*.jsonl`): high-density step details, capped at `maxBytes` (default 10 MiB).
 * - Cold layer (`*-rollup.json`): permanent low-density global/project/daily/session summaries.
 * Checks file size only every 50 writes to keep hot-path overhead near zero.
 * Never throws into the OpenCode session hot path.
 */
export class TelemetryRecorder {
  /**
   * @param {string | null} filePath
   * @param {{ maxBytes?: number, rollupPath?: string | null }} [options]
   */
  constructor(filePath, { maxBytes = DEFAULT_MAX_BYTES, rollupPath = undefined } = {}) {
    this.filePath = filePath;
    this.rollupPath = rollupPath === undefined ? deriveRollupPath(filePath) : rollupPath;
    this.maxBytes = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
      ? Math.floor(Number(maxBytes))
      : DEFAULT_MAX_BYTES;
    this.dirEnsured = false;
    this.writesSinceCheck = 0;
  }

  get enabled() {
    return typeof this.filePath === "string" && this.filePath.length > 0;
  }

  /**
   * Compact hot JSONL into cold rollup JSON and truncate hot log when size >= maxBytes.
   * Preserves all historical global/project/daily/session aggregates while capping disk usage.
   */
  maybeRotate() {
    if (!this.enabled || this.maxBytes <= 0) return false;
    try {
      const stat = fs.statSync(this.filePath);
      if (stat.size < this.maxBytes) return false;
      if (this.rollupPath) {
        const res = compactHotLogToRollup(this.filePath, this.rollupPath);
        if (res) {
          fs.truncateSync(this.filePath, 0);
          return true;
        }
      }
      // Fallback if rollup disabled
      const backupPath = `${this.filePath}.1`;
      try { fs.rmSync(backupPath, { force: true }); } catch { /* ignore */ }
      fs.renameSync(this.filePath, backupPath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Append a structured telemetry record (omitting undefined fields to keep lines compact).
   * @param {Record<string, unknown>} record
   */
  record(record) {
    if (!this.enabled) return;
    try {
      if (!this.dirEnsured) {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        this.dirEnsured = true;
        this.maybeRotate();
      } else {
        this.writesSinceCheck += 1;
        if (this.writesSinceCheck >= ROTATE_CHECK_EVERY) {
          this.writesSinceCheck = 0;
          this.maybeRotate();
        }
      }
      const line = JSON.stringify({ ts: Date.now(), ...record });
      fs.appendFileSync(this.filePath, `${line}\n`, "utf8");
    } catch {
      // Never disrupt session execution on filesystem errors
    }
  }
}
