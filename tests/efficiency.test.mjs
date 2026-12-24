import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ANTI_PATTERNS,
  EfficiencyCoordinator,
  FLOW_GATE_MODES,
  FLOW_PHASES,
  INJECTION_TARGETS,
  PLUGIN_ID,
  PROFILES,
  RUNTIME_MODES,
  TOKEN_MATCH_MODES,
  plugin,
} from "../src/index.js";

function makeStepEvents({
  sessionID = "ses_1",
  messageID,
  input = 10000,
  cacheRead = 0,
  output = 500,
  reasoning = 0,
  finish = "tool-calls",
  tools = [{ callID: "call_1", name: "read", input: { path: "src/a.js" } }],
  failedTools = [],
}) {
  const events = [
    {
      type: "session.step.started",
      data: { sessionID, assistantMessageID: messageID, agent: "build" },
    },
  ];
  for (let i = 0; i < tools.length; i += 1) {
    const t = tools[i];
    const callID = t.callID || `call_${i}`;
    const name = t.name || t.id || "tool";
    events.push({
      type: "session.tool.input.started",
      data: { sessionID, assistantMessageID: messageID, id: callID, name },
    });
    events.push({
      type: "session.tool.called",
      data: { sessionID, assistantMessageID: messageID, id: callID, input: t.input || {}, executed: true },
    });
  }
  for (const f of failedTools) {
    events.push({
      type: "session.tool.failed",
      data: { sessionID, assistantMessageID: messageID, id: f.callID || f.id || "call_err", executed: true },
    });
  }
  events.push({
    type: "session.step.ended",
    data: {
      sessionID,
      assistantMessageID: messageID,
      finish,
      cost: 0.01,
      tokens: {
        input,
        output,
        reasoning,
        cache: { read: cacheRead, write: 0 },
      },
    },
  });
  return events;
}

function feed(coordinator, events) {
  for (const ev of events) coordinator.handleEvent(ev);
}

test("unchanged total input during tool work alerts once per streak, including cache shifts", () => {
  const c = new EfficiencyCoordinator();
  const alerts = [];
  c.setHudListener((name, data) => {
    if (name === "guard_alert" && data.kind === "flat-input") alerts.push(data);
  });
  for (let i = 0; i < 10; i++) {
    feed(c, makeStepEvents({ messageID: `flat_${i}`, input: (i < 6 ? 23017 : 25000) - i, cacheRead: i }));
    assert.equal(alerts.length, i < 3 ? 0 : i < 9 ? 1 : 2);
  }
});

test("injects static KV-cache-friendly English baseline by default (idempotent) and supports zh-CN", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: true, enableRuntimeGuard: false });
  assert.equal(coordinator.config.language, "en");
  const ctx = { sessionID: "ses_1", system: [], messages: [] };
  assert.equal(coordinator.handleContextHook(ctx), null);
  assert.equal(coordinator.handleContextHook(ctx), null);
  assert.equal(ctx.system.length, 1);
  assert.match(ctx.system[0].text, /Effective Execution Baseline/);
  assert.match(ctx.system[0].text, /Merge First/);
  assert.match(ctx.system[0].text, /contracts/i);
  assert.match(ctx.system[0].text, /subagent/);
  assert.match(ctx.system[0].text, /One-Way/i);
  assert.match(ctx.system[0].text, /clean final state/i);

  const zhCoord = new EfficiencyCoordinator({ enableBaseline: true, enableRuntimeGuard: false, language: "zh-CN" });
  const zhCtx = { sessionID: "ses_zh", system: [], messages: [] };
  zhCoord.handleContextHook(zhCtx);
  assert.match(zhCtx.system[0].text, /最大批密度/);
});

test("classifies consecutive read-only low steps as serial-exploration and honors cooldown/escalation", () => {
  const coordinator = new EfficiencyCoordinator({
    enableBaseline: false,
    minOutputTokens: 2000,
    minInputDeltaTokens: 2000,
    consecutiveThreshold: 2,
    escalationThreshold: 4,
    cooldownSteps: 2,
  });

  // Step 0 establishes input token baseline (cold start never falsely penalizes tiny tasks)
  feed(coordinator, makeStepEvents({ messageID: "msg_0", input: 9500, output: 300, tools: [{ name: "read", input: { path: "src/0.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  feed(coordinator, makeStepEvents({ messageID: "msg_1", input: 10000, output: 400, tools: [{ name: "read", input: { path: "src/1.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  feed(coordinator, makeStepEvents({ messageID: "msg_2", input: 10500, output: 600, tools: [{ name: "grep", input: { path: "src/2.js" } }] }));
  const ctx2 = { sessionID: "ses_1", system: [], messages: [{ role: "assistant", content: [] }] };
  const injected = coordinator.handleContextHook(ctx2);

  assert.ok(injected);
  assert.equal(ctx2.system.length, 0);
  assert.equal(ctx2.messages.length, 2);
  assert.match(injected, /pattern="serial-exploration"/);
  assert.match(injected, /level="1"/);

  // Step 3 suppressed by cooldown
  feed(coordinator, makeStepEvents({ messageID: "msg_3", input: 10900, output: 500, tools: [{ name: "read", input: { path: "src/3.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  // Step 4 escalates L1 -> L2 stalled-drift (bypasses cooldown on strict escalation)
  feed(coordinator, makeStepEvents({ messageID: "msg_4", input: 11200, output: 500, tools: [{ name: "read", input: { path: "src/4.js" } }] }));
  const l2 = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(l2);
  assert.match(l2, /pattern="stalled-drift"/);
  assert.match(l2, /level="2"/);

  // Step 5 same L2 must honor cooldown
  feed(coordinator, makeStepEvents({ messageID: "msg_5", input: 11500, output: 500, tools: [{ name: "read", input: { path: "src/5.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);
});

test("exempts clean 1-file edit->passing-test cycle while flagging fragmented multi-step micro-patching", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false });
  // Clean 1-file fix: read -> edit -> passing shell test must NOT falsely trigger micro-patching
  feed(coordinator, makeStepEvents({ messageID: "m0", input: 9500, output: 300, tools: [{ name: "read", input: { path: "src/a.js" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m1", input: 10000, output: 300, tools: [{ name: "edit", input: { path: "src/a.js" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m2", input: 10300, output: 300, tools: [{ name: "shell", input: { command: "npm test" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  // Continuing with another fragmented single edit accumulates streak -> triggers micro-patching
  feed(coordinator, makeStepEvents({ messageID: "m3", input: 10600, output: 300, tools: [{ name: "edit", input: { path: "src/b.js" } }] }));
  const injected = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(injected);
  assert.match(injected, /pattern="micro-patching"/);
  assert.match(injected, /parallel `edit`\/`write`/);
});

test("classifies high-token repeated tool failures as retry-loop architecture review", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, repeatedFailureThreshold: 2 });
  feed(coordinator, makeStepEvents({ messageID: "m1", input: 10000, output: 3200, failedTools: [{ callID: "c1" }] }));
  feed(coordinator, makeStepEvents({ messageID: "m2", input: 14000, output: 3500, failedTools: [{ callID: "c2" }] }));

  const injected = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(injected);
  assert.match(injected, /pattern="retry-loop"/);
  assert.match(injected, /level="2"/);
  assert.match(injected, /consecutive_tool_failures\(2\)/);
});

test("detects implicit non-zero shell exit codes via session.tool.success while ignoring read tool contents", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, repeatedFailureThreshold: 2 });

  // Read tool returning source code containing 'Exit code: 1' must NOT count as failure
  for (const [idx, msgID] of ["r1", "r2"].entries()) {
    feed(coordinator, [
      { type: "session.step.started", data: { sessionID: "ses_1", assistantMessageID: msgID, agent: "build" } },
      { type: "session.tool.input.started", data: { sessionID: "ses_1", assistantMessageID: msgID, id: `cr_${idx}`, name: "read" } },
      { type: "session.tool.called", data: { sessionID: "ses_1", assistantMessageID: msgID, id: `cr_${idx}`, input: { path: `src/${idx}.js` }, executed: true } },
      { type: "session.tool.success", data: { sessionID: "ses_1", assistantMessageID: msgID, id: `cr_${idx}`, content: [{ type: "text", text: "Exit code: 1" }], executed: true } },
      { type: "session.step.ended", data: { sessionID: "ses_1", assistantMessageID: msgID, finish: "tool-calls", cost: 0.01, tokens: { input: 10000 + idx * 3000, output: 2500, reasoning: 0, cache: { read: 0, write: 0 } } } },
    ]);
  }
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  // Shell tool returning 'Exit code: 1' twice triggers retry-loop architecture review
  for (const [idx, msgID] of ["s1", "s2"].entries()) {
    feed(coordinator, [
      { type: "session.step.started", data: { sessionID: "ses_1", assistantMessageID: msgID, agent: "build" } },
      { type: "session.tool.input.started", data: { sessionID: "ses_1", assistantMessageID: msgID, id: `cs_${idx}`, name: "shell" } },
      { type: "session.tool.called", data: { sessionID: "ses_1", assistantMessageID: msgID, id: `cs_${idx}`, input: { command: "npm test" }, executed: true } },
      { type: "session.tool.success", data: { sessionID: "ses_1", assistantMessageID: msgID, id: `cs_${idx}`, content: [{ type: "text", text: "FAIL\nExit code: 1" }], executed: true } },
      { type: "session.step.ended", data: { sessionID: "ses_1", assistantMessageID: msgID, finish: "tool-calls", cost: 0.01, tokens: { input: 18000 + idx * 3000, output: 2500, reasoning: 0, cache: { read: 0, write: 0 } } } },
    ]);
  }
  const injected = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(injected);
  assert.match(injected, /pattern="retry-loop"/);
  assert.match(injected, /consecutive_tool_failures\(2\)/);
});

test("hashes full shell commands so distinct scripts sharing a prefix do not collide", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, repeatedTargetThreshold: 3 });
  const prefix = "node -e 'const x = require(\"child_process\"); // ";
  feed(coordinator, makeStepEvents({ messageID: "m1", input: 10000, output: 3000, tools: [{ name: "shell", input: { command: `${prefix}script-one'` } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m2", input: 13000, output: 3000, tools: [{ name: "shell", input: { command: `${prefix}script-two'` } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m3", input: 16000, output: 3000, tools: [{ name: "shell", input: { command: `${prefix}script-three'` } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);
});

test("exempts parallel batched tool steps (>= batchToolThreshold)", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, batchToolThreshold: 3 });
  feed(coordinator, makeStepEvents({ messageID: "m1", input: 10000, output: 200, tools: [{ name: "read", input: { path: "a.js" } }] }));
  feed(
    coordinator,
    makeStepEvents({
      messageID: "m2",
      input: 10500,
      output: 180,
      tools: [
        { name: "read", input: { path: "b.js" } },
        { name: "read", input: { path: "c.js" } },
        { name: "read", input: { path: "d.js" } },
      ],
    }),
  );
  feed(coordinator, makeStepEvents({ messageID: "m3", input: 11000, output: 200, tools: [{ name: "read", input: { path: "e.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);
});

test("shadow mode records pattern telemetry without injecting baseline or intervention", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-telemetry-"));
  const logPath = path.join(tmpDir, "trace.jsonl");
  try {
    const coordinator = new EfficiencyCoordinator({ mode: RUNTIME_MODES.SHADOW, telemetryLogPath: logPath });
    feed(coordinator, makeStepEvents({ messageID: "m0", input: 9500, output: 400, tools: [{ name: "read", input: { path: "0.js" } }] }));
    feed(coordinator, makeStepEvents({ messageID: "m1", input: 10000, output: 400, tools: [{ name: "read", input: { path: "a.js" } }] }));
    feed(coordinator, makeStepEvents({ messageID: "m2", input: 10400, output: 400, tools: [{ name: "read", input: { path: "b.js" } }] }));

    const ctx = { sessionID: "ses_1", system: [], messages: [] };
    assert.equal(coordinator.handleContextHook(ctx), null);
    assert.equal(ctx.system.length, 0);
    assert.equal(ctx.messages.length, 0);

    const records = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const shadowRec = records.find((r) => r.kind === "intervention.shadow");
    assert.equal(records.filter((r) => r.kind === "step.ended").length, 3);
    assert.ok(shadowRec);
    assert.equal(shadowRec.pattern, ANTI_PATTERNS.SERIAL_EXPLORATION);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("supports English prompt templates, system injection target, and inline slash commands", () => {
  const coordinator = new EfficiencyCoordinator({
    enableBaseline: false,
    injectionTarget: INJECTION_TARGETS.SYSTEM,
    tokenMatchMode: TOKEN_MATCH_MODES.EITHER,
    language: "en",
  });

  feed(coordinator, makeStepEvents({ messageID: "m1", input: 10000, output: 500, tools: [{ name: "edit", input: { path: "1.js" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m2", input: 15000, output: 500, tools: [{ name: "edit", input: { path: "2.js" } }] }));

  const ctx = { sessionID: "ses_1", system: [], messages: [] };
  const injected = coordinator.handleContextHook(ctx);
  assert.ok(injected);
  assert.equal(ctx.system.length, 1);
  assert.match(injected, /pattern="micro-patching"/);
  assert.match(injected, /never pad prose/i);
  assert.match(injected, /verbose low-value code/i);

  assert.equal(coordinator.handlePromptHook({ sessionID: "ses_1", prompt: { text: "/effective-agents shadow" } }).action, "shadow");
  assert.equal(coordinator.handlePromptHook({ sessionID: "ses_1", prompt: { text: "/effective-agents enforce" } }).action, "enforce");
  const status = coordinator.handlePromptHook({ sessionID: "ses_1", prompt: { text: "/effective-agents status" } });
  assert.match(status.summary, /patterns=\[micro-patching=1\]/);
});

test("exempts failure-free compound batch tools (browser_batch, execute, subagent) while still flagging failed calls", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, consecutiveThreshold: 2 });
  feed(coordinator, makeStepEvents({ messageID: "m0", input: 9500, output: 200, tools: [{ name: "shell", input: { command: "ls" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m1", input: 9900, output: 200, tools: [{ name: "shell", input: { command: "pwd" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m2", input: 10300, output: 180, tools: [{ name: "browser_batch", input: { actions: [] } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m3", input: 10700, output: 200, tools: [{ name: "execute", input: { code: "return 1" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m3b", input: 11000, output: 200, tools: [{ name: "subagent", input: { agent: "general", description: "build module", prompt: "implement" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  // Failed compound tool must NOT be treated as a clean batch
  feed(
    coordinator,
    makeStepEvents({
      messageID: "m4",
      input: 11000,
      output: 200,
      tools: [{ callID: "c_fail", name: "execute", input: { code: "throw 1" } }],
      failedTools: [{ callID: "c_fail" }],
    }),
  );
  feed(
    coordinator,
    makeStepEvents({
      messageID: "m5",
      input: 11300,
      output: 200,
      tools: [{ callID: "c_fail2", name: "execute", input: { code: "throw 2" } }],
      failedTools: [{ callID: "c_fail2" }],
    }),
  );
  const injected = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(injected);
  assert.match(injected, /pattern="retry-loop"/);
});

test("handles async event-bus race: preserves cooldown for delayed pre-intervention step and cancels stale alert on in-flight batch", () => {
  const coordinator = new EfficiencyCoordinator({
    enableBaseline: false,
    consecutiveThreshold: 2,
    escalationThreshold: 6,
    cooldownSteps: 2,
  });

  // Reach L1 pending intervention
  feed(coordinator, makeStepEvents({ messageID: "r0", input: 9500, output: 200, tools: [{ name: "shell", input: { command: "a" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "r1", input: 9800, output: 200, tools: [{ name: "shell", input: { command: "b" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "r2", input: 10100, output: 200, tools: [{ name: "shell", input: { command: "c" } }] }));

  // Simulate r3 already in-flight on the event bus when context hook fires
  coordinator.handleEvent({
    type: "session.step.started",
    data: { sessionID: "ses_1", assistantMessageID: "r3", agent: "build" },
  });
  coordinator.handleEvent({
    type: "session.tool.called",
    data: { sessionID: "ses_1", assistantMessageID: "r3", id: "c3", name: "shell", input: { command: "d" } },
  });

  const injected = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(injected);
  assert.equal(coordinator.sessions.get("ses_1").cooldownRemaining, 2);

  // Delayed step.ended for r3 arrives after context hook: must NOT burn cooldown or count as suppressed
  const r3Outcome = coordinator.handleEvent({
    type: "session.step.ended",
    data: {
      sessionID: "ses_1",
      assistantMessageID: "r3",
      finish: "tool-calls",
      tokens: { input: 10400, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  });
  assert.equal(r3Outcome.preIntervention, true);
  assert.equal(r3Outcome.suppressedByCooldown, false);
  assert.equal(coordinator.sessions.get("ses_1").cooldownRemaining, 2);

  // Case 2: fresh session where an in-flight step already batched before context hook consumes pending alert
  feed(coordinator, makeStepEvents({ sessionID: "ses_2", messageID: "b0", input: 9500, output: 200, tools: [{ name: "shell", input: { command: "a" } }] }));
  feed(coordinator, makeStepEvents({ sessionID: "ses_2", messageID: "b1", input: 9800, output: 200, tools: [{ name: "shell", input: { command: "b" } }] }));
  feed(coordinator, makeStepEvents({ sessionID: "ses_2", messageID: "b2", input: 10100, output: 200, tools: [{ name: "shell", input: { command: "c" } }] }));
  coordinator.handleEvent({
    type: "session.step.started",
    data: { sessionID: "ses_2", assistantMessageID: "b3", agent: "build" },
  });
  coordinator.handleEvent({
    type: "session.tool.called",
    data: { sessionID: "ses_2", assistantMessageID: "b3", id: "cb", name: "browser_batch", input: { actions: [] } },
  });
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_2", system: [], messages: [] }), null);
});

test("OpenCode V2 server plugin wires baseline, targeted intervention, and cleanup cleanly", async () => {
  assert.equal(plugin.id, PLUGIN_ID);

  const hooks = new Map();
  const queuedEvents = [
    // Foreign location event must be ignored by this plugin instance
    {
      type: "session.step.ended",
      location: { directory: "/tmp/other-project", workspaceID: "ws_other" },
      data: {
        sessionID: "ses_foreign",
        assistantMessageID: "m_foreign",
        finish: "tool-calls",
        cost: 0.01,
        tokens: { input: 5000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    },
    ...makeStepEvents({ sessionID: "ses_v2", messageID: "m0", input: 7600, output: 300, tools: [{ name: "read", input: { path: "0.js" } }] }).map((e) => ({
      ...e,
      location: { directory: "/tmp/test-effective-agents-v3", workspaceID: "ws_1" },
    })),
    ...makeStepEvents({ sessionID: "ses_v2", messageID: "m1", input: 8000, output: 300, tools: [{ name: "read", input: { path: "a.js" } }] }).map((e) => ({
      ...e,
      location: { directory: "/tmp/test-effective-agents-v3", workspaceID: "ws_1" },
    })),
    ...makeStepEvents({ sessionID: "ses_v2", messageID: "m2", input: 8400, output: 350, tools: [{ name: "read", input: { path: "b.js" } }] }).map((e) => ({
      ...e,
      location: { directory: "/tmp/test-effective-agents-v3", workspaceID: "ws_1" },
    })),
  ];

  let streamFinishedResolve;
  const streamFinished = new Promise((r) => {
    streamFinishedResolve = r;
  });

  const mockCtx = {
    location: { directory: "/tmp/test-effective-agents-v3", workspaceID: "ws_1" },
    options: { consecutiveThreshold: 2, telemetryLogPath: null },
    event: {
      subscribe() {
        return {
          async *[Symbol.asyncIterator]() {
            for (const ev of queuedEvents) yield ev;
            streamFinishedResolve();
          },
        };
      },
    },
    session: {
      async hook(name, cb) {
        hooks.set(name, cb);
        return { dispose() {} };
      },
    },
  };

  const dispose = await plugin.setup(mockCtx);
  await streamFinished;
  await new Promise((r) => setTimeout(r, 10));

  const contextHook = hooks.get("context");
  const foreignOut = { sessionID: "ses_foreign", system: [], messages: [] };
  contextHook(foreignOut);
  assert.equal(foreignOut.messages.length, 0);

  const outgoing = { sessionID: "ses_v2", system: [], messages: [{ role: "assistant", content: [] }] };
  contextHook(outgoing);
  assert.equal(outgoing.system.length, 1);
  assert.match(outgoing.system[0].text, /Effective Execution Baseline/);
  assert.equal(outgoing.messages.length, 2);
  assert.match(outgoing.messages[1].content[0].text, /pattern="serial-exploration"/);

  await dispose();
});

test("exempts failure-free file-backed and multi-step batch shell scripts while flagging failed or single test runs", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, consecutiveThreshold: 2 });
  feed(coordinator, makeStepEvents({ messageID: "s0", input: 9500, output: 200, tools: [{ name: "shell", input: { command: "ls" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "s1", input: 9800, output: 200, tools: [{ name: "shell", input: { command: "pwd" } }] }));
  // File-backed script execution resets streak as script_batch
  feed(coordinator, makeStepEvents({ messageID: "s2", input: 10100, output: 200, tools: [{ name: "shell", input: { command: "python3 tmp/batch_fix.py --apply" } }] }));
  // Multi-step chained script also counts as script_batch
  feed(coordinator, makeStepEvents({ messageID: "s3", input: 10400, output: 200, tools: [{ name: "shell", input: { command: "npm run lint && npm run typecheck && npm test" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  // Single `node --test` invocations are NOT script batches and still trigger low-efficiency detection
  feed(coordinator, makeStepEvents({ messageID: "s4", input: 10700, output: 200, tools: [{ name: "shell", input: { command: "node --test tests/a.test.mjs" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "s5", input: 11000, output: 200, tools: [{ name: "shell", input: { command: "node --test tests/b.test.mjs" } }] }));
  const injected = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(injected);
  assert.match(injected, /pattern="micro-patching"/);

  // Python traceback inside session.tool.success counts as implicit failure
  const c2 = new EfficiencyCoordinator({ enableBaseline: false, repeatedFailureThreshold: 2 });
  for (const [idx, msgID] of ["p1", "p2"].entries()) {
    feed(c2, [
      { type: "session.step.started", data: { sessionID: "ses_py", assistantMessageID: msgID, agent: "build" } },
      { type: "session.tool.input.started", data: { sessionID: "ses_py", assistantMessageID: msgID, id: `cp_${idx}`, name: "shell" } },
      { type: "session.tool.called", data: { sessionID: "ses_py", assistantMessageID: msgID, id: `cp_${idx}`, input: { command: "python3 tmp/batch.py" }, executed: true } },
      { type: "session.tool.success", data: { sessionID: "ses_py", assistantMessageID: msgID, id: `cp_${idx}`, content: [{ type: "text", text: "Traceback (most recent call last):\nAssertionError: mismatch" }], executed: true } },
      { type: "session.step.ended", data: { sessionID: "ses_py", assistantMessageID: msgID, finish: "tool-calls", cost: 0.01, tokens: { input: 10000 + idx * 3000, output: 2500, reasoning: 0, cache: { read: 0, write: 0 } } } },
    ]);
  }
  const pyInjected = c2.handleContextHook({ sessionID: "ses_py", system: [], messages: [] });
  assert.ok(pyInjected);
  assert.match(pyInjected, /pattern="retry-loop"/);
});

test("scopes repeated-target detection by read vs write intent to avoid false positives on healthy read->edit flows", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, repeatedTargetThreshold: 3 });
  // Healthy read -> edit -> edit on the same file: read:src/app.js (1), write:src/app.js (2) -> no thrashing
  feed(coordinator, makeStepEvents({ messageID: "t1", input: 10000, output: 3000, tools: [{ name: "read", input: { path: "src/app.js" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "t2", input: 13000, output: 3000, tools: [{ name: "edit", input: { path: "src/app.js" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "t3", input: 16000, output: 3000, tools: [{ name: "edit", input: { path: "src/app.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  // Third write to the same file crosses repeatedTargetThreshold -> triggers retry-loop
  feed(coordinator, makeStepEvents({ messageID: "t4", input: 19000, output: 3000, tools: [{ name: "edit", input: { path: "src/app.js" } }] }));
  const injected = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(injected);
  assert.match(injected, /pattern="retry-loop"/);
  assert.match(injected, /repeated_target\(write:src\/app\.js x3\)/);
});

test("detects alternating edit->fail->edit->fail loops via windowed_tool_failures and clears on pass", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, repeatedFailureThreshold: 2, failureWindowSteps: 4 });
  feed(coordinator, makeStepEvents({ messageID: "a1", input: 10000, output: 2500, tools: [{ callID: "c1", name: "shell", input: { command: "npm test" } }], failedTools: [{ callID: "c1" }] }));
  feed(coordinator, makeStepEvents({ messageID: "a2", input: 13000, output: 2500, tools: [{ callID: "c2", name: "edit", input: { path: "src/a.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  // Second failure within failureWindowSteps triggers retry-loop despite intervening edit
  feed(coordinator, makeStepEvents({ messageID: "a3", input: 16000, output: 2500, tools: [{ callID: "c3", name: "shell", input: { command: "npm test" } }], failedTools: [{ callID: "c3" }] }));
  const injected = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(injected);
  assert.match(injected, /pattern="retry-loop"/);
  assert.match(injected, /windowed_tool_failures\(2\/3\)/);
});

test("distinguishes paginated file reads from repeated identical reads and catches high-delta serial reads", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, repeatedTargetThreshold: 3, consecutiveThreshold: 2 });

  // Paginated reads of a large file (distinct offset/limit) must NOT trigger repeated_read
  feed(coordinator, makeStepEvents({ messageID: "p0", input: 10000, output: 2500, tools: [{ name: "read", input: { path: "src/big.js", offset: 1, limit: 200 } }] }));
  feed(coordinator, makeStepEvents({ messageID: "p1", input: 14000, output: 2500, tools: [{ name: "read", input: { path: "src/big.js", offset: 201, limit: 200 } }] }));
  feed(coordinator, makeStepEvents({ messageID: "p2", input: 18000, output: 2500, tools: [{ name: "read", input: { path: "src/big.js", offset: 401, limit: 200 } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  // Repeated identical read (no pagination) triggers serial-exploration, NEVER retry-loop
  const c2 = new EfficiencyCoordinator({ enableBaseline: false, repeatedTargetThreshold: 3 });
  feed(c2, makeStepEvents({ sessionID: "ses_r", messageID: "r0", input: 10000, output: 2500, tools: [{ name: "read", input: { path: "src/same.js" } }] }));
  feed(c2, makeStepEvents({ sessionID: "ses_r", messageID: "r1", input: 14000, output: 2500, tools: [{ name: "read", input: { path: "src/same.js" } }] }));
  feed(c2, makeStepEvents({ sessionID: "ses_r", messageID: "r2", input: 18000, output: 2500, tools: [{ name: "read", input: { path: "src/same.js" } }] }));
  const readAlert = c2.handleContextHook({ sessionID: "ses_r", system: [], messages: [] });
  assert.ok(readAlert);
  assert.match(readAlert, /pattern="serial-exploration"/);
  assert.match(readAlert, /level="1"/);

  // 3 consecutive single-tool reads with high input_delta (>=2000) still trigger serial-exploration
  const c3 = new EfficiencyCoordinator({ enableBaseline: false, consecutiveThreshold: 2 });
  feed(c3, makeStepEvents({ sessionID: "ses_h", messageID: "h0", input: 10000, output: 300, tools: [{ name: "read", input: { path: "src/1.js" } }] }));
  feed(c3, makeStepEvents({ sessionID: "ses_h", messageID: "h1", input: 15000, output: 300, tools: [{ name: "read", input: { path: "src/2.js" } }] }));
  feed(c3, makeStepEvents({ sessionID: "ses_h", messageID: "h2", input: 20000, output: 300, tools: [{ name: "read", input: { path: "src/3.js" } }] }));
  const highDeltaAlert = c3.handleContextHook({ sessionID: "ses_h", system: [], messages: [] });
  assert.ok(highDeltaAlert);
  assert.match(highDeltaAlert, /pattern="serial-exploration"/);
  assert.match(highDeltaAlert, /serial_single_read\(read\)/);
});

test("ignores error keywords in read-only shell inspection commands unless explicit non-zero exit code", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, repeatedFailureThreshold: 2 });
  for (const [idx, msgID] of ["g1", "g2"].entries()) {
    feed(coordinator, [
      { type: "session.step.started", data: { sessionID: "ses_1", assistantMessageID: msgID, agent: "build" } },
      { type: "session.tool.input.started", data: { sessionID: "ses_1", assistantMessageID: msgID, id: `cg_${idx}`, name: "shell" } },
      { type: "session.tool.called", data: { sessionID: "ses_1", assistantMessageID: msgID, id: `cg_${idx}`, input: { command: "git diff src/" }, executed: true } },
      { type: "session.tool.success", data: { sessionID: "ses_1", assistantMessageID: msgID, id: `cg_${idx}`, content: [{ type: "text", text: "+ throw new TypeError('bad input')" }], executed: true } },
      { type: "session.step.ended", data: { sessionID: "ses_1", assistantMessageID: msgID, finish: "tool-calls", cost: 0.01, tokens: { input: 10000 + idx * 3000, output: 2500, reasoning: 0, cache: { read: 0, write: 0 } } } },
    ]);
  }
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);
});

test("escalated Level 2 multi-file micro-edits without errors stay micro-patching instead of retry-loop", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, consecutiveThreshold: 2, escalationThreshold: 4, cooldownSteps: 2 });
  feed(coordinator, makeStepEvents({ messageID: "e0", input: 9500, output: 300, tools: [{ name: "edit", input: { path: "src/0.js" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "e1", input: 9800, output: 300, tools: [{ name: "edit", input: { path: "src/1.js" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "e2", input: 10100, output: 300, tools: [{ name: "edit", input: { path: "src/2.js" } }] }));
  assert.match(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), /pattern="micro-patching"/);

  feed(coordinator, makeStepEvents({ messageID: "e3", input: 10400, output: 300, tools: [{ name: "edit", input: { path: "src/3.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] }), null);

  feed(coordinator, makeStepEvents({ messageID: "e4", input: 10700, output: 300, tools: [{ name: "edit", input: { path: "src/4.js" } }] }));
  const l2 = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(l2);
  assert.match(l2, /pattern="micro-patching"/);
  assert.match(l2, /level="2"/);
});

test("resets stale pending intervention on new user turn and scopes slash controls per session", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, consecutiveThreshold: 2 });
  feed(coordinator, makeStepEvents({ sessionID: "ses_a", messageID: "u0", input: 9500, output: 300, tools: [{ name: "read", input: { path: "a.js" } }] }));
  feed(coordinator, makeStepEvents({ sessionID: "ses_a", messageID: "u1", input: 9800, output: 300, tools: [{ name: "read", input: { path: "b.js" } }] }));
  feed(coordinator, makeStepEvents({ sessionID: "ses_a", messageID: "u2", input: 10100, output: 300, tools: [{ name: "read", input: { path: "c.js" } }] }));

  // New regular user prompt clears pending intervention before next model call
  const res = coordinator.handlePromptHook({ sessionID: "ses_a", prompt: { text: "Now help me with something else" } });
  assert.equal(res.handled, false);
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_a", system: [], messages: [] }), null);

  // Disabling ses_a must NOT disable ses_b
  coordinator.handlePromptHook({ sessionID: "ses_a", prompt: { text: "/effective-agents off" } });
  feed(coordinator, makeStepEvents({ sessionID: "ses_b", messageID: "b0", input: 9500, output: 300, tools: [{ name: "read", input: { path: "a.js" } }] }));
  feed(coordinator, makeStepEvents({ sessionID: "ses_b", messageID: "b1", input: 9800, output: 300, tools: [{ name: "read", input: { path: "b.js" } }] }));
  feed(coordinator, makeStepEvents({ sessionID: "ses_b", messageID: "b2", input: 10100, output: 300, tools: [{ name: "read", input: { path: "c.js" } }] }));
  const injectedB = coordinator.handleContextHook({ sessionID: "ses_b", system: [], messages: [] });
  assert.ok(injectedB);
  assert.match(injectedB, /pattern="serial-exploration"/);
});

test("supports sprint and sprint-team profiles with turn-budget pacing and scoped workers", () => {
  const defaultCoord = new EfficiencyCoordinator();
  assert.equal(defaultCoord.config.sprintBudgetSteps, 10);
  assert.equal(defaultCoord.config.sprintTeamBudgetSteps, 8);

  const coordinator = new EfficiencyCoordinator({
    enableBaseline: true,
    sprintBudgetSteps: 5,
    sprintTeamBudgetSteps: 4,
    cooldownSteps: 2,
  });

  // Enable sprint for ses_sprint -> injects into messages-tail (keeps system static for KV-cache)
  const onSprint = coordinator.handlePromptHook({ sessionID: "ses_sprint", prompt: { text: "/effective-agents sprint" } });
  assert.equal(onSprint.action, "sprint-on");
  const ctx1 = { sessionID: "ses_sprint", system: [], messages: [] };
  coordinator.handleContextHook(ctx1);
  assert.equal(ctx1.system.length, 1);
  assert.match(ctx1.system[0].text, /Effective Execution Baseline/);
  assert.equal(ctx1.messages.length, 1);
  assert.match(ctx1.messages[0].content[0].text, /<ea-profile name="sprint">/);
  assert.match(ctx1.messages[0].content[0].text, /Sprint Mode/);

  // Steps 1..3 read-only (even high output so standard low-token wouldn't fire) -> midpoint sprint-pacing
  feed(coordinator, makeStepEvents({ sessionID: "ses_sprint", messageID: "sp1", input: 10000, output: 2500, tools: [{ name: "read", input: { path: "a.js" } }] }));
  feed(coordinator, makeStepEvents({ sessionID: "ses_sprint", messageID: "sp2", input: 13000, output: 2500, tools: [{ name: "read", input: { path: "b.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_sprint", system: [], messages: [] }), null);

  feed(coordinator, makeStepEvents({ sessionID: "ses_sprint", messageID: "sp3", input: 16000, output: 2500, tools: [{ name: "read", input: { path: "c.js" } }] }));
  const pacingL1 = coordinator.handleContextHook({ sessionID: "ses_sprint", system: [], messages: [] });
  assert.ok(pacingL1);
  assert.match(pacingL1, /pattern="sprint-pacing"/);
  assert.match(pacingL1, /level="1"/);
  assert.match(pacingL1, /3\/5/);

  // Step 4 batched write (no alert), Step 5 hits budget -> L2 sprint-pacing (strict escalation)
  feed(coordinator, makeStepEvents({ sessionID: "ses_sprint", messageID: "sp4", input: 19000, output: 3000, tools: [{ name: "write", input: { path: "1.js" } }, { name: "write", input: { path: "2.js" } }, { name: "write", input: { path: "3.js" } }] }));
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_sprint", system: [], messages: [] }), null);

  feed(coordinator, makeStepEvents({ sessionID: "ses_sprint", messageID: "sp5", input: 22000, output: 3000, tools: [{ name: "write", input: { path: "4.js" } }, { name: "write", input: { path: "5.js" } }, { name: "write", input: { path: "6.js" } }] }));
  const pacingL2 = coordinator.handleContextHook({ sessionID: "ses_sprint", system: [], messages: [] });
  assert.ok(pacingL2);
  assert.match(pacingL2, /pattern="sprint-pacing"/);
  assert.match(pacingL2, /level="2"/);
  assert.match(pacingL2, /5\/5/);

  // Team coordination belongs to the parent; workers get a scoped sprint.
  const teamCoord = new EfficiencyCoordinator({ enableBaseline: true, profile: PROFILES.SPRINT_TEAM });
  teamCoord.handleEvent({ type: "session.created", data: { sessionID: "ses_lead" } });
  teamCoord.handleEvent({ type: "session.created", data: { sessionID: "ses_worker", parentID: "ses_lead" } });

  const leadCtx = { sessionID: "ses_lead", system: [], messages: [] };
  teamCoord.handleContextHook(leadCtx);
  assert.equal(leadCtx.system.length, 1);
  assert.equal(leadCtx.messages.length, 1);
  assert.match(leadCtx.messages[0].content[0].text, /Sprint Team Mode/);

  const workerCtx = { sessionID: "ses_worker", system: [], messages: [] };
  teamCoord.handleContextHook(workerCtx);
  assert.equal(workerCtx.system.length, 1);
  assert.match(workerCtx.messages[0].content[0].text, /name="sprint"/);
  assert.doesNotMatch(workerCtx.messages[0].content[0].text, /Sprint Team Mode|ea-flow/);
  assert.match(workerCtx.system[0].text, /Effective Execution Baseline/);
});

test("/ea-team dispatch uses independent worker budgets and respects child overrides and audit isolation", () => {
  const c = new EfficiencyCoordinator({ language: "zh-CN", sprintBudgetSteps: 3 });
  const child = (sessionID, parentID = "lead") => {
    c.handleEvent({ type: "session.created", data: { sessionID, parentID } });
    return c.sessions.get(sessionID);
  };
  c.executeCommand("lead", "team");
  c.executeCommand("lead", "flow private-goal");
  assert.equal(c.getSessionProfile(child("research")), "standard");
  c.executeFlowAdvanceTool("lead");
  c.getOrCreateSession("worker"); // A step can arrive before session.created.
  const worker = child("worker");
  const ctx = { sessionID: "worker", system: [], messages: [] };
  c.handleContextHook(ctx);
  assert.match(ctx.messages[0].content[0].text, /子任务冲刺[\s\S]*3 步/);
  assert.doesNotMatch(JSON.stringify(ctx), /private-goal|ea-flow|sprint-team/);
  assert.equal(c.getSessionProfile(child("nested", "worker")), "standard");
  assert.equal(c.getSessionProfile(child("other", "unrelated")), "standard");
  for (let i = 1; i <= 3; i++) {
    feed(c, makeStepEvents({ sessionID: "worker", messageID: `w${i}`, output: 2600, tools: [{ name: "read", input: { path: `${i}.js` } }] }));
    const alert = c.handleContextHook({ sessionID: "worker", system: [], messages: [] });
    if (i < 3) assert.equal(alert, null);
    else assert.match(alert, /sprint_budget_reached\(3\/3\)/);
  }
  assert.equal(c.sessions.get("lead").turnStepCount, 0);
  assert.equal(c.executeCommand("worker", "team").action, "team-forbidden");
  c.executeCommand("worker", "standard");
  assert.equal(c.getSessionProfile(worker), "standard");
  c.executeFlowAdvanceTool("lead");
  assert.equal(c.getSessionProfile(child("auditor")), "standard");
});

test("independent sessions persist only their own flow, artifacts, mode and audit", () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-flow-"));
  try {
    const c = new EfficiencyCoordinator({ projectDir });
    const cmd = (id, text) => c.executeCommand(id, text);
    const a = cmd("A", "flow --manual private-A");
    assert.match(a.promptText, /Flow Phase 1\/4: DESIGN/);
    assert.match(a.promptText, /NEVER install globally/i);
    const first = c.sessions.get("A").flow;
    assert.ok(fs.existsSync(first.filePath));
    const before = fs.readFileSync(first.filePath, "utf8");
    assert.doesNotMatch(c.executeCommand("A", "status", { targeted: true }).summary, /private-A/);
    for (const command of ["status", "flow", "flow attach", "next", "flow mode auto", "audit 0 0", "flow stop"]) {
      const r = cmd("B", command);
      assert.doesNotMatch(r.summary, /private-A/);
      assert.equal(r.dispatch, "synthetic");
    }
    assert.equal(c.executeFlowAdvanceTool("B").ok, false);
    assert.equal(fs.readFileSync(first.filePath, "utf8"), before);
    c.handleEvent({ type: "session.created", data: { sessionID: "child", parentID: "A" } });
    assert.equal(cmd("child", "flow forbidden").action, "flow-forbidden");
    assert.equal(cmd("child", "spike forbidden").action, "flow-forbidden");
    const event = { sessionID: "B", prompt: { text: "/ea-flow independent-B" } };
    c.handlePromptHook(event);
    assert.match(event.prompt.text, /phase="design"/);
    const second = c.sessions.get("B").flow;
    assert.notEqual(first.filePath, second.filePath);
    assert.notEqual(first.auditReportPath, second.auditReportPath);
    assert.equal(second.gateMode, FLOW_GATE_MODES.AUTO);
    assert.equal(c.executeFlowAdvanceTool("B").snapshot.phase, FLOW_PHASES.BUILD);
    assert.equal(first.phase, FLOW_PHASES.DESIGN);
    assert.equal(c.executeFlowAdvanceTool("A").ok, false);
    const reload = new EfficiencyCoordinator({ projectDir });
    assert.match(reload.executeCommand("A", "flow").summary, /private-A/);
    assert.match(reload.executeCommand("B", "flow").summary, /设计 ✓　开发 ●/);
    assert.equal(reload.executeCommand("A", "flow stop").action, "flow-stop");
    assert.equal(reload.executeFlowAdvanceTool("B").snapshot.phase, FLOW_PHASES.BLIND_AUDIT);
    fs.writeFileSync(path.join(projectDir, second.auditReportPath), "Audit Summary: P0=2, P1=0");
    assert.equal(reload.executeFlowAdvanceTool("B").snapshot.phase, FLOW_PHASES.TRIAGE);
    assert.equal(reload.executeFlowAdvanceTool("B").snapshot.round, 2);
    cmd("B", "flow --manual restart");
    cmd("B", "flow fresh");
    assert.equal(second.gateMode, FLOW_GATE_MODES.AUTO);
    assert.equal(second.parseAuditCountsFromReport(), null);
    for (const phase of ["build", "blind-audit", "triage", "ship"]) {
      assert.equal(c.executeFlowAdvanceTool("B").snapshot.phase, phase);
    }
    assert.ok(c.executeFlowAdvanceTool("B").completed);
    assert.equal(c.executeFlowAdvanceTool("B").ok, false);
    for (const corrupt of [true, false]) {
      cmd("A", "flow reset");
      if (corrupt) fs.writeFileSync(first.filePath, "{");
      else fs.unlinkSync(first.filePath);
      assert.equal(c.executeFlowAdvanceTool("A").ok, false);
    }
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test("phase prompts are append-only across steps; read phases suspend sprint write deadlines", () => {
  const c = new EfficiencyCoordinator({ profile: "sprint", sprintBudgetSteps: 4 });
  const start = c.executeCommand("owner", "flow focused");
  const history = [{ role: "user", content: start.promptText }];
  for (let i = 0; i < 3; i++) {
    const messages = structuredClone(history);
    c.handleContextHook({ sessionID: "owner", messages, system: [] });
    assert.deepEqual(messages, history);
    feed(c, makeStepEvents({ sessionID: "owner", messageID: `step${i}`, input: 10000 + i * 3000, output: 2500, tools: [{ name: "read", input: { path: `${i}.js` } }] }));
    history.push({ role: "tool", content: `result ${i}` });
  }
  const next = c.executeFlowAdvanceTool("owner");
  assert.match(next.text, /phase="build"/);
  assert.doesNotMatch(next.text, /focused/);
  assert.equal(next.persistPrune, null);
  const buildHistory = [...history, { role: "tool", content: next.text }];
  const request = structuredClone(buildHistory);
  c.handleContextHook({ sessionID: "owner", messages: request, system: [] });
  assert.deepEqual(request, buildHistory);
  assert.equal(c.getSessionProfile(c.sessions.get("owner")), "sprint");
  assert.match(c.executeCommand("owner", "sprint implement").promptText, /# Sprint Mode/);
  assert.equal(c.executeFlowAdvanceTool("owner").snapshot.phase, FLOW_PHASES.BLIND_AUDIT);
  assert.equal(c.getSessionProfile(c.sessions.get("owner")), "standard");
});

test("a lost tool handoff is restored at a stable boundary after pruning or compaction", () => {
  const c = new EfficiencyCoordinator({ language: "zh-CN" });
  const sessionID = "recovery";
  const start = c.executeCommand(sessionID, "flow 示例");
  const build = c.executeFlowAdvanceTool(sessionID);
  const user = text => ({ role: "user", content: [{ type: "text", text }] });
  const raw = [
    user(start.promptText),
    { role: "assistant", content: [{ type: "tool-call", toolName: "ea_flow_advance" }] },
    { role: "tool", content: [{ type: "tool-result", toolName: "ea_flow_advance", output: build.text }] },
    user("继续"),
  ];
  const render = messages => {
    const event = { sessionID, messages: structuredClone(messages), system: [] };
    c.handleContextHook(event);
    for (const message of event.messages) assert.ok(Array.isArray(message.content), message.role);
    return event.messages;
  };
  assert.deepEqual(render(raw), raw);
  c.setSessionPruneState(sessionID, { pruneUpToTurn: 1 });
  const pruned = render(raw);
  assert.equal(pruned.filter(m => m.content.some(p => p.text?.includes('phase="build"'))).length, 1);
  assert.match(pruned[0].content[0].text, /^示例\n\n\[ea-flow: r1 design\]$/);
  assert.equal(JSON.stringify(pruned).split("示例").length - 1, 1);
  assert.match(pruned.at(-2).content[0].text, /本阶段指引/);
  assert.deepEqual(pruned.at(-1), raw.at(-1));
  const checkpoint = [user("<conversation-checkpoint>summary</conversation-checkpoint>"), raw.at(-1)];
  const restored = render(checkpoint);
  assert.match(restored[1].content[0].text, /phase="build"/);
  assert.match(restored[1].content[0].text, /示例/);
  assert.deepEqual(render([...checkpoint, { role: "tool", content: [{ type: "tool-result", output: "next" }] }]).slice(0, restored.length), restored);
  assert.deepEqual(render(restored), restored);
  const audit = c.executeCommand(sessionID, "next");
  assert.doesNotMatch(audit.promptText, /示例/);
  const afterAdvance = render([...checkpoint, user(audit.promptText)]);
  assert.deepEqual(afterAdvance[1], user("示例"));
  assert.equal(JSON.stringify(afterAdvance).split("示例").length - 1, 1);
  c.executeCommand(sessionID, "flow stop");
  assert.deepEqual(render(checkpoint), checkpoint);
});

test("flow kickoff keeps the multiline goal once before phase guidance in both languages", () => {
  const goal = "排查移动端图片缩放。\n\n优化左右滑动手势。";
  for (const language of ["zh-CN", "en"]) {
    const c = new EfficiencyCoordinator({ language });
    const { promptText } = c.executeCommand("owner", `flow --auto ${goal}`);
    assert.ok(promptText.startsWith(`${goal}\n\n<ea-flow`));
    assert.equal(promptText.split(goal).length - 1, 1);
    assert.equal(c.executeFlowAdvanceTool("owner").snapshot.goal, goal);
  }
});

test("dynamic profiles and flow never fall back to system even with system guard routing", () => {
  const coordinator = new EfficiencyCoordinator({ injectionTarget: INJECTION_TARGETS.SYSTEM });
  coordinator.executeCommand("owner", "sprint");
  const start = coordinator.executeCommand("owner", "flow private-goal");
  const ctx = { sessionID: "owner", system: [], messages: [{ role: "user", content: "go" }] };
  coordinator.handleContextHook(ctx);
  assert.match(start.promptText, /^private-goal\n\n<ea-flow/);
  assert.equal(ctx.messages[0].content, "go");
  assert.doesNotMatch(JSON.stringify(ctx.system), /ea-profile|ea-flow|private-goal/);
  const missing = { sessionID: "owner", system: [] };
  coordinator.handleContextHook(missing);
  assert.equal(missing.system.length, 1);
  assert.deepEqual(missing.system, ctx.system);
});

test("supports SPIKE paradigm experiment bypass with budget pacing", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-spike-"));
  try {
    const coordinator = new EfficiencyCoordinator({
      enableBaseline: true,
      projectDir: tmpDir,
      spikeBudgetSteps: 4,
      cooldownSteps: 2,
    });
    coordinator.handleEvent({ type: "session.created", data: { sessionID: "ses_lead" } });
    coordinator.handlePromptHook({ sessionID: "ses_lead", prompt: { text: "/effective-agents flow New UI" } });

    // Launch SPIKE with hypothesis & quantifiable win metric
    const spikeRes = coordinator.executeCommand("ses_lead", "spike Replace REST polling with SSE | Latency < 100ms");
    assert.equal(spikeRes.action, "flow-spike");
    assert.equal(coordinator.sessions.get("ses_lead").flow.phase, FLOW_PHASES.SPIKE);
    assert.match(spikeRes.promptText, /SPIKE/);
    assert.match(spikeRes.promptText, /Replace REST polling with SSE/);
    assert.match(spikeRes.promptText, /Latency < 100ms/);

    // Read-only experiments need no write deadline, but the overall budget still matters.
    feed(coordinator, makeStepEvents({ sessionID: "ses_lead", messageID: "sk1", input: 10000, output: 2500, tools: [{ name: "read", input: { path: "a.js" } }] }));
    assert.equal(coordinator.handleContextHook({ sessionID: "ses_lead", system: [], messages: [] }), null);
    feed(coordinator, makeStepEvents({ sessionID: "ses_lead", messageID: "sk2", input: 13000, output: 2500, tools: [{ name: "read", input: { path: "b.js" } }] }));
    assert.equal(coordinator.handleContextHook({ sessionID: "ses_lead", system: [], messages: [] }), null);
    for (const n of [3, 4]) {
      feed(coordinator, makeStepEvents({ sessionID: "ses_lead", messageID: `sk${n}`, input: 13000 + 3000 * n, output: 2500, tools: [{ name: "read", input: { path: `${n}.js` } }] }));
    }
    const alert = coordinator.handleContextHook({ sessionID: "ses_lead", system: [], messages: [] });
    assert.match(alert, /spike_budget_reached\(4\/4\)/);
    assert.doesNotMatch(alert, /independent writes/);

    // Concluding SPIKE via flow next starts next DESIGN round
    coordinator.handlePromptHook({ sessionID: "ses_lead", prompt: { text: "/effective-agents flow next" } });
    assert.equal(coordinator.sessions.get("ses_lead").flow.phase, FLOW_PHASES.DESIGN);
    assert.equal(coordinator.sessions.get("ses_lead").flow.round, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("registers native /ea-* commands via ctx.command.transform, uses synthetic zero-model receipts, and auto-parses audit.md", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-cmd-"));
  try {
    const registeredCommands = [];
    const submittedPrompts = [];
    const syntheticReceipts = [];
    const hooks = {};
    const fakeCtx = {
      location: { directory: tmpDir, workspaceID: "ws-cmd" },
      options: { projectDir: tmpDir, telemetryLogPath: null },
      event: { subscribe: () => (async function* () {})() },
      session: {
        hook: async (name, fn) => {
          hooks[name] = fn;
          return { dispose() {} };
        },
        prompt: async (input) => {
          submittedPrompts.push(input);
        },
        synthetic: async (input) => {
          syntheticReceipts.push(input);
        },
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
      const names = registeredCommands.map((c) => c.name);
      assert.deepEqual(names, [
        "ea",
        "ea-agents",
        "ea-send",
        "ea-prune",
        "ea-sprint",
        "ea-team",
        "ea-standard",
        "ea-flow",
        "ea-next",
        "ea-audit",
        "ea-spike",
        "ea-mode",
        "ea-hud",
        "ea-dashboard",
      ]);
      const cmdByName = (name) => registeredCommands.find((c) => c.name === name);

      // `/ea-sprint Fix billing` switches profile and forwards clean task (no robotic wrapper)
      await cmdByName("ea-sprint").execute({
        sessionID: "ses_cmd",
        prompt: { text: "Fix billing" },
        delivery: "steer",
      });
      assert.equal(submittedPrompts.length, 1);
      assert.equal(submittedPrompts[0].text, "Fix billing");
      const ctxAfterSprint = { sessionID: "ses_cmd", system: [], messages: [] };
      hooks.context(ctxAfterSprint);
      assert.equal(ctxAfterSprint.system.length, 1);
      assert.match(ctxAfterSprint.messages[0].content[0].text, /Sprint Mode/);

      // `/ea-sprint` without task uses zero-model synthetic receipt
      await cmdByName("ea-sprint").execute({
        sessionID: "ses_cmd",
        prompt: { text: "" },
        delivery: "steer",
      });
      assert.equal(submittedPrompts.length, 1);
      assert.equal(syntheticReceipts.length, 1);
      assert.equal(syntheticReceipts[0].resume, false);

      // `/ea help` returns cheat sheet via synthetic receipt
      await cmdByName("ea").execute({
        sessionID: "ses_cmd",
        prompt: { text: "help" },
        delivery: "steer",
      });
      assert.match(syntheticReceipts[syntheticReceipts.length - 1].text, /\/ea-sprint/);

      // Auto-parse Audit Summary from this session’s report on `/ea-next` in TRIAGE
      // `/ea-flow <goal>` and `/ea-next` dispatch directly as prompts (no extra user turn needed)
      await cmdByName("ea-flow").execute({ sessionID: "ses_cmd", prompt: { text: "Ship v2" }, delivery: "steer" });
      assert.equal(submittedPrompts.length, 2);
      assert.match(submittedPrompts[1].text, /^Ship v2[\s\S]*phase="design"/);
      await cmdByName("ea-next").execute({ sessionID: "ses_cmd", prompt: { text: "" }, delivery: "steer" });
      await cmdByName("ea-next").execute({ sessionID: "ses_cmd", prompt: { text: "" }, delivery: "steer" });
      await cmdByName("ea-next").execute({ sessionID: "ses_cmd", prompt: { text: "" }, delivery: "steer" });
      fs.writeFileSync(
        path.join(tmpDir, submittedPrompts[3].text.match(/\.ea\/sessions\/[^\s`]+\/audit\.md/)[0]),
        "Audit Summary: P0=0, P1=0, P2=2\n\nAll core checks passed.\n",
        "utf8",
      );
      await cmdByName("ea-next").execute({ sessionID: "ses_cmd", prompt: { text: "" }, delivery: "steer" });
      assert.equal(submittedPrompts.length, 6);
      assert.match(submittedPrompts[5].text, /SHIP/);
      assert.match(submittedPrompts[5].text, /已自动读取盲评报告计数/);
      // Final `/ea-next` on SHIP completes the workflow via zero-model synthetic receipt
      await cmdByName("ea-next").execute({ sessionID: "ses_cmd", prompt: { text: "" }, delivery: "steer" });
      assert.equal(submittedPrompts.length, 6);
      assert.match(syntheticReceipts.at(-1).text, /工作流完成 · 共 1 轮 · 阻断问题 0/);
    } finally {
      await cleanup();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("registers ea_flow_advance tool with gates/auto/manual policies, subagent guard, and cross-phase auto-prune", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-flow-gates-"));
  try {
    const registeredTools = [];
    const registeredCommands = [];
    const submittedPrompts = [];
    const syntheticReceipts = [];
    const storageMap = new Map();
    const hooks = {};
    let eventPush = null;
    const eventQueue = [];
    const fakeCtx = {
      location: { directory: tmpDir, workspaceID: "ws-gates" },
      options: { projectDir: tmpDir, telemetryLogPath: null, flowMaxAutoRounds: 2, flowAutoPrune: true },
      storage: {
        scan: async () => ({ entries: [] }),
        set: async (k, v) => storageMap.set(k, v),
        remove: async (k) => storageMap.delete(k),
      },
      event: {
        subscribe: () => ({
          [Symbol.asyncIterator]() {
            return {
              next: () =>
                eventQueue.length > 0
                  ? Promise.resolve({ value: eventQueue.shift(), done: false })
                  : new Promise((resolve) => {
                      eventPush = resolve;
                    }),
            };
          },
        }),
      },
      session: {
        hook: async (name, fn) => {
          hooks[name] = fn;
          return { dispose() {} };
        },
        prompt: async (input) => {
          submittedPrompts.push(input);
        },
        synthetic: async (input) => {
          syntheticReceipts.push(input);
        },
      },
      command: {
        transform: async (cb) => {
          cb({ add: (def) => registeredCommands.push(def) });
          return { dispose() {} };
        },
      },
      tool: {
        transform: async (cb) => {
          cb({ add: (def) => registeredTools.push(def) });
          return { dispose() {} };
        },
      },
    };

    const cleanup = await plugin.setup(fakeCtx);
    try {
      const advanceTool = registeredTools.find((t) => t.name === "ea_flow_advance");
      assert.ok(advanceTool, "ea_flow_advance tool should be registered");
      // Tool schema must stay neutral and never leak specific phase names into non-flow sessions
      assert.doesNotMatch(advanceTool.description, /DESIGN|BUILD|BLIND_AUDIT|TRIAGE|SPIKE|SHIP/);
      const cmdByName = (name) => registeredCommands.find((c) => c.name === name);

      // Mark ses_sub as a child subagent via session.created
      if (eventPush) {
        eventPush({ value: { type: "session.created", location: fakeCtx.location, data: { sessionID: "ses_sub", parentID: "ses_lead" } }, done: false });
        eventPush = null;
      } else {
        eventQueue.push({ type: "session.created", location: fakeCtx.location, data: { sessionID: "ses_sub", parentID: "ses_lead" } });
      }
      await new Promise((r) => setTimeout(r, 10));

      // Start flow in opt-in `gates` mode -> dispatches prompt directly
      await cmdByName("ea-flow").execute({ sessionID: "ses_lead", prompt: { text: "--gates Build billing" }, delivery: "steer" });
      assert.equal(submittedPrompts.length, 1);
      assert.match(submittedPrompts[0].text, /^Build billing[\s\S]*phase="design"/);
      assert.match(syntheticReceipts.at(-1).text, /工作流已启动 · 半自动 · 第 1 轮 · 开始设计/);

      // Unrelated lead session in the same project must NOT receive <ea-flow> or advance the flow
      const unrelatedCtx = { sessionID: "ses_other", system: [], messages: [] };
      hooks.context(unrelatedCtx);
      assert.equal(unrelatedCtx.system.length, 1);
      assert.doesNotMatch(unrelatedCtx.system[0].text, /DESIGN|ea-flow/);
      assert.equal(unrelatedCtx.messages.length, 0);
      const otherDenied = await advanceTool.execute({ summary: "unrelated" }, { sessionID: "ses_other" });
      assert.match(otherDenied.content, /当前会话未开启交付流/);

      // Ordinary context calls never append a second copy of the phase instructions.
      const messages = [{ role: "user", content: submittedPrompts[0].text }];
      hooks.context({ sessionID: "ses_lead", system: [], messages });
      assert.deepEqual(messages, [{ role: "user", content: submittedPrompts[0].text }]);

      // DESIGN is a human gate in `gates` mode -> ea_flow_advance must refuse
      const blockedDesign = await advanceTool.execute({ summary: "Spec done" }, { sessionID: "ses_lead" });
      assert.match(blockedDesign.content, /人工决策闸口/);
      assert.match(blockedDesign.content, /DESIGN/);

      // Human advances DESIGN -> BUILD with custom note, triggering cross-phase auto-prune
      await cmdByName("ea-next").execute({ sessionID: "ses_lead", prompt: { text: "Use SQLite" }, delivery: "steer" });
      assert.equal(submittedPrompts.length, 2);
      assert.match(submittedPrompts[1].text, /BUILD/);
      assert.match(submittedPrompts[1].text, /Use SQLite/);
      assert.ok(storageMap.has("prune:ses_lead"));

      // Subagent cannot call ea_flow_advance
      const subDenied = await advanceTool.execute({ summary: "sub" }, { sessionID: "ses_sub" });
      assert.match(subDenied.content, /子会话无权/);

      // BUILD -> BLIND_AUDIT -> TRIAGE auto-advance cleanly in `gates` mode
      const toAudit = await advanceTool.execute({ summary: "Build + tests green" }, { sessionID: "ses_lead" });
      assert.match(toAudit.content, /BUILD → BLIND-AUDIT/);
      assert.match(syntheticReceipts.at(-1).text, /开发 → 盲评/);
      assert.equal(syntheticReceipts.at(-1).resume, false);
      assert.match(toAudit.content, /<ea-flow round="1" phase="blind-audit">/);

      const toTriage = await advanceTool.execute({ summary: "Audit done", p0: 0, p1: 1, p2: 2 }, { sessionID: "ses_lead" });
      assert.match(toTriage.content, /BLIND-AUDIT → TRIAGE/);
      assert.match(syntheticReceipts.at(-1).text, /盲评 → 决策 · P0: 0 · P1: 1 · P2: 2/);
      assert.match(toTriage.content, /Human Decision Gate/);

      // TRIAGE is a human gate in `gates` mode -> ea_flow_advance must refuse
      const blockedTriage = await advanceTool.execute({ summary: "Ready to reloop" }, { sessionID: "ses_lead" });
      assert.match(blockedTriage.content, /人工决策闸口/);
      assert.match(blockedTriage.content, /TRIAGE/);

      // Switch to `auto` mode -> minor blocker (P0=0, P1=1) defaults to same-round BUILD (skip re-audit -> SHIP)
      await cmdByName("ea-flow").execute({ sessionID: "ses_lead", prompt: { text: "mode auto" }, delivery: "steer" });
      assert.match(syntheticReceipts.at(-1).text, /半自动 → 全自动.*最多 2 轮/);
      const minorFix = await advanceTool.execute({ summary: "Fix 1 P1 locally" }, { sessionID: "ses_lead" });
      assert.match(minorFix.content, /Round 1 · TRIAGE → BUILD/);
      assert.match(syntheticReceipts.at(-1).text, /1 个问题 · 第 1 轮同轮修复（修完直发）/);

      // Same-round minor fix BUILD with auditScope=none advances directly to SHIP
      const minorShip = await advanceTool.execute({ summary: "Minor P1 fixed & verified" }, { sessionID: "ses_lead" });
      assert.match(minorShip.content, /Round 1 · BUILD → SHIP/);

      // Start a fresh flow to test severe blockers (P0>=2 -> default next-round DESIGN + maxAutoRounds cap)
      await cmdByName("ea-flow").execute({ sessionID: "ses_lead", prompt: { text: "--auto Rebuild auth" }, delivery: "steer" });
      await advanceTool.execute({ summary: "R1 design" }, { sessionID: "ses_lead" });
      await advanceTool.execute({ summary: "R1 build" }, { sessionID: "ses_lead" });
      await advanceTool.execute({ summary: "R1 audit", p0: 2, p1: 0 }, { sessionID: "ses_lead" });
      const severeReloop = await advanceTool.execute({ summary: "Severe P0s -> redesign" }, { sessionID: "ses_lead" });
      assert.match(severeReloop.content, /Round 2 · TRIAGE → DESIGN/);
      assert.match(syntheticReceipts.at(-1).text, /2 个阻断问题 · 进入第 2 轮设计/);

      // In Round 2 (== flowMaxAutoRounds), DESIGN -> BUILD -> targeted BLIND_AUDIT -> TRIAGE
      await advanceTool.execute({ summary: "R2 design" }, { sessionID: "ses_lead" });
      const toTargeted = await advanceTool.execute({ summary: "R2 build" }, { sessionID: "ses_lead" });
      assert.match(toTargeted.content, /Targeted Re-Audit Scope/);
      await advanceTool.execute({ summary: "R2 audit", p0: 2, p1: 0 }, { sessionID: "ses_lead" });
      // Reaching maxAutoRounds with severe blockers must stop for human intervention
      const capped = await advanceTool.execute({ summary: "Still failing" }, { sessionID: "ses_lead" });
      assert.match(capped.content, /自动回流轮次上限/);
      assert.match(syntheticReceipts.at(-1).text, /已达 2 轮上限 · 仍有 2 个阻断问题/);

      // Switch to `manual` mode -> blocks all agent advances
      await cmdByName("ea-flow").execute({ sessionID: "ses_lead", prompt: { text: "mode manual" }, delivery: "steer" });
      const manualBlocked = await advanceTool.execute({ summary: "Try" }, { sessionID: "ses_lead" });
      assert.match(manualBlocked.content, /mode=manual/);
    } finally {
      await cleanup();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("detects conservative-batching when 5 consecutive steps lack output/deltaIn/tool peaks and resets on peak", () => {
  const coordinator = new EfficiencyCoordinator({ telemetryLogPath: null });
  const sid = "ses_conservative";
  const makeThreeTools = (prefix) => [
    { name: "read", input: { path: `${prefix}1.js` } },
    { name: "read", input: { path: `${prefix}2.js` } },
    { name: "read", input: { path: `${prefix}3.js` } },
  ];

  // 4 small-batch steps (3 tools, out=1500 < 5k, deltaIn=2000 < 8k): below 5-step window -> no intervention
  let totIn = 10000;
  for (let i = 1; i <= 4; i += 1) {
    totIn += 2000;
    feed(coordinator, makeStepEvents({ sessionID: sid, messageID: `cb${i}`, input: totIn, output: 1500, tools: makeThreeTools(`a${i}_`) }));
    assert.equal(coordinator.handleContextHook({ sessionID: sid, system: [], messages: [] }), null);
  }

  // 5th consecutive small-batch step -> triggers L1 conservative-batching even though each step had 3 tools
  totIn += 2000;
  feed(coordinator, makeStepEvents({ sessionID: sid, messageID: "cb5", input: totIn, output: 1500, tools: makeThreeTools("a5_") }));
  const fired = coordinator.handleContextHook({ sessionID: sid, system: [], messages: [] });
  assert.ok(fired);
  assert.match(fired, /pattern="conservative-batching"/);
  assert.match(fired, /level="1"/);

  // A high-throughput peak step (output >= 5000, deltaIn >= 8000, or tools >= 6) resets the macro streak
  const sidPeak = "ses_peak";
  let peakIn = 10000;
  for (let i = 1; i <= 3; i += 1) {
    peakIn += 2000;
    feed(coordinator, makeStepEvents({ sessionID: sidPeak, messageID: `pk${i}`, input: peakIn, output: 1500, tools: makeThreeTools(`p${i}_`) }));
  }
  // Step 4 hits output >= 5000 peak -> resets streak to 0
  peakIn += 2000;
  feed(coordinator, makeStepEvents({ sessionID: sidPeak, messageID: "pk4", input: peakIn, output: 5200, tools: makeThreeTools("p4_") }));
  // Next 4 small steps (streak 1..4) stay clean
  for (let i = 5; i <= 8; i += 1) {
    peakIn += 2000;
    feed(coordinator, makeStepEvents({ sessionID: sidPeak, messageID: `pk${i}`, input: peakIn, output: 1500, tools: makeThreeTools(`p${i}_`) }));
    assert.equal(coordinator.handleContextHook({ sessionID: sidPeak, system: [], messages: [] }), null);
  }
});

test("enforced guard reminder persists into session history via synthetic(resume:false) and honors 12-step default cooldown", async () => {
  const persisted = [];
  const hooks = {};
  let eventPush = null;
  const eventQueue = [];
  const fakeCtx = {
    location: { directory: "/tmp/ea-persist-guard", workspaceID: "ws-pg" },
    options: { telemetryLogPath: null },
    event: {
      subscribe: () => ({
        [Symbol.asyncIterator]() {
          return {
            next() {
              if (eventQueue.length > 0) return Promise.resolve({ value: eventQueue.shift(), done: false });
              return new Promise((resolve) => { eventPush = resolve; });
            },
          };
        },
      }),
    },
    session: {
      hook: async (name, fn) => { hooks[name] = fn; return { dispose() {} }; },
      synthetic: async (input) => { persisted.push(input); },
    },
  };
  const cleanup = await plugin.setup(fakeCtx);
  try {
    const emit = (ev) => {
      const full = { ...ev, location: fakeCtx.location };
      if (eventPush) { eventPush({ value: full, done: false }); eventPush = null; }
      else eventQueue.push(full);
    };
    const pushLow = (id, totIn) => {
      for (const ev of makeStepEvents({
        sessionID: "ses_pg",
        messageID: id,
        input: totIn,
        output: 200,
        tools: [{ name: "read", input: { path: `${id}.js` } }],
      })) {
        emit(ev);
      }
    };
    pushLow("m1", 10000);
    pushLow("m2", 10500);
    pushLow("m3", 11000);
    await new Promise((r) => setTimeout(r, 15));

    const ctxEv = { sessionID: "ses_pg", system: [], messages: [{ role: "user", content: "hi" }] };
    hooks.context(ctxEv);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].resume, false);
    assert.equal(persisted[0].metadata?.action, "guard-intervention");
    assert.match(persisted[0].text, /serial-exploration/);

    // Next 2 low steps stay suppressed during the 12-step default cooldown (same L1 level)
    pushLow("m4", 11500);
    hooks.context({ sessionID: "ses_pg", system: [], messages: [{ role: "user", content: "hi" }] });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(persisted.length, 1);
  } finally {
    await cleanup();
  }
});

test("retry-loop caps cooldown at 3 steps even when default cooldownSteps is 12", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, cooldownSteps: 12 });
  const failStep = (id, inp) =>
    makeStepEvents({
      messageID: id,
      input: inp,
      output: 500,
      tools: [{ callID: `c_${id}`, name: "edit", input: { path: "sdk/docs/design.md" } }],
      failedTools: [{ callID: `c_${id}` }],
    });
  feed(coordinator, failStep("f1", 10000));
  feed(coordinator, failStep("f2", 10800));
  const first = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [{ role: "user", content: "go" }] });
  assert.match(first, /pattern="retry-loop"/);
  assert.match(first, /switch to `shell`/);
  assert.equal(coordinator.sessions.get("ses_1").cooldownRemaining, 3);
});
