import assert from "node:assert/strict";
import test from "node:test";
import plugin from "../src/server.js";

test("overlapping reload keeps EA commands in the replacement registry", async (t) => {
  function host() {
    const names = [];
    return {
      names,
      location: { directory: "/test/reload" },
      event: { async *subscribe() {} },
      session: { hook() {} },
      command: {
        transform(register) {
          register({ add: ({ name }) => names.push(name) });
          return { dispose: () => { names.length = 0; } };
        },
      },
    };
  }
  const old = host();
  const next = host();
  const unload = await plugin.setup(old);
  t.after(unload);
  const expected = [...old.names];
  assert.ok(expected.includes("ea-prune"));
  t.after(await plugin.setup(next));
  await unload();
  assert.deepEqual(next.names, expected);
  const duplicate = await plugin.setup(next);
  await duplicate();
  assert.deepEqual(next.names, expected);
});
