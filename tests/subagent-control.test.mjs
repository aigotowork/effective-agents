import assert from "node:assert/strict";
import test from "node:test";
import {
  SubagentRegistry,
  parseCommandWithTargets,
  parseLeadingTargets,
  plugin,
} from "../src/index.js";

test("parseLeadingTargets extracts leading #targets and preserves # tokens in message body", () => {
  assert.deepEqual(parseLeadingTargets("#1 #2 请联系 #3 确认接口"), {
    targets: ["#1", "#2"],
    rest: "请联系 #3 确认接口",
  });
  assert.deepEqual(parseLeadingTargets("#1 -- #heading 保持原样"), {
    targets: ["#1"],
    rest: "#heading 保持原样",
  });
  assert.deepEqual(parseLeadingTargets("enforce"), {
    targets: [],
    rest: "enforce",
  });
  assert.deepEqual(parseCommandWithTargets("mode #1 #all enforce"), {
    subcommand: "mode",
    targets: ["#1", "#all"],
    rest: "enforce",
  });
  assert.deepEqual(parseCommandWithTargets("#1 #2"), {
    subcommand: "",
    targets: ["#1", "#2"],
    rest: "",
  });
});

test("SubagentRegistry keeps permanent indices, deduplicates targets, and disambiguates duplicate aliases", () => {
  const reg = new SubagentRegistry();
  reg.registerSession({ sessionID: "ses_c1", parentID: "ses_lead", agent: "explore", title: "Auth scan", status: "running" });
  reg.registerSession({ sessionID: "ses_c2", parentID: "ses_lead", agent: "general", title: "Frontend UI", status: "idle" });
  reg.registerSession({ sessionID: "ses_c3", parentID: "ses_lead", agent: "general", title: "Backend API", status: "running" });

  // Delete #2 and add a new child -> new child must get #4, never reuse #2
  reg.markDeleted("ses_c2");
  reg.registerSession({ sessionID: "ses_c4", parentID: "ses_lead", agent: "reviewer", title: "PR audit", status: "idle" });

  const list = reg.listChildren("ses_lead");
  assert.deepEqual(
    list.map((c) => [c.index, c.sessionID, c.status]),
    [
      [1, "ses_c1", "running"],
      [3, "ses_c3", "running"],
      [4, "ses_c4", "idle"],
    ],
  );

  // Deduplicate #1 and #explore
  const dedup = reg.resolveTargets("ses_lead", ["#1", "#explore", "#4"]);
  assert.equal(dedup.ok, true);
  assert.deepEqual(
    dedup.targets.map((t) => t.sessionID),
    ["ses_c1", "ses_c4"],
  );

  // #running and #idle
  const running = reg.resolveTargets("ses_lead", ["#running"]);
  assert.equal(running.ok, true);
  assert.deepEqual(running.targets.map((t) => t.sessionID), ["ses_c1", "ses_c3"]);

  const idle = reg.resolveTargets("ses_lead", ["#idle"]);
  assert.equal(idle.ok, true);
  assert.deepEqual(idle.targets.map((t) => t.sessionID), ["ses_c4"]);

  // Deleted #2 fails fast
  const missing = reg.resolveTargets("ses_lead", ["#1", "#2"]);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /#2/);

  // Duplicate alias disambiguation
  reg.registerSession({ sessionID: "ses_c5", parentID: "ses_lead", agent: "general", title: "Worker 2", status: "idle" });
  const ambig = reg.resolveTargets("ses_lead", ["#general"]);
  assert.equal(ambig.ok, false);
  assert.match(ambig.error, /#3/);
  assert.match(ambig.error, /#5/);

  // #parent from child session
  const parentRes = reg.resolveTargets("ses_c1", ["#parent"]);
  assert.equal(parentRes.ok, true);
  assert.deepEqual(parentRes.targets.map((t) => t.sessionID), ["ses_lead"]);
});

test("plugin end-to-end: /ea-agents, /ea-send #1 #2 (steer), targeted /ea-mode & /ea-sprint, lead-only guard", async () => {
  const commands = new Map();
  const prompts = [];
  const synthetics = [];
  const storageMap = new Map();
  let contextHook = null;

  const mockCtx = {
    location: { directory: `/tmp/ea-subagent-test-${Date.now()}` },
    options: { telemetryLogPath: null },
    storage: {
      async scan() { return { entries: [] }; },
      async set(k, v) { storageMap.set(k, v); },
      async remove(k) { storageMap.delete(k); },
    },
    event: {
      subscribe() {
        return {
          async *[Symbol.asyncIterator]() {
            // idle mock stream
          },
        };
      },
    },
    session: {
      async hook(name, fn) {
        if (name === "context") contextHook = fn;
        return { dispose() {} };
      },
      async list({ parentID }) {
        if (parentID !== "ses_lead") return { items: [] };
        return {
          items: [
            { id: "ses_fe", parentID: "ses_lead", agent: "frontend", title: "Login page", time: { created: 100, updated: 200, busy: 200, idle: 150 } },
            { id: "ses_be", parentID: "ses_lead", agent: "backend", title: "Auth API", time: { created: 110, updated: 190, busy: 150, idle: 190 } },
          ],
        };
      },
      async prompt(payload) {
        prompts.push(payload);
      },
      async synthetic(payload) {
        synthetics.push(payload);
      },
    },
    command: {
      async transform(cb) {
        cb({
          add(def) {
            commands.set(def.name, def);
          },
        });
        return { dispose() {} };
      },
    },
  };

  const cleanup = await plugin.setup(mockCtx);
  try {
    assert.ok(commands.has("ea-agents"));
    assert.ok(commands.has("ea-send"));

    // 1. /ea-agents hydrates from ctx.session.list
    await commands.get("ea-agents").execute({ sessionID: "ses_lead", prompt: { text: "" }, delivery: "steer" });
    const agentsReceipt = synthetics.at(-1);
    assert.match(agentsReceipt.text, /#1\s+#frontend.*运行中.*Login page/);
    assert.match(agentsReceipt.text, /#2\s+#backend.*空闲.*Auth API/);

    // 2. /ea-send #1 #backend delivers steer prompt to both without triggering lead model turn
    await commands.get("ea-send").execute({
      sessionID: "ses_lead",
      prompt: { text: "#1 #backend 统一使用 userId 字段" },
      delivery: "steer",
    });
    assert.equal(prompts.length, 2);
    assert.deepEqual(
      prompts.map((p) => [p.sessionID, p.delivery, p.text]),
      [
        ["ses_fe", "steer", "统一使用 userId 字段"],
        ["ses_be", "steer", "统一使用 userId 字段"],
      ],
    );
    assert.match(synthetics.at(-1).text, /消息已投递 2\/2/);

    // 3. Invalid target aborts send before any prompt is delivered
    prompts.length = 0;
    await commands.get("ea-send").execute({
      sessionID: "ses_lead",
      prompt: { text: "#1 #99 不应该发出" },
      delivery: "steer",
    });
    assert.equal(prompts.length, 0);
    assert.match(synthetics.at(-1).text, /未找到目标 #99/);

    // 4. Targeted /ea-mode #all shadow + /ea-sprint #1 <task>
    await commands.get("ea-mode").execute({
      sessionID: "ses_lead",
      prompt: { text: "#all shadow" },
      delivery: "steer",
    });
    assert.match(synthetics.at(-1).text, /已对 2\/2 个目标执行 \/ea-mode/);

    await commands.get("ea-sprint").execute({
      sessionID: "ses_lead",
      prompt: { text: "#1 先修复移动端样式" },
      delivery: "steer",
    });
    assert.equal(prompts.length, 1);
    assert.deepEqual(prompts[0], { sessionID: "ses_fe", text: "先修复移动端样式", delivery: "steer" });
    assert.match(synthetics.at(-1).text, /已 steer 派发任务/);

    // Verify #1 actually got sprint profile & shadow mode
    await commands.get("ea").execute({
      sessionID: "ses_lead",
      prompt: { text: "#1" },
      delivery: "steer",
    });
    assert.match(synthetics.at(-1).text, /mode=shadow, profile=sprint/);

    // 5. Lead-only command rejects #target
    await commands.get("ea-flow").execute({
      sessionID: "ses_lead",
      prompt: { text: "#1 status" },
      delivery: "steer",
    });
    assert.match(synthetics.at(-1).text, /仅允许在主控会话执行/);
    assert.ok(contextHook);
  } finally {
    await cleanup();
  }
});
