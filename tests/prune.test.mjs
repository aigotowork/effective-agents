import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeSessionContext,
  formatFootprint,
  pruneHookMessages,
  segmentHookMessages,
} from "../src/domain/ContextPruner.js";
import { EfficiencyCoordinator } from "../src/runtime/EfficiencyCoordinator.js";
import plugin from "../src/server.js";

function makeHookTurn(idx, { editedFiles = [], extraReads = 2, finalText = `Turn ${idx} done.`, includeReasoning = true } = {}) {
  const msgs = [{ role: "user", content: `User request ${idx}` }];
  const toolCalls = [];
  const toolResults = [];
  for (let r = 0; r < extraReads; r += 1) {
    const callId = `t${idx}_r${r}`;
    toolCalls.push({
      type: "tool-call",
      toolCallId: callId,
      toolName: "read",
      input: { path: `src/file_${idx}_${r}.js` },
    });
    toolResults.push({
      type: "tool-result",
      toolCallId: callId,
      toolName: "read",
      output: "x".repeat(1200),
    });
  }
  for (let e = 0; e < editedFiles.length; e += 1) {
    const callId = `t${idx}_e${e}`;
    toolCalls.push({
      type: "tool-call",
      toolCallId: callId,
      toolName: "edit",
      input: { path: editedFiles[e], oldString: "a", newString: "b" },
    });
    toolResults.push({
      type: "tool-result",
      toolCallId: callId,
      toolName: "edit",
      output: `Edited ${editedFiles[e]}`,
    });
  }
  if (toolCalls.length > 0) {
    msgs.push({
      role: "assistant",
      content: [
        ...(includeReasoning ? [{ type: "reasoning", text: `Thinking for turn ${idx}...` }] : []),
        ...toolCalls,
      ],
    });
    msgs.push({ role: "tool", content: toolResults });
  }
  if (finalText !== null) {
    msgs.push({
      role: "assistant",
      content: [{ type: "text", text: finalText }],
    });
  }
  return msgs;
}

function makeSessionContextTurn(idx, { editedFiles = [], extraReads = 2, finalText = `Turn ${idx} done.` } = {}) {
  const parts = [];
  for (let r = 0; r < extraReads; r += 1) {
    parts.push({
      type: "tool",
      id: `tc_${idx}_r${r}`,
      name: "read",
      state: { status: "completed", input: { path: `src/file_${idx}_${r}.js` }, content: "x".repeat(1200) },
    });
  }
  for (let e = 0; e < editedFiles.length; e += 1) {
    parts.push({
      type: "tool",
      id: `tc_${idx}_e${e}`,
      name: "edit",
      state: { status: "completed", input: { path: editedFiles[e] }, content: "Edited" },
    });
  }
  const out = [{ type: "user", id: `u_${idx}`, text: `User request ${idx}` }];
  if (parts.length > 0) {
    out.push({ type: "assistant", id: `a_${idx}_tools`, content: parts });
  }
  if (finalText !== null) {
    out.push({ type: "assistant", id: `a_${idx}_final`, content: [{ type: "text", text: finalText }] });
  }
  return out;
}

test("pruneHookMessages compresses turns <= watermark with 1-line footprint and keeps later turns intact", () => {
  const messages = [
    ...makeHookTurn(1, { editedFiles: ["src/auth.js", "tests/auth.test.mjs"] }),
    ...makeHookTurn(2, { editedFiles: [], extraReads: 3 }),
    ...makeHookTurn(3, { editedFiles: ["src/api.js"], extraReads: 1 }),
    ...makeHookTurn(4, { editedFiles: ["src/ui.js"], extraReads: 2 }),
  ];

  const res = pruneHookMessages(messages, { pruneUpToTurn: 3 }, { language: "zh-CN" });
  assert.equal(res.stats.totalRealTurns, 4);
  assert.equal(res.stats.prunedTurns, 3);
  assert.equal(res.stats.removedToolCalls, 4 + 3 + 2);
  assert.ok(res.stats.savedPct >= 50);

  // Turns 1..3 -> 2 messages each (user + pruned assistant), Turn 4 -> 4 messages intact
  assert.equal(res.messages.length, 3 * 2 + 4);

  // Check Turn 1 footprint + preserved final report
  assert.equal(res.messages[0].content, "User request 1");
  assert.equal(res.messages[1].role, "assistant");
  assert.match(res.messages[1].content[0].text, /^\[已剪枝: 4 次工具调用 \| 修改: src\/auth\.js, tests\/auth\.test\.mjs\]/);
  assert.match(res.messages[1].content[0].text, /Turn 1 done\./);

  // Check Turn 2 read-only footprint (no modified files)
  assert.match(res.messages[3].content[0].text, /^\[已剪枝: 3 次工具调用\]/);
  assert.doesNotMatch(res.messages[3].content[0].text, /修改:/);

  // Check zero tool/tool-call messages in pruned prefix (indices 0..5)
  for (let i = 0; i < 6; i += 1) {
    assert.notEqual(res.messages[i].role, "tool");
  }

  // Turn 4 remains 100% intact with tool calls and tool results
  assert.equal(res.messages[6].content, "User request 4");
  assert.equal(res.messages[7].role, "assistant");
  assert.equal(res.messages[8].role, "tool");
  assert.equal(res.messages[9].content[0].text, "Turn 4 done.");
});

test("a date update must not restore previously pruned tool history when extending the watermark", () => {
  const c = new EfficiencyCoordinator({ enableBaseline: false });
  const sessionID = "midnight";
  const history = Array.from({ length: 9 }, (_, i) => makeHookTurn(i + 1)).flat();
  c.setSessionPruneState(sessionID, { pruneUpToTurn: 4 });
  const before = { sessionID, messages: [...history] };
  c.handleContextHook(before);
  assert.equal(before.messages.filter(m => m.role === "tool").length, 5);
  for (const role of ["system", "user"]) {
    const notice = { role, metadata: { notice: "instructions", instructionSources: ["core/date"] }, content: "Today's date is now: Mon Dec 21 2026" };
    const messages = [...history, notice, { role: "user", metadata: { source: "effective-agents" }, content: "[ea] receipt" }, ...makeHookTurn(10)];
    c.setSessionPruneState(sessionID, { pruneUpToTurn: 8, keepRecent: 1 });
    c.handleContextHook({ sessionID, messages });
    assert.equal(messages.filter(m => m.role === "tool").length, 2);
    assert.equal(segmentHookMessages(messages).realTurnCount, 10);
    assert.ok(messages.includes(notice));
    assert.deepEqual(messages.slice(-4), makeHookTurn(10));
    assert.equal(c.sessions.get(sessionID).pruneState.pruneUpToTurn, 8);
  }
});

test("fixed watermark keeps pruned prefix byte-identical as new turns arrive (KV-cache friendly)", () => {
  const base = [
    ...makeHookTurn(1, { editedFiles: ["src/a.js"] }),
    ...makeHookTurn(2, { editedFiles: ["src/b.js"] }),
    ...makeHookTurn(3, { editedFiles: ["src/c.js"] }),
  ];
  const afterT3 = pruneHookMessages(base, { pruneUpToTurn: 2 });
  const withT4 = pruneHookMessages([...base, ...makeHookTurn(4)], { pruneUpToTurn: 2 });
  const withT5 = pruneHookMessages([...base, ...makeHookTurn(4), ...makeHookTurn(5)], { pruneUpToTurn: 2 });

  const prefix3 = JSON.stringify(afterT3.messages.slice(0, 4));
  const prefix4 = JSON.stringify(withT4.messages.slice(0, 4));
  const prefix5 = JSON.stringify(withT5.messages.slice(0, 4));
  assert.equal(prefix3, prefix4);
  assert.equal(prefix4, prefix5);
});

test("handles interrupted turns, pure Q&A turns, Anthropic tool_result user messages, and compaction checkpoints", () => {
  const messages = [
    { role: "user", content: "<conversation-checkpoint>\nSummary of earlier session\n</conversation-checkpoint>" },
    // Turn 1: pure Q&A (no tool calls) -> should keep verbatim without [已剪枝]
    { role: "user", content: "What is 2+2?" },
    { role: "assistant", content: [{ type: "text", text: "4" }] },
    // Turn 2: interrupted turn with Anthropic-style tool_result inside role=user, no final text
    { role: "user", content: "Read big file" },
    { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "read", input: { path: "big.js" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "y".repeat(1000) }] },
    // Historical /ea control chatter -> dropped when within pruned region
    { role: "user", content: "请直接向用户确认：[ea] 已开启 sprint" },
    { role: "assistant", content: [{ type: "text", text: "[ea] 已开启 sprint" }] },
    // Turn 3: active kept turn
    ...makeHookTurn(3, { extraReads: 1 }),
  ];

  const seg = segmentHookMessages(messages);
  assert.equal(seg.checkpointCount, 1);
  assert.equal(seg.realTurnCount, 3);

  const res = pruneHookMessages(messages, { pruneUpToTurn: 2 });
  // Checkpoint preserved verbatim
  assert.match(res.messages[0].content, /<conversation-checkpoint>/);
  // Turn 1 pure Q&A has no footprint prefix
  assert.equal(res.messages[1].content, "What is 2+2?");
  assert.equal(res.messages[2].content[0].text, "4");
  // Turn 2 interrupted turn has footprint fallback and no orphaned tool_result
  assert.equal(res.messages[3].content, "Read big file");
  assert.equal(res.messages[4].content[0].text, "[pruned: 1 tool call]");
  // Control chatter dropped
  assert.equal(res.stats.removedControlTurns, 1);
  // Turn 3 kept intact
  assert.equal(res.messages[5].content, "User request 3");
});

test("super prune (/ea prune all) preserves the active live confirmation turn while pruning all prior turns", () => {
  const messages = [
    ...makeHookTurn(1, { editedFiles: ["a.js"] }),
    ...makeHookTurn(2, { editedFiles: ["b.js"] }),
    { role: "user", content: "请直接向用户确认：[ea] 已完成超级剪枝" },
  ];
  const res = pruneHookMessages(messages, { pruneUpToTurn: 2 });
  assert.equal(res.stats.prunedTurns, 2);
  assert.equal(res.messages[res.messages.length - 1].content, "请直接向用户确认：[ea] 已完成超级剪枝");
});

test("post-checkpoint work spans midnight and is pruned without inventing a user prompt", () => {
  const checkpoint = { role: "user", id: "latest", content: "<conversation-checkpoint>summary</conversation-checkpoint>" };
  const notice = { role: "user", content: "<system-update>Today is Wednesday</system-update>" };
  const resumed = makeHookTurn(1, { extraReads: 158 }).slice(1);
  const current = makeHookTurn(2);
  const hook = [checkpoint, ...resumed, notice, ...current];
  const sessionContext = [
    { type: "compaction", id: "older" }, ...makeSessionContextTurn(0),
    { type: "compaction", id: "latest" }, ...makeSessionContextTurn(1, { extraReads: 158 }).slice(1),
    { type: "system", text: notice.content }, ...makeSessionContextTurn(2),
  ];
  const coordinator = new EfficiencyCoordinator();
  const result = coordinator.executeCommand("overnight", "prune", { sessionContext });
  assert.match(result.summary, /移除 158 次工具调用/);
  const messages = hook.slice();
  coordinator.handleContextHook({ sessionID: "overnight", messages, system: [] });
  assert.deepEqual(messages[0], checkpoint);
  assert.deepEqual(messages.slice(2), [notice, ...current]);
  assert.equal(messages[1].role, "assistant");
  assert.match(messages[1].content[0].text, /158 .*Turn 1 done\./s);
  assert.equal(messages[1].content.length, 1);
  assert.match(coordinator.executeCommand("overnight", "prune", { sessionContext }).summary, /无新增剪枝/);
  const only = [checkpoint, ...resumed];
  assert.equal(segmentHookMessages([checkpoint, notice, ...current]).realTurnCount, 1);
  assert.equal(segmentHookMessages(only).realTurnCount, 1);
  assert.deepEqual(pruneHookMessages(only, { pruneUpToTurn: 0 }).messages, only);
  assert.equal(pruneHookMessages(only, { pruneUpToTurn: 1 }).stats.removedToolCalls, 158);
});

test("prune respects compaction, cached input, previous watermark and ignores UI metadata", () => {
  const active = [...makeSessionContextTurn(2), ...makeSessionContextTurn(3)];
  active.at(-1).tokens = { input: 123, cache: { read: 200, write: 10 } };
  const baseline = analyzeSessionContext(active);
  active[1].content[0].state.metadata = { duplicate: "x".repeat(100000) };
  const messages = [...makeSessionContextTurn(1), { type: "compaction", id: "new" }, ...active];
  const current = analyzeSessionContext(messages, { previous: baseline });
  assert.equal(current.beforeTokens, baseline.beforeTokens);
  assert.equal(current.measuredInput, 333);
  const repeat = analyzeSessionContext(messages, { previous: current });
  assert.equal(repeat.beforeTokens, current.afterTokens);
  assert.equal(repeat.savedPct, 0);
  assert.equal(repeat.removedToolCalls, 0);
});

test("background results belong to the originating turn and image costs are not reported as retained text", () => {
  const text = '<background-result kind="subagent">' + 'result '.repeat(500) + '</background-result>';
  const first = makeSessionContextTurn(1);
  first[1].content[0].state.content = [{ type: "file", mime: "image/jpeg", uri: "data:image/jpeg;base64,AA==" }];
  const sessionContext = [...first, { type: "synthetic", text }, ...makeSessionContextTurn(2), ...makeSessionContextTurn(3)];
  sessionContext.at(-1).tokens = { input: 324901 };
  const c = new EfficiencyCoordinator();
  const result = c.executeCommand("media", "prune 1", { sessionContext });
  assert.match(result.summary, /最近输入 324\.9k tokens · 消息文本预估 .*另移除 1 个附件/);
  assert.equal(result.persistPrune.value.pruneUpToTurn, 2);
  const recent = [...makeHookTurn(3), { role: "user", content: text }];
  const messages = [...makeHookTurn(1), { role: "user", content: [{ type: "text", text }] }, ...makeHookTurn(2), ...recent];
  assert.equal(segmentHookMessages(messages).realTurnCount, 3);
  c.handleContextHook({ sessionID: "media", messages, system: [] });
  assert.deepEqual(messages.slice(4), recent);
  assert.equal(c.sessions.get("media").lastPruneStats.removedToolCalls, 4);
});

test("successive prune previews and outgoing history match a single prune against the same request", () => {
  const sessionContext = Array.from({ length: 16 }, (_, i) => makeSessionContextTurn(i + 1)).flat();
  sessionContext.at(-1).tokens = { input: 324900 };
  const c = new EfficiencyCoordinator();
  const prune = (id, keep) => c.executeCommand(id, `prune ${keep}`, { sessionContext });
  const first = prune("chain", 2);
  c.setSessionPruneState("reloaded", first.persistPrune.value);
  assert.equal(prune("chain", 2).action, "prune-noop");
  const second = prune("chain", 1);
  assert.equal(second.summary, prune("direct", 1).summary);
  assert.equal(second.summary, prune("reloaded", 1).summary);
  assert.ok(second.persistPrune.value.preview.afterTokens < first.persistPrune.value.preview.afterTokens);
  assert.match(second.summary, /剪枝 15 轮 · 移除 30 次/);
  const render = sessionID => {
    const messages = Array.from({ length: 16 }, (_, i) => makeHookTurn(i + 1)).flat();
    c.handleContextHook({ sessionID, messages, system: [] });
    return messages;
  };
  const outgoing = render("chain");
  assert.deepEqual(outgoing, render("direct"));
  assert.equal(outgoing.filter(m => m.role === "tool").length, 1);
});

test("ID-less hook checkpoints require matching summaries and super prune protects unfinished work", () => {
  const c = new EfficiencyCoordinator();
  const sessionID = "missing-id";
  const sessionContext = [{ type: "compaction", id: "c1", summary: "alpha" }, ...makeSessionContextTurn(1), ...makeSessionContextTurn(2, { finalText: null })];
  const result = c.executeCommand(sessionID, "prune all", { sessionContext });
  assert.equal(result.persistPrune.value.pruneUpToTurn, 1);
  for (const summary of ["alpha", "beta"]) {
    const messages = [{ role: "user", content: `<conversation-checkpoint>\n${summary}\n</conversation-checkpoint>` }, ...makeHookTurn(1), ...makeHookTurn(2, { finalText: null })];
    c.handleContextHook({ sessionID, messages });
    assert.equal(messages.filter(m => m.role === "tool").length, summary === "alpha" ? 1 : 2);
  }
});

test("stale checkpoint cannot prune a live second segment, even after a third starts", () => {
  const c = new EfficiencyCoordinator();
  const sessionID = "reload";
  const checkpoint = { role: "user", id: "new", content: "<conversation-checkpoint>new</conversation-checkpoint>" };
  const live = makeHookTurn(2, { extraReads: 151, finalText: null });
  const history = [checkpoint, ...makeHookTurn(1, { extraReads: 123 }).slice(1), ...live];
  for (const tail of [[], makeHookTurn(3)]) {
    c.setSessionPruneState(sessionID, { pruneUpToTurn: 2, keepRecent: 1, compactionAnchorID: "old" });
    const messages = [...history, ...tail];
    c.handleContextHook({ sessionID, messages });
    assert.deepEqual(messages, [...history, ...tail]);
    assert.equal(c.sessions.get(sessionID).pruneState, null);
  }
  c.setSessionPruneState(sessionID, { pruneUpToTurn: 2, keepRecent: 0, compactionAnchorID: "new" });
  const messages = [...history];
  c.handleContextHook({ sessionID, messages });
  assert.deepEqual(messages.slice(-live.length), live);
  assert.equal(c.sessions.get(sessionID).lastPruneStats.removedToolCalls, 123);
});

test("native /ea prune, /ea prune all, /ea prune off, and ctx.storage persistence round-trip", async () => {
  const store = new Map();
  const sessionContext = [
    ...makeSessionContextTurn(1, { editedFiles: ["src/a.js"] }),
    ...makeSessionContextTurn(2, { editedFiles: ["src/b.js"] }),
    ...makeSessionContextTurn(3, { editedFiles: ["src/c.js"] }),
    ...makeSessionContextTurn(4, { editedFiles: ["src/d.js"] }),
  ];

  sessionContext.at(-1).tokens = { input: 240527 };
  const makeFakeCtx = (hooks, registeredCommands, submittedPrompts, syntheticCalls = []) => ({
    location: { directory: "/tmp/ea-prune-test", workspaceID: "ws-prune" },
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
      context: async () => sessionContext,
      hook: async (name, fn) => {
        hooks[name] = fn;
        return { dispose() {} };
      },
      prompt: async (input) => { submittedPrompts.push(input); },
      synthetic: async (input) => { syntheticCalls.push(input); },
    },
    command: {
      transform: async (cb) => {
        cb({ add: (def) => registeredCommands.push(def) });
        return { dispose() {} };
      },
    },
  });

  const hooks1 = {};
  const cmds1 = [];
  const prompts1 = [];
  const synthetics1 = [];
  const cleanup1 = await plugin.setup(makeFakeCtx(hooks1, cmds1, prompts1, synthetics1));
  try {
    const pruneCmd = cmds1.find((c) => c.name === "ea-prune");
    assert.ok(pruneCmd);

    // 1. Normal `/ea-prune` -> locks watermark <= Turn 3, persists to ctx.storage, zero-model synthetic receipt
    await pruneCmd.execute({ sessionID: "ses_p1", prompt: { text: "" }, delivery: "steer" });
    assert.equal(prompts1.length, 0);
    assert.equal(synthetics1.length, 1);
    assert.equal(synthetics1[0].resume, false);
    assert.match(synthetics1[0].text, /^\[ea\] 预估 240\.5k → [\d.k]+ tokens（↓\d+%） · 剪枝 3 轮 · 移除 9 次工具调用$/);
    assert.equal(store.get("prune:ses_p1")?.pruneUpToTurn, 3);
    const preview = synthetics1[0].text.match(/预估 [\d.k]+ → [\d.k]+ tokens（↓\d+%）/);
    assert.ok(preview);
    await pruneCmd.execute({ sessionID: "ses_p1", prompt: { text: "status" }, delivery: "steer" });
    assert.ok(synthetics1[1].text.includes(preview[0]));

    // 2. Context hook prunes messages in-place
    const ctxEvent = {
      sessionID: "ses_p1",
      system: [],
      messages: [
        ...makeHookTurn(1, { editedFiles: ["src/a.js"] }),
        ...makeHookTurn(2, { editedFiles: ["src/b.js"] }),
        ...makeHookTurn(3, { editedFiles: ["src/c.js"] }),
        ...makeHookTurn(4, { editedFiles: ["src/d.js"] }),
      ],
    };
    hooks1.context(ctxEvent);
    assert.equal(ctxEvent.messages.length, 3 * 2 + 4);
    sessionContext.push({ type: "assistant", id: "new", content: [], tokens: { input: 80000 } });
    await pruneCmd.execute({ sessionID: "ses_p1", prompt: { text: "status" }, delivery: "steer" });
    assert.match(synthetics1[2].text, /实报 240\.5k → 80\.0k tokens/);

    // 3. Super `/ea-prune all` -> locks watermark <= Turn 4
    await pruneCmd.execute({ sessionID: "ses_p1", prompt: { text: "all" }, delivery: "steer" });
    assert.equal(prompts1.length, 0);
    assert.match(synthetics1[3].text, /^\[ea\] 预估 80\.0k → [\d.k]+ tokens（↓\d+%） · 剪枝 1 轮 · 移除 3 次工具调用$/);
    assert.equal(store.get("prune:ses_p1")?.pruneUpToTurn, 4);
  } finally {
    await cleanup1();
  }

  // 4. Simulate plugin reload / restart -> hydrates watermark from ctx.storage
  store.set("prune:stale", { pruneUpToTurn: 1, keepRecent: 1, compactionAnchorID: "old" });
  store.set("prune:pending", { pruneUpToTurn: 0, pendingKeepRecent: 0 });
  const hooks2 = {};
  const cmds2 = [];
  const prompts2 = [];
  const synthetics2 = [];
  const cleanup2 = await plugin.setup(makeFakeCtx(hooks2, cmds2, prompts2, synthetics2));
  try {
    const pruneCmd2 = cmds2.find((c) => c.name === "ea-prune");
    const history = [{ role: "user", content: "<conversation-checkpoint>new</conversation-checkpoint>" }, ...makeHookTurn(1), ...makeHookTurn(2)];
    for (const sessionID of ["stale", "pending"]) {
      const messages = history.slice();
      await hooks2.context({ sessionID, messages });
      assert.equal(store.has(`prune:${sessionID}`), false);
      assert.deepEqual(messages, history);
    }
    const ctxAfterReload = {
      sessionID: "ses_p1",
      system: [],
      messages: [
        ...makeHookTurn(1, { editedFiles: ["src/a.js"] }),
        ...makeHookTurn(2, { editedFiles: ["src/b.js"] }),
        ...makeHookTurn(3, { editedFiles: ["src/c.js"] }),
        ...makeHookTurn(4, { editedFiles: ["src/d.js"] }),
      ],
    };
    hooks2.context(ctxAfterReload);
    assert.equal(ctxAfterReload.messages.length, 4 * 2);

    // 5. Undo `/ea-prune off` -> removes from storage and restores full original messages
    await pruneCmd2.execute({ sessionID: "ses_p1", prompt: { text: "off" }, delivery: "steer" });
    assert.equal(prompts2.length, 0);
    assert.equal(synthetics2[0].resume, false);
    assert.equal(store.has("prune:ses_p1"), false);
    const ctxRestored = {
      sessionID: "ses_p1",
      system: [],
      messages: [
        ...makeHookTurn(1),
        ...makeHookTurn(2),
        ...makeHookTurn(3),
        ...makeHookTurn(4),
      ],
    };
    hooks2.context(ctxRestored);
    assert.equal(ctxRestored.messages.length, 16);
  } finally {
    await cleanup2();
  }
});

test("emits prune reminder once at >= 180k tokens and re-arms only after dropping below 180k", () => {
  const coordinator = new EfficiencyCoordinator({ telemetryLogPath: null });
  const state = coordinator.getOrCreateSession("ses_big");
  const messages = [
    ...makeHookTurn(1),
    ...makeHookTurn(2),
    ...makeHookTurn(3),
    ...makeHookTurn(4),
  ];

  // Below 180k: no reminder
  state.previousTotalInputTokens = 150_000;
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_big", system: [], messages: [...messages] }), null);

  // Crosses >= 180k: emits once
  state.previousTotalInputTokens = 185_000;
  const first = coordinator.handleContextHook({ sessionID: "ses_big", system: [], messages: [...messages] });
  assert.ok(first);
  assert.match(first, /<ea-prune-hint>/);
  assert.match(first, /\/ea-prune/);

  // Stays >= 180k (even much higher): never reminds again
  state.previousTotalInputTokens = 320_000;
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_big", system: [], messages: [...messages] }), null);

  // Drops below 180k (e.g. after /ea-prune): re-arms
  state.previousTotalInputTokens = 90_000;
  assert.equal(coordinator.handleContextHook({ sessionID: "ses_big", system: [], messages: [...messages] }), null);

  // Crosses >= 180k again: emits once more
  state.previousTotalInputTokens = 182_000;
  const again = coordinator.handleContextHook({ sessionID: "ses_big", system: [], messages: [...messages] });
  assert.ok(again);
  assert.match(again, /<ea-prune-hint>/);
});

test("formatFootprint supports English and truncates >5 modified files", () => {
  const fp = formatFootprint(9, ["a.js", "b.js", "c.js", "d.js", "e.js", "f.js"], "en");
  assert.equal(fp, "[pruned: 9 tool calls | modified: a.js, b.js, c.js, d.js, e.js (+1 more)]");
  const analysis = analyzeSessionContext([
    ...makeSessionContextTurn(1),
    ...makeSessionContextTurn(2),
  ], { keepRecent: 1 });
  assert.equal(analysis.pruneUpToTurn, 1);
  assert.equal(analysis.prunedTurns, 1);
});

test("pruneHookMessages compresses verbose <ea-flow> and <ea-profile> tags in pruned user messages to compact markers", () => {
  const flowMsg = {
    role: "user",
    content: [
      {
        type: "text",
        text: 'Build billing\n\n<ea-flow round="1" phase="design">\nThis replaces earlier phase guidance.\n# Flow Phase 1/4: DESIGN\nLong verbose instructions...\n</ea-flow>',
      },
    ],
  };
  const profileMsg = {
    role: "user",
    content: 'Fix auth\n\n<ea-profile name="sprint">\n# Sprint Mode\nLong sprint rules...\n</ea-profile>',
  };
  const messages = [
    flowMsg,
    { role: "assistant", content: [{ type: "text", text: "Spec done." }] },
    profileMsg,
    { role: "assistant", content: [{ type: "text", text: "Auth fixed." }] },
    { role: "user", content: "Current active turn" },
  ];
  const res = pruneHookMessages(messages, { pruneUpToTurn: 2 }, { language: "en" });
  assert.equal(res.messages[0].content[0].text, "Build billing\n\n[ea-flow: r1 design]");
  assert.equal(res.messages[2].content, "Fix auth\n\n[ea-profile: sprint]");
  assert.equal(res.messages[4].content, "Current active turn");
});

test("isomorphic WorkSegment model aligns session.context and hook messages across goal synthetics, automated Flow phases, and mid-turn guards", () => {
  // Mirrors real 10.10 session ses_d6d989691ffe3FnZfEIDDk3QGy:
  // compaction -> goal synthetic -> 2 user turns -> 1 automated Flow turn spanning multiple phases + mid-turn guard + prune receipt
  const sessionContext = [
    { type: "compaction", id: "cmp_1" },
    // Segment 1: non-EA goal synthetic driver (3 tool calls)
    { type: "synthetic", id: "syn_goal", metadata: { source: "goal" }, text: "Continue working toward the active goal." },
    {
      type: "assistant",
      id: "a_goal_1",
      content: [
        { type: "tool", id: "g1", name: "read", state: { status: "completed", input: { path: "a.js" }, content: "x".repeat(800) } },
        { type: "tool", id: "g2", name: "edit", state: { status: "completed", input: { path: "a.js" }, content: "ok" } },
      ],
    },
    { type: "assistant", id: "a_goal_2", content: [{ type: "text", text: "Goal step finished." }] },
    { type: "idle", id: "idle_1" },
    // Segment 2: user turn 1 (1 tool call)
    ...makeSessionContextTurn(1, { extraReads: 1, editedFiles: [] }),
    // Inline EA flow-start receipt (must NOT start a new segment)
    { type: "synthetic", id: "syn_flow_start", metadata: { source: "effective-agents", action: "flow-start" }, text: "[ea] 工作流已启动 · 全自动 · 第 1 轮 · 开始设计" },
    // Segment 3: user Flow kickoff (Design phase, 2 tool calls)
    ...makeSessionContextTurn(2, { extraReads: 2, editedFiles: [], finalText: "Design spec ready." }),
    // Segment 4: Flow phase transition Design -> Build (2 tool calls + mid-turn guard synthetic + final text)
    { type: "synthetic", id: "syn_p1", metadata: { source: "effective-agents", action: "flow-progress" }, text: "[ea] 第 1 轮 · 设计 → 开发" },
    {
      type: "assistant",
      id: "a_b1",
      content: [{ type: "tool", id: "b1", name: "edit", state: { status: "completed", input: { path: "src/core.js" }, content: "ok" } }],
    },
    // Mid-turn persisted guard reminder (must stay inside Segment 4, never hijack subsequent assistant msgs)
    {
      type: "synthetic",
      id: "syn_guard",
      metadata: { source: "effective-agents", action: "guard-intervention" },
      text: '<system-reminder source="effective-agents" pattern="retry-loop" level="2">Stop patching</system-reminder>',
    },
    {
      type: "assistant",
      id: "a_b2",
      content: [{ type: "tool", id: "b2", name: "edit", state: { status: "completed", input: { path: "src/ui.js" }, content: "ok" } }],
    },
    { type: "assistant", id: "a_b3", content: [{ type: "text", text: "Build phase completed." }] },
    // Segment 5: Flow completed receipt + final delivery report
    { type: "synthetic", id: "syn_done", metadata: { source: "effective-agents", action: "flow-progress" }, text: "[ea] 工作流完成 · 共 1 轮 · 阻断问题 0" },
    { type: "assistant", id: "a_done", content: [{ type: "text", text: "All delivered." }], tokens: { input: 201300 } },
    { type: "system", id: "sys_date", metadata: { notice: "instructions" }, text: "Today's date is now: Tue Dec 22 2026" },
  ];

  // Outgoing hook messages (OpenCode gm() strips metadata from synthetic/user messages)
  const hookMessages = [
    { id: "cmp_1", role: "user", content: "<conversation-checkpoint>\nSummary\n</conversation-checkpoint>" },
    // Segment 1: goal synthetic (role=user, no metadata)
    { id: "syn_goal", role: "user", content: "Continue working toward the active goal." },
    {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "g1", toolName: "read", input: { path: "a.js" } },
        { type: "tool-call", toolCallId: "g2", toolName: "edit", input: { path: "a.js" } },
      ],
    },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "g1", output: "x".repeat(800) }, { type: "tool-result", toolCallId: "g2", output: "ok" }] },
    { role: "assistant", content: [{ type: "text", text: "Goal step finished." }] },
    // Segment 2: user turn 1
    ...makeHookTurn(1, { extraReads: 1, editedFiles: [] }),
    // Inline EA flow-start receipt with metadata stripped by gm()
    { id: "syn_flow_start", role: "user", content: "[ea] 工作流已启动 · 全自动 · 第 1 轮 · 开始设计" },
    // Segment 3: user Flow kickoff
    ...makeHookTurn(2, { extraReads: 2, editedFiles: [], finalText: "Design spec ready." }),
    // Segment 4: Flow phase transition (metadata stripped by gm()) + mid-turn guard (metadata stripped)
    { id: "syn_p1", role: "user", content: "[ea] 第 1 轮 · 设计 → 开发" },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "b1", toolName: "edit", input: { path: "src/core.js" } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "b1", output: "ok" }] },
    { id: "syn_guard", role: "user", content: '<system-reminder source="effective-agents" pattern="retry-loop" level="2">Stop patching</system-reminder>' },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "b2", toolName: "edit", input: { path: "src/ui.js" } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "b2", output: "ok" }] },
    { role: "assistant", content: [{ type: "text", text: "Build phase completed." }] },
    // Segment 5: Flow completed + final report + date update
    { id: "syn_done", role: "user", content: "[ea] 工作流完成 · 共 1 轮 · 阻断问题 0" },
    { role: "assistant", content: [{ type: "text", text: "All delivered." }] },
    { role: "system", content: "Today's date is now: Tue Dec 22 2026" },
  ];

  // 1. Both views produce the exact same 5 segments
  const analysis = analyzeSessionContext(sessionContext, { keepRecent: 1, language: "en" });
  const hookSeg = segmentHookMessages(hookMessages);
  assert.equal(analysis.totalRealTurns, 5);
  assert.equal(hookSeg.realTurnCount, 5);
  assert.equal(analysis.pruneUpToTurn, 4);
  assert.equal(analysis.removedToolCalls, 2 + 1 + 2 + 2);

  // 2. Actual pruning matches preview tool count exactly and preserves Segment 4 final text after mid-turn guard
  const pruned = pruneHookMessages(hookMessages, { pruneUpToTurn: analysis.pruneUpToTurn }, { language: "en" });
  assert.equal(pruned.stats.prunedTurns, 4);
  assert.equal(pruned.stats.removedToolCalls, analysis.removedToolCalls);
  const buildMsg = pruned.messages.find((m) => m.role === "assistant" && JSON.stringify(m.content).includes("Build phase completed."));
  assert.ok(buildMsg, "mid-turn guard must not swallow subsequent assistant reply");
  assert.match(buildMsg.content[0].text, /\[pruned: 2 tool calls \| modified: src\/core\.js, src\/ui\.js\]/);
  // Guard reminder & flow-start receipt were stripped from pruned region
  assert.ok(!pruned.messages.some((m) => JSON.stringify(m).includes("Stop patching")));
  assert.ok(!pruned.messages.some((m) => JSON.stringify(m).includes("工作流已启动")));
  // Final delivery report and date notice remain intact
  assert.ok(pruned.messages.some((m) => JSON.stringify(m).includes("All delivered.")));
  assert.ok(pruned.messages.some((m) => JSON.stringify(m).includes("Tue Dec 22 2026")));

  // 3. Running /ea-prune again when kept segment has tool calls surfaces actionable noop hint
  const c = new EfficiencyCoordinator({ telemetryLogPath: null });
  const scWithToolsInLast = [
    ...makeSessionContextTurn(1, { extraReads: 2 }),
    ...makeSessionContextTurn(2, { extraReads: 5 }),
  ];
  const first = c.executeCommand("ses_noop", "prune", { sessionContext: scWithToolsInLast });
  assert.equal(first.action, "prune-set");
  const second = c.executeCommand("ses_noop", "prune", { sessionContext: scWithToolsInLast });
  assert.equal(second.action, "prune-noop");
  assert.match(second.summary, /保留的最近 1 段含 5 次工具调用.*\/ea-prune all/);
});
