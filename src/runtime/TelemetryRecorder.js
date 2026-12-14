import fs from "node:fs";
import path from "node:path";

/**
 * Append-only JSONL recorder for shadow-mode auditing and offline calibration.
 * Never throws into the OpenCode session hot path.
 */
export class TelemetryRecorder {
  /**
   * @param {string | null} filePath
   */
  constructor(filePath) {
    this.filePath = filePath;
    this.dirEnsured = false;
  }

  get enabled() {
    return typeof this.filePath === "string" && this.filePath.length > 0;
  }

  /**
   * Append a structured telemetry record.
   * @param {Record<string, unknown>} record
   */
  record(record) {
    if (!this.enabled) return;
    try {
      if (!this.dirEnsured) {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        this.dirEnsured = true;
      }
      const line = JSON.stringify({ ts: Date.now(), ...record });
      fs.appendFileSync(this.filePath, `${line}\n`, "utf8");
    } catch {
      // Never disrupt session execution on filesystem errors
    }
  }
}
