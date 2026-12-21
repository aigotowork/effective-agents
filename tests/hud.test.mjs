import assert from "node:assert/strict";
import test from "node:test";
import { ANTI_PATTERNS, INTERVENTION_LEVELS, PROFILES, RUNTIME_MODES } from "../src/contracts.js";
import {
  buildGuardAlertPayload,
  formatHudLine,
} from "../src/domain/HudFormatter.js";
import plugin from "../src/server.js";

test("formatHudLine renders compact 3-slot rolling I/O queue without EA/In/Out prefixes", () => {
  const ready = formatHudLine({
    sessionID: "s1",
    enabled: true,
    hudVisible: true,
    mode: RUNTIME_MODES.ENFORCE,
    profile: PROFILES.STANDARD,
    flowPhase: "",
    flowRound: 0,
    stepIndex: 0,
    turnIndex: 0,
    toolCount: 0,
    failedToolCount: 0,
    totalInputTokens: 0,
    cacheReadTokens: 0,
    cacheHitRatePct: 0,
    outputTokens: 0,
    ioQueue: [],
    guardLevel: 0,
    guardPattern: ANTI_PATTERNS.NONE,
  });
  assert.equal(ready.fullText, "0t ready");
  assert.equal(ready.tone, "muted");

  const baseBatched = {
    sessionID: "s1",
    enabled: true,
    hudVisible: true,
    mode: RUNTIME_MODES.ENFORCE,
    profile: PROFILES.SPRINT,
    flowPhase: "",
    flowRound: 0,
    stepIndex: 7,
    turnIndex: 2,
    prevToolCount: 2,
    toolCount: 4,
    failedToolCount: 0,
    totalInputTokens: 84200,
    cacheReadTokens: 76600,
    cacheHitRatePct: 91,
    outputTokens: 1460,
    ioQueue: [
      { kind: "out", tokens: 1200, cachePct: 99 },
      { kind: "in", tokens: 4100 },
      { kind: "out", tokens: 1460, cachePct: 91 },
    ],
    batched: true,
    guardLevel: 0,
    guardPattern: ANTI_PATTERNS.NONE,
  };
  const batched = formatHudLine(baseBatched);
  assert.equal(batched.fullText, "[S] 2/4t 1.2(99)/+4/1.5(91)");
  assert.equal(batched.tone, "success");

  // Step 1 without prevToolCount omits slash in tool count, >=3k rounds to integer, <3k keeps 1 decimal
  const firstStep = formatHudLine({
    ...baseBatched,
    profile: PROFILES.STANDARD,
    prevToolCount: null,
    ioQueue: [
      { kind: "in", tokens: -80400 },
      { kind: "out", tokens: 300, cachePct: 100 },
      { kind: "in", tokens: 2960, pending: true },
    ],
  });
  assert.equal(firstStep.fullText, "4t -80/0.3(100)/+3…");

  // Pending next input pushes oldest out and shows ellipsis while waiting
  const waiting = formatHudLine({
    ...baseBatched,
    profile: PROFILES.STANDARD,
    ioQueue: [
      { kind: "in", tokens: 4100 },
      { kind: "out", tokens: 1460, cachePct: 91 },
      { kind: "in", tokens: 2400, pending: true },
    ],
  });
  assert.equal(waiting.fullText, "2/4t +4/1.5(91)/+2.4…");

  const l1 = formatHudLine({
    ...baseBatched,
    batched: false,
    toolCount: 1,
    guardLevel: INTERVENTION_LEVELS.BATCH_REPLAN,
    guardPattern: ANTI_PATTERNS.MICRO_PATCHING,
  });
  assert.equal(l1.tone, "warning");
  assert.match(l1.fullText, /⚠L1 micro-patch/);

  const l2 = formatHudLine({
    ...baseBatched,
    flowPhase: "build",
    flowRound: 2,
    guardLevel: INTERVENTION_LEVELS.ARCHITECTURE_REVIEW,
    guardPattern: ANTI_PATTERNS.RETRY_LOOP,
  });
  assert.equal(l2.tone, "error");
  assert.match(l2.fullText, /^\[BUILD\]/);
  assert.match(l2.fullText, /⛔L2 retry-loop/);

  assert.equal(formatHudLine({ ...baseBatched, hudVisible: false }), null);
});

test("buildGuardAlertPayload formats L1/L2 guard and prune-reminder toast payloads", () => {
  const l1 = buildGuardAlertPayload({
    sessionID: "s1",
    kind: "guard",
    level: INTERVENTION_LEVELS.BATCH_REPLAN,
    pattern: ANTI_PATTERNS.MICRO_PATCHING,
    reasons: ["low_output_and_delta"],
    stepIndex: 4,
    totalInputTokens: 45000,
    shadow: false,
  });
  assert.equal(l1.variant, "warning");
  assert.match(l1.title, /EA Guard L1 · micro-patch/);
  assert.match(l1.message, /碎片化微调/);

  const l2 = buildGuardAlertPayload({
    sessionID: "s1",
    kind: "guard",
    level: INTERVENTION_LEVELS.ARCHITECTURE_REVIEW,
    pattern: ANTI_PATTERNS.RETRY_LOOP,
    shadow: false,
  });
  assert.equal(l2.variant, "error");

  const prune = buildGuardAlertPayload({
    sessionID: "s1",
    kind: "prune-reminder",
    totalInputTokens: 185000,
    unprunedOlderTurns: 4,
  });
  assert.equal(prune.variant, "info");
  assert.match(prune.message, /185k tok.*4 轮.*\/ea-prune/);

  const conservative = buildGuardAlertPayload({
    sessionID: "s1",
    kind: "guard",
    level: INTERVENTION_LEVELS.BATCH_REPLAN,
    pattern: ANTI_PATTERNS.CONSERVATIVE_BATCHING,
    shadow: false,
  });
  assert.equal(conservative.variant, "warning");
  assert.match(conservative.title, /EA Guard L1 · low-batch/);
  assert.match(conservative.message, /保守小批节奏/);
});

test("server plugin tracks rolling 3-slot I/O queue, trace history, RPC methods, and guard_alert events", async () => {
  const rpcMethods = {};
  const emittedEvents = [];
  const registeredCommands = [];
  const synthetics = [];
  const hooks = {};
  let pushEvent;
  const eventQueue = [];
  const eventStream = {
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (eventQueue.length > 0) {
          const next = eventQueue.shift();
          if (next === null) return;
          yield next;
        } else {
          await new Promise((r) => { pushEvent = r; });
        }
      }
    },
  };
  const sendEvent = async (ev) => {
    eventQueue.push(ev);
    if (pushEvent) { const fn = pushEvent; pushEvent = null; fn(); }
    await new Promise((r) => setTimeout(r, 10));
  };

  const fakeCtx = {
    location: { directory: "/tmp/ea-hud-test", workspaceID: "ws-hud" },
    options: { telemetryLogPath: null },
    event: { subscribe: () => eventStream },
    rpc: {
      register: async (_def, handlers) => {
        Object.assign(rpcMethods, handlers);
        return {
          events: {
            emit: async (name, data) => {
              emittedEvents.push({ name, data });
            },
          },
          dispose: async () => {},
        };
      },
    },
    session: {
      hook: async (name, fn) => {
        hooks[name] = fn;
        return { dispose() {} };
      },
      synthetic: async (input) => synthetics.push(input),
      prompt: async () => {},
    },
    command: {
      transform: async (cb) => {
        cb({ add: (def) => registeredCommands.push(def) });
        return { dispose() {} };
      },
    },
  };

  const cleanup = await plugin.setup(fakeCtx);
  try {
    assert.equal(typeof rpcMethods.getSessionHud, "function");
    assert.equal(typeof rpcMethods.getSessionTrace, "function");
    assert.equal(typeof rpcMethods.setHudVisibility, "function");

    // Step 1..3: context hook pushes pending In, step.ended replaces with actual In + appends Out(cache%)
    for (const [msgId, totIn, outTok] of [["m1", 10000, 150], ["m2", 11000, 150], ["m3", 12000, 150]]) {
      hooks.context({ sessionID: "ses_hud", system: [], messages: [{ role: "user", content: "x".repeat(400) }] });
      await sendEvent({ type: "session.step.started", data: { sessionID: "ses_hud", assistantMessageID: msgId, agent: "build" } });
      await sendEvent({ type: "session.tool.called", data: { sessionID: "ses_hud", assistantMessageID: msgId, id: "c1", name: "read", input: { path: "a.js" } } });
      await sendEvent({
        type: "session.step.ended",
        data: {
          sessionID: "ses_hud",
          assistantMessageID: msgId,
          finish: "tool-calls",
          tokens: { input: 2000, output: outTok, cache: { read: totIn - 2000, write: 0 } },
        },
      });
    }

    const snap = await rpcMethods.getSessionHud({ sessionID: "ses_hud" });
    assert.equal(snap.stepIndex, 3);
    assert.equal(snap.prevToolCount, 1);
    assert.equal(snap.toolCount, 1);
    assert.equal(snap.ioQueue.length, 3);
    assert.equal(snap.ioQueue[0].kind, "out");
    assert.equal(snap.ioQueue[1].kind, "in");
    assert.equal(snap.ioQueue[1].tokens, 1000);
    assert.equal(snap.ioQueue[2].kind, "out");
    assert.equal(snap.ioQueue[2].cachePct, 83);
    assert.equal(snap.guardLevel, INTERVENTION_LEVELS.BATCH_REPLAN);

    // Next context hook delivers intervention, emits guard_alert, and pushes pending In (shifting oldest Out)
    hooks.context({ sessionID: "ses_hud", system: [], messages: [{ role: "user", content: "next " + "y".repeat(800) }] });
    const alerts = emittedEvents.filter((e) => e.name === "guard_alert");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].data.level, INTERVENTION_LEVELS.BATCH_REPLAN);
    assert.equal(alerts[0].data.variant, "warning");

    const waitingSnap = await rpcMethods.getSessionHud({ sessionID: "ses_hud" });
    assert.equal(waitingSnap.ioQueue.length, 3);
    assert.equal(waitingSnap.ioQueue[0].kind, "in");
    assert.equal(waitingSnap.ioQueue[1].kind, "out");
    assert.equal(waitingSnap.ioQueue[2].kind, "in");
    assert.equal(waitingSnap.ioQueue[2].pending, true);

    // getSessionTrace returns step-by-step and turn-level data with nextDeltaIn aligned
    const trace = await rpcMethods.getSessionTrace({ sessionID: "ses_hud" });
    assert.equal(trace.totalSteps, 3);
    assert.equal(trace.steps[0].nextDeltaIn, 1000);
    assert.equal(trace.steps[1].nextDeltaIn, 1000);
    assert.equal(trace.steps[2].nextDeltaIn, null);
    assert.equal(trace.turns.length, 1);

    // Native /ea-hud off/on toggles HUD visibility via synthetic zero-model command
    const hudCmd = registeredCommands.find((c) => c.name === "ea-hud");
    assert.ok(hudCmd);
    await hudCmd.execute({ sessionID: "ses_hud", prompt: { text: "off" }, delivery: "steer" });
    assert.equal((await rpcMethods.getSessionHud({ sessionID: "ses_hud" })).hudVisible, false);
    assert.equal(synthetics[0].resume, false);

    await rpcMethods.setHudVisibility({ sessionID: "ses_hud", visible: true });
    assert.equal((await rpcMethods.getSessionHud({ sessionID: "ses_hud" })).hudVisible, true);
  } finally {
    eventQueue.push(null);
    if (pushEvent) pushEvent();
    await cleanup();
  }
});
