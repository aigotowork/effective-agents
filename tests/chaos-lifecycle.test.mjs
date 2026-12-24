import assert from "node:assert/strict";
import test from "node:test";
import {
  PRUNE_ENVELOPE_SCHEMA_VERSION,
  computeCheckpointDigest,
  createEpochAnchor,
  isSameEpoch,
  normalizePruneRecord,
  normalizeTranscript,
  verifyPruneInvariants,
  plugin,
} from "../src/index.js";
import { watchHud } from "../src/HudSync.js";

function makeTurn(idx, { finalText = `Done ${idx}` } = {}) {
  const msgs = [
    { role: "user", content: `Task ${idx}` },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: `c_${idx}`, toolName: "read", input: { path: `src/${idx}.js` } }],
    },
    {
      role: "tool",
      content: [{ type: "tool-result", toolCallId: `c_${idx}`, toolName: "read", output: "x".repeat(800) }],
    },
  ];
  if (finalText !== null) {
    msgs.push({ role: "assistant", content: [{ type: "text", text: finalText }] });
  }
  return msgs;
}

test("EpochAnchor fail-closed validation handles ID-stripped hooks and v1/v2 envelopes", () => {
  const digestA = computeCheckpointDigest("summary alpha");
  const digestB = computeCheckpointDigest("summary beta");
  const v1 = normalizePruneRecord({
    pruneUpToTurn: 2,
    keepRecent: 1,
    compactionAnchorID: "cmp_1",
    checkpointDigest: digestA,
  });
  assert.equal(v1.schemaVersion, PRUNE_ENVELOPE_SCHEMA_VERSION);
  assert.equal(v1.epoch.anchorID, "cmp_1");

  // Same ID
  assert.equal(isSameEpoch(v1, createEpochAnchor({ anchorID: "cmp_1", checkpointDigest: digestA, checkpointCount: 1 })), true);
  // Different ID
  assert.equal(isSameEpoch(v1, createEpochAnchor({ anchorID: "cmp_2", checkpointDigest: digestA, checkpointCount: 1 })), false);
  // ID stripped in hook: matches only on identical summary digest
  assert.equal(isSameEpoch(v1, createEpochAnchor({ anchorID: null, checkpointDigest: digestA, checkpointCount: 1 })), true);
  assert.equal(isSameEpoch(v1, createEpochAnchor({ anchorID: null, checkpointDigest: digestB, checkpointCount: 1 })), false);
  assert.equal(isSameEpoch(v1, createEpochAnchor({ anchorID: null, checkpointDigest: null, checkpointCount: 1 })), false);
});

test("verifyPruneInvariants catches dropped checkpoints and dropped live tool tails", () => {
  const checkpoint = { role: "user", id: "c1", content: "<conversation-checkpoint>alpha</conversation-checkpoint>" };
  const liveTurn = makeTurn(2, { finalText: null });
  const original = [checkpoint, ...makeTurn(1), ...liveTurn];
  const ir = normalizeTranscript(original, "hook");
  assert.equal(ir.hasActiveToolTail, true);

  assert.equal(verifyPruneInvariants(original, original, ir).ok, true);
  const lostCheckpoint = verifyPruneInvariants(original, original.slice(1), ir);
  assert.equal(lostCheckpoint.ok, false);
  assert.ok(lostCheckpoint.violations.includes("lost_compaction_checkpoint"));

  const lostTail = verifyPruneInvariants(original, [checkpoint, ...makeTurn(1)], ir);
  assert.equal(lostTail.ok, false);
  assert.ok(lostTail.violations.includes("dropped_active_tool_tail"));
});

test("chaos lifecycle: prune -> auto-compaction -> service reload -> live tool turn stays intact and clears storage", async () => {
  const store = new Map();
  store.set("prune:ses_chaos", {
    pruneUpToTurn: 2,
    keepRecent: 1,
    compactionAnchorID: "cmp_old",
    checkpointDigest: computeCheckpointDigest("old summary"),
    updatedAt: 1000,
  });

  const hooks = {};
  const ctx = {
    location: { directory: "/tmp/ea-chaos", workspaceID: "ws-chaos" },
    options: { telemetryLogPath: null },
    storage: {
      get: async (k) => store.get(k),
      set: async (k, v) => { store.set(k, v); },
      remove: async (k) => { store.delete(k); },
      scan: async ({ prefix }) => ({
        entries: [...store.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, value]) => ({ key, value })),
      }),
    },
    event: { subscribe: () => (async function* () {})() },
    session: {
      hook: async (name, fn) => {
        hooks[name] = fn;
        return { dispose() {} };
      },
    },
  };

  const cleanup = await plugin.setup(ctx);
  try {
    const newCheckpoint = { role: "user", content: "<conversation-checkpoint>new summary</conversation-checkpoint>" };
    const resumed = makeTurn(1).slice(1);
    const live = makeTurn(2, { finalText: null });
    const messages = [newCheckpoint, ...resumed, ...live];
    const snapshot = structuredClone(messages);

    await hooks.context({ sessionID: "ses_chaos", messages, system: [] });
    assert.deepEqual(messages, snapshot);
    assert.equal(store.has("prune:ses_chaos"), false);
  } finally {
    await cleanup();
  }
});

test("HUD watchHud enforces monotonic rev reconciliation against stale pull replies", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const applied = [];
  const resolvers = [];
  const watcher = watchHud(
    "s1",
    () => new Promise((resolve) => resolvers.push(resolve)),
    (snap) => applied.push(snap.rev),
  );

  // Push advances rev to 5
  watcher.pushed("s1", 5);
  // Stale pull with rev 3 arrives later and must be ignored
  resolvers[0]({ sessionID: "s1", rev: 3 });
  await Promise.resolve();
  assert.deepEqual(applied, []);

  // Next poll returns rev 6 and is accepted
  t.mock.timers.tick(15_000);
  resolvers[1]({ sessionID: "s1", rev: 6 });
  await Promise.resolve();
  assert.deepEqual(applied, [6]);
  watcher.dispose();
});

test("pendingKeepRecent locks watermark, persists via SessionStore, and prunes on the same request", async () => {
  const store = new Map();
  const hooks = {};
  const cmds = [];
  const ctx = {
    location: { directory: "/tmp/ea-pending", workspaceID: "ws-p" },
    options: { telemetryLogPath: null },
    storage: {
      get: async (k) => store.get(k),
      set: async (k, v) => { store.set(k, v); },
      remove: async (k) => { store.delete(k); },
      scan: async () => ({ entries: [] }),
    },
    event: { subscribe: () => (async function* () {})() },
    session: {
      hook: async (name, fn) => { hooks[name] = fn; return { dispose() {} }; },
      synthetic: async () => {},
    },
    command: {
      transform: async (fn) => { fn({ add: (c) => cmds.push(c) }); return { dispose() {} }; },
    },
  };
  const cleanup = await plugin.setup(ctx);
  try {
    const pruneCmd = cmds.find((c) => c.name === "ea-prune");
    await pruneCmd.execute({ sessionID: "ses_p", prompt: { text: "" }, delivery: "steer" });
    assert.equal(store.get("prune:ses_p")?.pendingKeepRecent, 1);

    const messages = [...makeTurn(1), ...makeTurn(2)];
    await hooks.context({ sessionID: "ses_p", messages, system: [] });
    assert.equal(messages.filter((m) => m.role === "tool").length, 1);
    assert.equal(store.get("prune:ses_p")?.pruneUpToTurn, 1);
    assert.equal(store.get("prune:ses_p")?.pendingKeepRecent, undefined);
  } finally {
    await cleanup();
  }
});
