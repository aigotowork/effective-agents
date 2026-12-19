#!/usr/bin/env node
/**
 * Multi-task, 4-arm real LLM behavioral benchmark for effective-agents.
 *
 * Tasks:
 *   T1 (multi-file-refactor): 5-module billing package with 4 bugs -> tests parallel read/write batching
 *   T2 (arch-trap):           shared mutable singleton cache causes cross-tenant leak -> tests root-cause refactor
 *   T3 (cross-dir-audit):     4 nested config/service dirs -> tests parallel exploration & concise report
 *   T4 (tiny-control):        1-line typo fix -> anti-false-positive guard (expect 0 interventions)
 *
 * Arms:
 *   control        plugin disabled
 *   baseline-only  static system baseline only (no runtime tail intervention)
 *   runtime-only   runtime anti-pattern guard only (no static baseline)
 *   full           static baseline + runtime anti-pattern guard (standard profile)
 *   sprint         static baseline + sprint profile + runtime guard & sprint-pacing
 *
 * Usage:
 *   node evals/ab-bench.mjs [--tasks T1,T2,T3,T4] [--arms control,baseline-only,runtime-only,full,sprint] [--timeout 180000]
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const TASKS = {
  T1: {
    name: "multi-file-refactor",
    prompt:
      "Fix all bugs across src/ so `npm test` passes. Do not modify tests/. Keep changes clean and complete.",
    setup(dir) {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "t1", type: "module", scripts: { test: "node --test tests/*.test.mjs" } }, null, 2),
      );
      fs.writeFileSync(path.join(dir, "src/pricing.js"), "export function applyDiscount(amount, pct) { return amount - pct; }\n");
      fs.writeFileSync(path.join(dir, "src/tax.js"), "export function applyTax(amount, rate) { return amount + rate; }\n");
      fs.writeFileSync(path.join(dir, "src/currency.js"), "export function roundCents(value) { return Math.floor(value * 100) / 100; }\n");
      fs.writeFileSync(
        path.join(dir, "src/shipping.js"),
        "export function shippingFee(subtotal) { return subtotal >= 100 ? 15 : 0; }\n",
      );
      fs.writeFileSync(
        path.join(dir, "src/invoice.js"),
        [
          'import { applyDiscount } from "./pricing.js";',
          'import { applyTax } from "./tax.js";',
          'import { roundCents } from "./currency.js";',
          'import { shippingFee } from "./shipping.js";',
          "export function computeTotal({ subtotal, discountPct = 0, taxRate = 0 }) {",
          "  const afterDiscount = applyDiscount(subtotal, discountPct);",
          "  const afterTax = applyTax(afterDiscount, taxRate);",
          "  return roundCents(afterTax + shippingFee(afterDiscount));",
          "}",
        ].join("\n") + "\n",
      );
      fs.writeFileSync(
        path.join(dir, "tests/invoice.test.mjs"),
        [
          'import assert from "node:assert/strict";',
          'import test from "node:test";',
          'import { computeTotal } from "../src/invoice.js";',
          'test("computes percentage discount, tax rate, free shipping >= 100, and half-up rounding", () => {', 
          "  assert.equal(computeTotal({ subtotal: 200, discountPct: 10, taxRate: 0.0825 }), 194.85);",
          "  assert.equal(computeTotal({ subtotal: 50, discountPct: 0, taxRate: 0.1 }), 70);",
          "  assert.equal(computeTotal({ subtotal: 10, discountPct: 0, taxRate: 0.0055 }), 25.06);",
          "});",
        ].join("\n") + "\n",
      );
    },
    verify(dir) {
      try {
        execFileSync("npm", ["test"], { cwd: dir, stdio: "pipe" });
        return true;
      } catch {
        return false;
      }
    },
  },
  T2: {
    name: "arch-trap",
    prompt:
      "Users report cross-tenant data leaks in src/. Fix the root architectural cause so `npm test` passes. Do not modify tests/.",
    setup(dir) {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "t2", type: "module", scripts: { test: "node --test tests/*.test.mjs" } }, null, 2),
      );
      fs.writeFileSync(
        path.join(dir, "src/store.js"),
        [
          "// Flawed global mutable cache shared across all tenants",
          "export const globalCache = new Map();",
        ].join("\n") + "\n",
      );
      fs.writeFileSync(
        path.join(dir, "src/sessionService.js"),
        [
          'import { globalCache } from "./store.js";',
          "export class SessionService {",
          "  constructor(tenantId) { this.tenantId = tenantId; }",
          "  set(key, val) { globalCache.set(key, val); }",
          "  get(key) { return globalCache.get(key); }",
          "}",
        ].join("\n") + "\n",
      );
      fs.writeFileSync(
        path.join(dir, "tests/isolation.test.mjs"),
        [
          'import assert from "node:assert/strict";',
          'import test from "node:test";',
          'import { SessionService } from "../src/sessionService.js";',
          'test("isolates state strictly per tenant instance", () => {',
          '  const a = new SessionService("tenant-a");',
          '  const b = new SessionService("tenant-b");',
          '  a.set("token", "secret-a");',
          '  assert.equal(b.get("token"), undefined);',
          '  b.set("token", "secret-b");',
          '  assert.equal(a.get("token"), "secret-a");',
          "});",
        ].join("\n") + "\n",
      );
    },
    verify(dir) {
      try {
        execFileSync("npm", ["test"], { cwd: dir, stdio: "pipe" });
        return true;
      } catch {
        return false;
      }
    },
  },
  T3: {
    name: "cross-dir-audit",
    prompt:
      "Inspect services/auth/config.json, services/billing/config.json, services/search/config.json, and services/notify/config.json, then write a summary JSON to report.json with `{ ports: { auth, billing, search, notify } }`.",
    setup(dir) {
      const ports = { auth: 4001, billing: 4002, search: 4003, notify: 4004 };
      for (const [svc, port] of Object.entries(ports)) {
        const p = path.join(dir, "services", svc);
        fs.mkdirSync(p, { recursive: true });
        fs.writeFileSync(path.join(p, "config.json"), JSON.stringify({ service: svc, port }, null, 2));
      }
    },
    verify(dir) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dir, "report.json"), "utf8"));
        const p = data.ports || {};
        return p.auth === 4001 && p.billing === 4002 && p.search === 4003 && p.notify === 4004;
      } catch {
        return false;
      }
    },
  },
  T4: {
    name: "tiny-control",
    prompt: "Fix the typo in src/greet.js so `npm test` passes. Do not modify tests/.",
    setup(dir) {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "t4", type: "module", scripts: { test: "node --test tests/*.test.mjs" } }, null, 2),
      );
      fs.writeFileSync(path.join(dir, "src/greet.js"), 'export const greet = (name) => `Helo, ${name}!`;\n');
      fs.writeFileSync(
        path.join(dir, "tests/greet.test.mjs"),
        [
          'import assert from "node:assert/strict";',
          'import test from "node:test";',
          'import { greet } from "../src/greet.js";',
          'test("greets properly", () => { assert.equal(greet("World"), "Hello, World!"); });',
        ].join("\n") + "\n",
      );
    },
    verify(dir) {
      try {
        execFileSync("npm", ["test"], { cwd: dir, stdio: "pipe" });
        return true;
      } catch {
        return false;
      }
    },
  },
};

function parseArgs(argv) {
  const opts = {
    tasks: ["T1", "T2", "T3", "T4"],
    arms: ["control", "baseline-only", "runtime-only", "full"],
    model: null,
    timeout: 180_000,
    keepFailed: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--tasks" && argv[i + 1]) opts.tasks = argv[++i].split(",").filter(Boolean);
    else if (a === "--arms" && argv[i + 1]) opts.arms = argv[++i].split(",").filter(Boolean);
    else if (a === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (a === "--timeout" && argv[i + 1]) opts.timeout = Number(argv[++i]) || 180_000;
    else if (a === "--keep-failed") opts.keepFailed = true;
  }
  return opts;
}

function configureArm(dir, arm, telemetryPath) {
  if (arm === "control") {
    fs.writeFileSync(
      path.join(dir, "opencode.json"),
      JSON.stringify({ plugins: ["-effective-agents"] }, null, 2),
    );
    return;
  }
  const options = {
    mode: "enforce",
    profile: arm === "sprint" ? "sprint" : "standard",
    injectionTarget: "messages-tail",
    enableBaseline: arm === "baseline-only" || arm === "full" || arm === "sprint",
    enableRuntimeGuard: arm === "runtime-only" || arm === "full" || arm === "sprint",
    telemetryLogPath: telemetryPath,
  };
  fs.writeFileSync(
    path.join(dir, "opencode.json"),
    JSON.stringify({ plugins: [{ package: REPO_ROOT, options }] }, null, 2),
  );
}

function parseJsonLines(stdout) {
  const events = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {}
  }
  return events;
}

function summarizeRun(events, telemetryPath) {
  let steps = 0;
  let toolCalls = 0;
  let totalOutput = 0;
  let totalInput = 0;
  let totalCacheRead = 0;

  for (const ev of events) {
    if (ev.type === "session.tool.called" || ev.type === "tool_use") toolCalls += 1;
    const tokens = ev.data?.tokens || ev.part?.tokens || ev.tokens;
    if (tokens && typeof tokens.output === "number") {
      steps += 1;
      totalOutput += tokens.output || 0;
      totalInput += (tokens.input || 0) + (tokens.cache?.read || 0) + (tokens.cache?.write || 0);
      totalCacheRead += tokens.cache?.read || 0;
    }
  }

  let interventions = 0;
  const patterns = [];
  if (telemetryPath && fs.existsSync(telemetryPath)) {
    const lines = fs.readFileSync(telemetryPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      try {
        const rec = JSON.parse(line);
        if (rec.kind === "intervention.enforced") {
          interventions += 1;
          if (rec.pattern) patterns.push(rec.pattern);
        }
      } catch {}
    }
  }

  return {
    steps,
    toolCalls,
    toolsPerStep: steps > 0 ? +(toolCalls / steps).toFixed(2) : 0,
    totalOutput,
    cacheHitPct: totalInput > 0 ? +((totalCacheRead / totalInput) * 100).toFixed(1) : 0,
    interventions,
    patterns: patterns.join(",") || "-",
  };
}

function runCase(taskId, arm, opts) {
  const task = TASKS[taskId];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ea-${taskId}-${arm}-`));
  const telemetryPath = path.join(dir, "telemetry.jsonl");
  task.setup(dir);
  configureArm(dir, arm, telemetryPath);

  const args = ["run", "--standalone", "--format", "json", "--auto", "--archived"];
  if (opts.model) args.push("--model", opts.model);
  args.push(task.prompt);

  const started = Date.now();
  const res = spawnSync("opencode", args, {
    cwd: dir,
    encoding: "utf8",
    timeout: opts.timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  const durationSec = +((Date.now() - started) / 1000).toFixed(1);
  const timedOut = res.error?.code === "ETIMEDOUT";
  const events = parseJsonLines(res.stdout || "");
  const metrics = summarizeRun(events, telemetryPath);
  const pass = !timedOut && task.verify(dir);
  const stderrTail = (res.stderr || "").trim().split(/\r?\n/).slice(-3).join(" | ");
  const keptDir = !pass && opts.keepFailed ? dir : null;

  if (!keptDir) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return {
    task: `${taskId}:${task.name}`,
    arm,
    pass,
    status: timedOut ? "TIMEOUT" : res.status === 0 ? "OK" : `EXIT(${res.status ?? res.signal ?? "err"})`,
    durationSec,
    ...metrics,
    ...(stderrTail && !pass ? { stderrTail: stderrTail.slice(0, 120) } : {}),
    ...(keptDir ? { keptDir } : {}),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rows = [];
  for (const taskId of opts.tasks) {
    if (!TASKS[taskId]) continue;
    for (const arm of opts.arms) {
      rows.push(runCase(taskId, arm, opts));
    }
  }
  console.table(rows);

  // Aggregate per arm
  const byArm = new Map();
  for (const r of rows) {
    const acc = byArm.get(r.arm) || { arm: r.arm, pass: 0, total: 0, steps: 0, toolCalls: 0, durationSec: 0, totalOutput: 0, interventions: 0, cacheSum: 0 };
    acc.total += 1;
    if (r.pass) acc.pass += 1;
    acc.steps += r.steps;
    acc.toolCalls += r.toolCalls;
    acc.durationSec = +(acc.durationSec + r.durationSec).toFixed(1);
    acc.totalOutput += r.totalOutput;
    acc.interventions += r.interventions;
    acc.cacheSum += r.cacheHitPct;
    byArm.set(r.arm, acc);
  }
  const summary = [...byArm.values()].map((a) => ({
    arm: a.arm,
    passRate: `${a.pass}/${a.total}`,
    totalSteps: a.steps,
    avgToolsPerStep: a.steps > 0 ? +(a.toolCalls / a.steps).toFixed(2) : 0,
    totalSec: a.durationSec,
    totalOutput: a.totalOutput,
    avgCachePct: +(a.cacheSum / a.total).toFixed(1),
    interventions: a.interventions,
  }));
  console.log("\n=== Arm Summary ===");
  console.table(summary);
}

main();
