import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ANTI_PATTERNS,
  EfficiencyCoordinator,
  INJECTION_TARGETS,
  PLUGIN_ID,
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

test("injects static KV-cache-friendly baseline into system prompt when enabled (idempotent)", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: true, enableRuntimeGuard: false });
  const ctx = { sessionID: "ses_1", system: [], messages: [] };
  assert.equal(coordinator.handleContextHook(ctx), null);
  assert.equal(coordinator.handleContextHook(ctx), null);
  assert.equal(ctx.system.length, 1);
  assert.match(ctx.system[0].text, /Effective Execution Baseline/);
  assert.match(ctx.system[0].text, /批（Batch）/);
  assert.match(ctx.system[0].text, /落盘脚本/);
  assert.match(ctx.system[0].text, /面向对象与面向领域/);
  assert.match(ctx.system[0].text, /不造轮子/);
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

test("classifies mixed edit/shell micro-steps as micro-patching", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false });
  feed(coordinator, makeStepEvents({ messageID: "m0", input: 9500, output: 300, tools: [{ name: "read", input: { path: "src/a.js" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m1", input: 10000, output: 300, tools: [{ name: "edit", input: { path: "src/a.js" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m2", input: 10300, output: 300, tools: [{ name: "shell", input: { command: "npm test" } }] }));

  const injected = coordinator.handleContextHook({ sessionID: "ses_1", system: [], messages: [] });
  assert.ok(injected);
  assert.match(injected, /pattern="micro-patching"/);
  assert.match(injected, /未来约 10 步/);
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
    assert.equal(records.length, 4);
    assert.equal(records[3].kind, "intervention.shadow");
    assert.equal(records[3].pattern, ANTI_PATTERNS.SERIAL_EXPLORATION);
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

test("exempts failure-free compound batch tools (browser_batch, execute) while still flagging failed calls", () => {
  const coordinator = new EfficiencyCoordinator({ enableBaseline: false, consecutiveThreshold: 2 });
  feed(coordinator, makeStepEvents({ messageID: "m0", input: 9500, output: 200, tools: [{ name: "shell", input: { command: "ls" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m1", input: 9900, output: 200, tools: [{ name: "shell", input: { command: "pwd" } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m2", input: 10300, output: 180, tools: [{ name: "browser_batch", input: { actions: [] } }] }));
  feed(coordinator, makeStepEvents({ messageID: "m3", input: 10700, output: 200, tools: [{ name: "execute", input: { code: "return 1" } }] }));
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
