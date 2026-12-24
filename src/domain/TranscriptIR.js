import { createEpochAnchor } from "./EpochAnchor.js";
import {
  isCheckpointMessage,
  safePruneLimit,
  segmentMessages,
} from "./ContextPruner.js";

/**
 * Normalize raw host messages (`session.context` or `event.messages`) into a canonical
 * TranscriptIR consumed by domain policies and the outbound ContextPipeline.
 * @param {any[]} messages
 * @param {"hook" | "session"} [view]
 */
export function normalizeTranscript(messages, view = "hook") {
  const list = Array.isArray(messages) ? messages : [];
  const seg = segmentMessages(list, view);
  const epoch = createEpochAnchor({
    anchorID: seg.compactionAnchorID,
    checkpointDigest: seg.checkpointDigest,
    checkpointCount: seg.checkpointCount,
  });
  const maxSafeTurn = safePruneLimit(seg, 0, view);
  const hasActiveToolTail = seg.realTurnCount > 0 && maxSafeTurn < seg.realTurnCount;
  return {
    view,
    epoch,
    prefix: seg.prefix,
    turns: seg.turns,
    realTurnCount: seg.realTurnCount,
    checkpointCount: seg.checkpointCount,
    compactionAnchorID: seg.compactionAnchorID,
    checkpointDigest: seg.checkpointDigest,
    hasActiveToolTail,
    safePruneLimit: (keepRecent) => safePruneLimit(seg, keepRecent, view),
  };
}

/**
 * Post-mutation Fail-Safe invariant verifier for outbound context pruning.
 * Ensures pruning never corrupts checkpoints or drops an active unfinished tool tail.
 * @param {any[]} originalMessages
 * @param {any[]} candidateMessages
 * @param {ReturnType<typeof normalizeTranscript>} ir
 * @returns {{ ok: boolean, violations: string[] }}
 */
export function verifyPruneInvariants(originalMessages, candidateMessages, ir) {
  const violations = [];
  if (!Array.isArray(candidateMessages)) {
    return { ok: false, violations: ["candidate_not_array"] };
  }
  if (originalMessages.length > 0 && candidateMessages.length === 0) {
    violations.push("emptied_non_empty_context");
  }
  if (ir.checkpointCount > 0) {    const hasCheckpoint = candidateMessages.some(isCheckpointMessage);
    if (!hasCheckpoint) violations.push("lost_compaction_checkpoint");
  }
  if (ir.hasActiveToolTail) {
    const lastReal = ir.turns.findLast((t) => !t.isControl);
    if (lastReal && lastReal.messages.length > 0) {
      const tailMsg = lastReal.messages[lastReal.messages.length - 1];
      if (!candidateMessages.includes(tailMsg)) {
        violations.push("dropped_active_tool_tail");
      }
    }
  }
  return { ok: violations.length === 0, violations };
}
