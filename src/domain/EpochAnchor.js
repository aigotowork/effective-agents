import { createHash } from "node:crypto";

export const PRUNE_ENVELOPE_SCHEMA_VERSION = 2;

/**
 * Canonical EpochAnchor value object representing a compaction boundary.
 * @typedef {{ anchorID: string | null, checkpointDigest: string | null, checkpointCount: number }} EpochAnchor
 */

/**
 * Build a normalized EpochAnchor from raw fields.
 * @param {{ anchorID?: string | null, compactionAnchorID?: string | null, checkpointDigest?: string | null, checkpointCount?: number }} [raw]
 * @returns {Readonly<EpochAnchor>}
 */
export function createEpochAnchor(raw = {}) {
  const anchorID =
    typeof raw?.anchorID === "string" && raw.anchorID.length > 0
      ? raw.anchorID
      : typeof raw?.compactionAnchorID === "string" && raw.compactionAnchorID.length > 0
        ? raw.compactionAnchorID
        : null;
  const checkpointDigest =
    typeof raw?.checkpointDigest === "string" && raw.checkpointDigest.length > 0
      ? raw.checkpointDigest
      : null;
  const checkpointCount =
    typeof raw?.checkpointCount === "number" && Number.isFinite(raw.checkpointCount)
      ? Math.max(0, Math.floor(raw.checkpointCount))
      : null;
  return Object.freeze({ anchorID, checkpointDigest, checkpointCount });
}

/**
 * Compute a deterministic SHA-256 digest of a compaction checkpoint summary.
 * @param {string | null | undefined} summary
 * @returns {string | null}
 */
export function computeCheckpointDigest(summary) {
  if (typeof summary !== "string") return null;
  const trimmed = summary.trim();
  if (!trimmed) return null;
  return createHash("sha256").update(trimmed).digest("hex");
}

/**
 * Fail-closed epoch identity check between a persisted/stored watermark and the live transcript.
 * Handles hosts that strip message IDs in context hooks by falling back to `checkpointDigest`.
 * @param {{ compactionAnchorID?: string | null, checkpointDigest?: string | null, checkpointCount?: number, epoch?: EpochAnchor }} stored
 * @param {EpochAnchor} current
 * @returns {boolean}
 */
export function isSameEpoch(stored, current) {
  if (!stored || !current) return false;
  const storedAnchor = stored.epoch?.anchorID ?? stored.compactionAnchorID ?? null;
  const storedDigest = stored.epoch?.checkpointDigest ?? stored.checkpointDigest ?? null;
  const storedCount = typeof stored.checkpointCount === "number"
    ? stored.checkpointCount
    : typeof stored.epoch?.checkpointCount === "number"
      ? stored.epoch.checkpointCount
      : null;

  // Explicit non-null anchorID match is authoritative across session/hook views.
  if (current.anchorID && storedAnchor) {
    return storedAnchor === current.anchorID;
  }

  if (storedCount !== null && typeof current.checkpointCount === "number" && current.checkpointCount > storedCount) {
    return false;
  }

  // Host stripped message IDs in the context hook: require matching non-empty summary digest.
  if (current.checkpointCount > 0 && !current.anchorID) {
    return Boolean(current.checkpointDigest && current.checkpointDigest === storedDigest);
  }

  if (storedAnchor !== current.anchorID) {
    return false;
  }

  // If live transcript has no checkpoint, reject a watermark that was bound to a checkpoint digest.
  if (current.checkpointCount === 0 && storedDigest) {
    return false;
  }

  return true;
}

/**
 * Normalize a raw persisted prune record (v1 flat or v2 envelope) into a runtime pruneState object.
 * Preserves flat fields for backward compatibility with existing callers/tests.
 * @param {any} raw
 * @returns {Record<string, any> | null}
 */
export function normalizePruneRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const payload = raw.schemaVersion === PRUNE_ENVELOPE_SCHEMA_VERSION && raw.payload && typeof raw.payload === "object"
    ? raw.payload
    : raw;
  const epoch = createEpochAnchor({
    anchorID: raw.epoch?.anchorID ?? payload.compactionAnchorID ?? raw.compactionAnchorID ?? null,
    checkpointDigest: raw.epoch?.checkpointDigest ?? payload.checkpointDigest ?? raw.checkpointDigest ?? null,
    checkpointCount: raw.epoch?.checkpointCount ?? payload.checkpointCount ?? raw.checkpointCount,
  });
  const record = {
    schemaVersion: PRUNE_ENVELOPE_SCHEMA_VERSION,
    pruneUpToTurn: Math.max(0, Math.floor(Number(payload.pruneUpToTurn) || 0)),
    keepRecent: Math.max(0, Math.floor(Number(payload.keepRecent) || 0)),
    compactionAnchorID: epoch.anchorID,
    checkpointDigest: epoch.checkpointDigest,
    epoch,
    ...(typeof payload.checkpointCount === "number" ? { checkpointCount: payload.checkpointCount } : {}),
    ...(typeof payload.pendingKeepRecent === "number" ? { pendingKeepRecent: payload.pendingKeepRecent } : {}),
    ...(payload.trackApplication ? { trackApplication: true } : {}),
    ...(payload.preview !== undefined ? { preview: payload.preview } : {}),
    updatedAt: Number(payload.updatedAt ?? raw.updatedAt) || Date.now(),
    ...(typeof raw.rev === "number" ? { rev: raw.rev } : {}),
  };
  return record;
}
