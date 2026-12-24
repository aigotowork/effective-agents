import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { sep } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const site = new URL("site/", root);
const read = (url) => readFileSync(url, "utf8");

test("site links, anchors and assets resolve without orphaned public files", () => {
  // The installer is a public shell endpoint, not a browser navigation target.
  const pending = new Set(["index.html", "install.sh"]);
  for (const path of pending) {
    const file = new URL(path, site);
    if (!/\.(html|css)$/.test(path)) continue;
    const refs = path.endsWith(".html")
      ? /\b(?:href|src)=["']([^"']+)["']/g
      : /url\(["']?([^"')]+)["']?\)/g;
    for (const [, ref] of read(file).matchAll(refs)) {
      const url = new URL(ref, file);
      if (url.protocol !== "file:") continue;
      if (url.pathname.endsWith("/")) url.pathname += "index.html";
      assert.ok(url.pathname.startsWith(site.pathname), `${path}: ${ref} leaves site/`);
      pending.add(decodeURIComponent(url.pathname.slice(site.pathname.length)));
      if (url.hash) {
        assert.ok(read(url).includes(`id="${url.hash.slice(1)}"`), `${path}: broken anchor ${ref}`);
      }
    }
  }
  const files = readdirSync(site, { recursive: true })
    .map((path) => path.split(sep).join("/"))
    .filter((path) => statSync(new URL(path, site)).isFile());
  assert.deepEqual(files.sort(), [...pending].sort());
});

test("published curl examples contain executable shell syntax and target the installer", () => {
  for (const path of ["README.md", "README.zh-CN.md", "docs/launch-copy.md", "site/docs/index.html", "site/zh/docs/index.html"]) {
    const commands = read(new URL(path, root)).match(/^curl .*$/gm) ?? [];
    assert.ok(commands.length, `Missing install command: ${path}`);
    for (const line of commands) {
      const command = line.replace(/<\/pre>$/, "");
      assert.ok(command.startsWith("curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh"), path);
      const result = spawnSync("sh", ["-n"], { input: command, encoding: "utf8" });
      assert.equal(result.status, 0, `${path}: ${result.stderr}`);
    }
  }
});
