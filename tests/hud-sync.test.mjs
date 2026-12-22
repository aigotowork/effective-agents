import assert from "node:assert/strict";
import test from "node:test";
import { watchHud } from "../src/HudSync.js";

test("HUD recovers after disconnect and ignores unrelated pushes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const updates = [];
  let calls = 0;
  const watcher = watchHud("a", async () => {
    if (++calls === 1) throw new Error("offline");
    return { sessionID: "a", stepIndex: 3 };
  }, (snap) => updates.push(snap.stepIndex));
  await Promise.resolve();
  t.mock.timers.tick(10_000);
  watcher.pushed("b");
  t.mock.timers.tick(5_000);
  await Promise.resolve();
  assert.deepEqual(updates, [3]);
  t.mock.timers.tick(10_000);
  watcher.pushed("a");
  t.mock.timers.tick(10_000);
  assert.equal(calls, 2);
  watcher.dispose();
  t.mock.timers.tick(30_000);
  assert.equal(calls, 2);
});

test("late HUD replies cannot overwrite pushes or survive a session switch", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  const updates = [];
  const open = () => watchHud("a", () => new Promise(resolve => requests.push(resolve)),
    (snap) => updates.push(snap.stepIndex));
  const first = open();
  first.pushed("a");
  requests[0]({ sessionID: "a", stepIndex: 1 });
  await Promise.resolve();
  t.mock.timers.tick(15_000);
  first.dispose();
  const reopened = open();
  requests[2]({ sessionID: "a", stepIndex: 5 });
  requests[1]({ sessionID: "a", stepIndex: 2 });
  await Promise.resolve();
  assert.deepEqual(updates, [5]);
  reopened.dispose();
});
