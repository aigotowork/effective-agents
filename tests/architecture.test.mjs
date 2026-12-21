import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = path.join(ROOT, "src");

function walkSource(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSource(full, out);
    else if (/\.(js|mjs|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function layerOf(relPath) {
  if (relPath === "src/contracts.js" || relPath === "src/rpc.js") return 0; // Contracts
  if (relPath.startsWith("src/domain/")) return 1; // Pure domain models & policies
  if (relPath.startsWith("src/runtime/")) return 2; // Stateful runtime orchestration & persistence
  if (relPath.startsWith("src/dashboard/")) return 3; // Read-side analytics & HTTP server
  return 4; // Composition roots (server.js, tui.tsx, index.js)
}

test("enforces strict acyclic layered dependency boundaries across src/", () => {
  const files = walkSource(SRC_DIR);
  const violations = [];

  for (const abs of files) {
    const rel = path.relative(ROOT, abs).replace(/\\/g, "/");
    const fromLayer = layerOf(rel);
    const text = fs.readFileSync(abs, "utf8");
    const imports = [...text.matchAll(/from\s+["'](\.[^"']+)["']/g)].map((m) => m[1]);

    for (const spec of imports) {
      const targetAbs = path.resolve(path.dirname(abs), spec);
      const targetRel = path.relative(ROOT, targetAbs).replace(/\\/g, "/");
      const toLayer = layerOf(targetRel);
      if (toLayer > fromLayer) {
        violations.push(`${rel} (L${fromLayer}) -> ${targetRel} (L${toLayer})`);
      }
    }
  }

  assert.deepEqual(violations, [], `Layer boundary violations:\n${violations.join("\n")}`);
});

test("domain modules never reference runtime coordinator instances directly", () => {
  const domainFiles = walkSource(path.join(SRC_DIR, "domain"));
  const leaks = [];
  for (const abs of domainFiles) {
    const rel = path.relative(ROOT, abs).replace(/\\/g, "/");
    const text = fs.readFileSync(abs, "utf8");
    if (/\.\.\/runtime\//.test(text)) {
      leaks.push(rel);
    }
  }
  assert.deepEqual(leaks, [], `Domain files importing/referencing runtime: ${leaks.join(", ")}`);
});
