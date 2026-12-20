#!/usr/bin/env node
/**
 * Effective Agents unified CLI.
 *
 * Commands:
 *   effective-agents install [--project] [--config-dir DIR] [--dry-run]
 *   effective-agents uninstall [--project] [--config-dir DIR] [--dry-run]
 *   effective-agents status [--project] [--config-dir DIR]
 *   effective-agents doctor [--project] [--config-dir DIR]
 *   effective-agents observe [--limit N] [--session ID] [--json]
 *   effective-agents replay [--limit N] [--compare]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TELEMETRY_LOG_PATH, PLUGIN_ID } from "../src/contracts.js";
import {
  DEFAULT_DASHBOARD_HOST,
  DEFAULT_DASHBOARD_PORT,
  DashboardServer,
  renderStaticReportHtml,
} from "../src/dashboard/DashboardServer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[38;2;223;59;32m",
  green: "\x1b[38;2;22;163;74m",
  amber: "\x1b[38;2;217;119;6m",
};

function resolveTargetDir(args) {
  const cfgIdx = args.indexOf("--config-dir");
  if (cfgIdx !== -1 && args[cfgIdx + 1]) {
    return path.resolve(args[cfgIdx + 1], "plugins", PLUGIN_ID);
  }
  if (args.includes("--project")) {
    return path.resolve(process.cwd(), ".opencode", "plugins", PLUGIN_ID);
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(xdg, "opencode", "plugins", PLUGIN_ID);
}

function runScript(relPath, args) {
  const res = spawnSync(process.execPath, [path.join(REPO_ROOT, relPath), ...args], {
    stdio: "inherit",
  });
  process.exit(res.status ?? 0);
}

function readTelemetrySummary(logPath) {
  if (!fs.existsSync(logPath)) {
    return { exists: false, sessions: 0, steps: 0, batched: 0, interventions: 0, avgTools: 0 };
  }
  const raw = fs.readFileSync(logPath, "utf8").trim();
  if (!raw) {
    return { exists: true, sessions: 0, steps: 0, batched: 0, interventions: 0, avgTools: 0 };
  }
  const sessions = new Set();
  let steps = 0;
  let batched = 0;
  let toolSum = 0;
  let interventions = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec.sessionID) sessions.add(rec.sessionID);
      if (rec.kind === "step.ended") {
        steps += 1;
        if (rec.batched) batched += 1;
        toolSum += rec.toolCount || 0;
      } else if (rec.kind === "intervention.enforced" || rec.kind === "intervention.shadow") {
        interventions += 1;
      }
    } catch {
      // Ignore partial lines
    }
  }
  return {
    exists: true,
    sessions: sessions.size,
    steps,
    batched,
    interventions,
    avgTools: steps > 0 ? +(toolSum / steps).toFixed(2) : 0,
  };
}

function printStatus(args) {
  const targetDir = resolveTargetDir(args);
  const pkgPath = path.join(targetDir, "package.json");
  const entryPath = path.join(targetDir, "src", "server.js");
  const installed = fs.existsSync(pkgPath) && fs.existsSync(entryPath);
  let installedVersion = null;
  if (installed) {
    try {
      installedVersion = JSON.parse(fs.readFileSync(pkgPath, "utf8")).version || "unknown";
    } catch {
      installedVersion = "invalid";
    }
  }
  const telemetry = readTelemetrySummary(DEFAULT_TELEMETRY_LOG_PATH);

  console.log(`${C.bold}EFFECTIVE AGENTS${C.reset} ${C.dim}v${PKG.version}${C.reset}`);
  console.log(`${C.dim}────────────────────────────────────────${C.reset}`);
  console.log(
    `Plugin     : ${installed ? `${C.green}INSTALLED${C.reset} (v${installedVersion})` : `${C.red}NOT INSTALLED${C.reset}`}`,
  );
  console.log(`Location   : ${targetDir}`);
  console.log(`Telemetry  : ${DEFAULT_TELEMETRY_LOG_PATH}`);
  if (telemetry.steps > 0) {
    const batchPct = ((telemetry.batched / telemetry.steps) * 100).toFixed(1);
    console.log(
      `Observed   : ${telemetry.sessions} sessions · ${telemetry.steps} steps · ${telemetry.avgTools} tools/step · ${batchPct}% batched · ${telemetry.interventions} interventions`,
    );
  } else {
    console.log(`Observed   : ${C.dim}no tool steps recorded yet${C.reset}`);
  }
}

function runDoctor(args) {
  const targetDir = resolveTargetDir(args);
  const checks = [];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push({
    ok: nodeMajor >= 20,
    name: "Node.js runtime",
    detail: `v${process.versions.node} (requires >=20)`,
  });

  const entryPath = path.join(targetDir, "src", "server.js");
  const promptPath = path.join(targetDir, "prompts", "zh-CN", "baseline.md");
  checks.push({
    ok: fs.existsSync(entryPath),
    name: "Plugin entrypoint",
    detail: fs.existsSync(entryPath) ? entryPath : `Missing at ${entryPath}`,
  });
  checks.push({
    ok: fs.existsSync(promptPath),
    name: "Prompt templates",
    detail: fs.existsSync(promptPath) ? "zh-CN + en present" : "Prompt files missing",
  });

  const whichOc = spawnSync("which", ["opencode"], { encoding: "utf8" });
  checks.push({
    ok: whichOc.status === 0,
    name: "OpenCode CLI",
    detail: whichOc.status === 0 ? whichOc.stdout.trim() : "opencode not found in PATH",
  });

  const logDir = path.dirname(DEFAULT_TELEMETRY_LOG_PATH);
  let logWritable = false;
  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.accessSync(logDir, fs.constants.W_OK);
    logWritable = true;
  } catch {
    logWritable = false;
  }
  checks.push({
    ok: logWritable,
    name: "Telemetry directory",
    detail: logWritable ? logDir : `Not writable: ${logDir}`,
  });

  console.log(`${C.bold}EFFECTIVE AGENTS DOCTOR${C.reset} ${C.dim}v${PKG.version}${C.reset}`);
  let failed = 0;
  for (const item of checks) {
    const badge = item.ok ? `${C.green}PASS${C.reset}` : `${C.red}FAIL${C.reset}`;
    if (!item.ok) failed += 1;
    console.log(`  [${badge}] ${item.name.padEnd(20)} ${C.dim}${item.detail}${C.reset}`);
  }
  if (failed > 0) {
    console.log(`\nRun ${C.bold}effective-agents install${C.reset} to repair missing plugin files.`);
    process.exit(1);
  }
  console.log(`\n${C.green}All checks passed.${C.reset} Use ${C.bold}/ea${C.reset} inside OpenCode.`);
}

function printHelp() {
  console.log(`
${C.bold}EFFECTIVE AGENTS${C.reset} v${PKG.version}
High-density batch execution governor for OpenCode V2.

Usage:
  effective-agents install [--project] [--config-dir DIR] [--dry-run]
  effective-agents uninstall [--project] [--config-dir DIR]
  effective-agents status [--project] [--config-dir DIR]
  effective-agents doctor [--project] [--config-dir DIR]
  effective-agents observe [--limit N] [--session ID] [--json]
  effective-agents replay [--limit N] [--compare]
  effective-agents dashboard [--port 4174] [--host 0.0.0.0] [--log PATH]
  effective-agents report [--out ea-report.html] [--log PATH]

One-line global install:
  curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh
`.trim());
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case "install":
    runScript("installer/install.mjs", rest);
    break;
  case "uninstall":
    runScript("installer/install.mjs", ["--uninstall", ...rest]);
    break;
  case "status":
    printStatus(rest);
    break;
  case "doctor":
    runDoctor(rest);
    break;
  case "observe":
    runScript("evals/observe.mjs", rest);
    break;
  case "replay":
    runScript("evals/replay.mjs", rest);
    break;
  case "dashboard": {
    const portIdx = rest.indexOf("--port");
    const hostIdx = rest.indexOf("--host");
    const logIdx = rest.indexOf("--log");
    const port = portIdx !== -1 && rest[portIdx + 1] ? Number(rest[portIdx + 1]) : DEFAULT_DASHBOARD_PORT;
    const host = hostIdx !== -1 && rest[hostIdx + 1] ? rest[hostIdx + 1] : DEFAULT_DASHBOARD_HOST;
    const logPath = logIdx !== -1 && rest[logIdx + 1] ? rest[logIdx + 1] : DEFAULT_TELEMETRY_LOG_PATH;
    const srv = new DashboardServer({ logPath, host, port });
    srv.start().then((info) => {
      console.log(`${C.bold}EFFECTIVE AGENTS DASHBOARD${C.reset} ${C.dim}v${PKG.version}${C.reset}`);
      console.log(`URL       : ${C.green}${info.url}${C.reset}`);
      console.log(`Telemetry : ${logPath}`);
      console.log(`${C.dim}Press Ctrl+C to stop.${C.reset}`);
    }).catch((err) => {
      console.error(`Failed to start dashboard: ${err?.message || err}`);
      process.exit(1);
    });
    process.on("SIGINT", () => srv.stop().finally(() => process.exit(0)));
    process.on("SIGTERM", () => srv.stop().finally(() => process.exit(0)));
    break;
  }
  case "report": {
    const outIdx = rest.indexOf("--out");
    const logIdx = rest.indexOf("--log");
    const logPath = logIdx !== -1 && rest[logIdx + 1] ? rest[logIdx + 1] : DEFAULT_TELEMETRY_LOG_PATH;
    const outFile = outIdx !== -1 && rest[outIdx + 1]
      ? path.resolve(rest[outIdx + 1])
      : path.resolve(`ea-telemetry-report-${new Date().toISOString().slice(0, 10)}.html`);
    const html = renderStaticReportHtml(logPath);
    fs.writeFileSync(outFile, html, "utf8");
    console.log(`${C.green}Report written:${C.reset} ${outFile}`);
    break;
  }
  case "-v":
  case "--version":
    console.log(PKG.version);
    break;
  case "-h":
  case "--help":
  case undefined:
    printHelp();
    break;
  default:
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(1);
}
