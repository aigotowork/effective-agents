#!/usr/bin/env node
/**
 * Observer & live-fork validator for effective-agents.
 *
 * 1. Reads `~/.local/share/opencode/effective-agents.jsonl` (or --log <path>)
 *    and produces per-session efficiency reports, anti-pattern distributions,
 *    and before/after intervention effectiveness metrics (did batching density
 *    or convergence improve on the step right after an intervention?).
 * 2. Optionally forks a real existing OpenCode session (`--fork <sessionID>`) with
 *    `--archived` so the original session is untouched, runs a real prompt through
 *    the installed global plugin, and immediately audits the resulting telemetry.
 *
 * Usage:
 *   node evals/observe.mjs [--log <path>] [--session <id>] [--limit 10]
 *   node evals/observe.mjs --fork <sessionID> --prompt "..." [--timeout 180000]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_TELEMETRY_LOG_PATH } from "../src/contracts.js";

function parseArgs(argv) {
  const opts = {
    logPath: DEFAULT_TELEMETRY_LOG_PATH,
    sessionID: null,
    forkSessionID: null,
    prompt: null,
    model: null,
    limit: 10,
    timeout: 180_000,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--log" && argv[i + 1]) opts.logPath = argv[++i];
    else if (a === "--session" && argv[i + 1]) opts.sessionID = argv[++i];
    else if (a === "--fork" && argv[i + 1]) opts.forkSessionID = argv[++i];
    else if (a === "--prompt" && argv[i + 1]) opts.prompt = argv[++i];
    else if (a === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (a === "--limit" && argv[i + 1]) opts.limit = Number(argv[++i]) || 10;
    else if (a === "--timeout" && argv[i + 1]) opts.timeout = Number(argv[++i]) || 180_000;
    else if (a === "--json") opts.json = true;
  }
  return opts;
}

function readTelemetry(logPath) {
  if (!fs.existsSync(logPath)) return [];
  const raw = fs.readFileSync(logPath, "utf8").trim();
  if (!raw) return [];
  const records = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // skip partial lines
    }
  }
  return records;
}

function analyzeTelemetry(records, filterSessionID = null) {
  const bySession = new Map();
  for (const rec of records) {
    if (!rec.sessionID) continue;
    if (filterSessionID && rec.sessionID !== filterSessionID) continue;
    const list = bySession.get(rec.sessionID) || [];
    list.push(rec);
    bySession.set(rec.sessionID, list);
  }

  const sessionSummaries = [];
  const patternTotals = {};
  let beforeToolsSum = 0;
  let afterToolsSum = 0;
  let beforeOutSum = 0;
  let afterOutSum = 0;
  let measuredPairs = 0;
  let improvedPairs = 0;
  let strictlyImprovedPairs = 0;
  let batchedAfter = 0;
  let stoppedAfter = 0;
  let retryWithoutSignal = 0;

  for (const [sessionID, items] of bySession.entries()) {
    const steps = items.filter((r) => r.kind === "step.ended");
    const interventions = items.filter(
      (r) => r.kind === "intervention.enforced" || r.kind === "intervention.shadow",
    );

    let batched = 0;
    let low = 0;
    let suppressed = 0;
    let toolSum = 0;
    let outSum = 0;
    for (const s of steps) {
      if (s.batched) batched += 1;
      if (s.lowEfficiency) low += 1;
      if (s.suppressedByCooldown) suppressed += 1;
      toolSum += s.toolCount || 0;
      outSum += s.outputTokens || 0;
    }

    for (const iv of interventions) {
      const p = iv.pattern || "unknown";
      patternTotals[p] = (patternTotals[p] || 0) + 1;
      if (p === "retry-loop" && (!Array.isArray(iv.structuralSignals) || iv.structuralSignals.length === 0)) {
        retryWithoutSignal += 1;
      }
    }

    // Measure before -> after intervention effect within the same session.
    // Skip delayed `step.ended` records that belonged to a step already in-flight
    // before the intervention was injected (flagged `preIntervention: true`, or
    // arriving < 500ms after `intervention.enforced` in pre-0.6.1 logs).
    const ASYNC_BUS_RACE_MS = 500;
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].kind !== "intervention.enforced") continue;
      const iv = items[i];
      const prevStep = items.slice(0, i).reverse().find((r) => r.kind === "step.ended");
      const nextStep = items.slice(i + 1).find((r) => {
        if (r.kind !== "step.ended") return false;
        if (r.preIntervention === true) return false;
        if (typeof r.ts === "number" && typeof iv.ts === "number" && r.ts - iv.ts < ASYNC_BUS_RACE_MS) {
          return false;
        }
        return true;
      });
      if (prevStep && nextStep) {
        measuredPairs += 1;
        beforeToolsSum += prevStep.toolCount || 0;
        afterToolsSum += nextStep.toolCount || 0;
        beforeOutSum += prevStep.outputTokens || 0;
        afterOutSum += nextStep.outputTokens || 0;
        if (nextStep.batched === true) batchedAfter += 1;
        if (nextStep.finish === "stop") stoppedAfter += 1;
        const strictlyImproved =
          nextStep.batched === true ||
          (nextStep.toolCount || 0) > (prevStep.toolCount || 0) ||
          ((prevStep.failedToolCount || 0) > 0 && (nextStep.failedToolCount || 0) === 0);
        const improved = strictlyImproved || nextStep.lowEfficiency === false || nextStep.finish === "stop";
        if (improved) improvedPairs += 1;
        if (strictlyImproved) strictlyImprovedPairs += 1;
      }
    }

    sessionSummaries.push({
      sessionID: sessionID.slice(0, 18),
      fullSessionID: sessionID,
      steps: steps.length,
      avgTools: steps.length > 0 ? +(toolSum / steps.length).toFixed(2) : 0,
      avgOut: steps.length > 0 ? Math.round(outSum / steps.length) : 0,
      batched,
      low,
      suppressed,
      interventions: interventions.length,
      lastTs: items[items.length - 1]?.ts || 0,
    });
  }

  sessionSummaries.sort((a, b) => b.lastTs - a.lastTs);

  return {
    totalRecords: records.length,
    sessionsObserved: sessionSummaries.length,
    patternTotals,
    interventionEffectiveness: {
      measuredPairs,
      improvedPairs,
      improvementRatePct: measuredPairs > 0 ? +((improvedPairs / measuredPairs) * 100).toFixed(1) : null,
      strictlyImprovedPairs,
      strictImprovementRatePct: measuredPairs > 0 ? +((strictlyImprovedPairs / measuredPairs) * 100).toFixed(1) : null,
      batchedNext: batchedAfter,
      stoppedNext: stoppedAfter,
      retryWithoutSignal,
      avgToolsBefore: measuredPairs > 0 ? +(beforeToolsSum / measuredPairs).toFixed(2) : null,
      avgToolsAfter: measuredPairs > 0 ? +(afterToolsSum / measuredPairs).toFixed(2) : null,
      avgOutBefore: measuredPairs > 0 ? Math.round(beforeOutSum / measuredPairs) : null,
      avgOutAfter: measuredPairs > 0 ? Math.round(afterOutSum / measuredPairs) : null,
    },
    sessions: sessionSummaries,
  };
}

function runForkObservation(opts) {
  const args = [
    "run",
    "--session",
    opts.forkSessionID,
    "--fork",
    "--archived",
    "--format",
    "json",
    "--auto",
  ];
  if (opts.model) args.push("--model", opts.model);
  args.push(opts.prompt || "/effective-agents status");

  const started = Date.now();
  const res = spawnSync("opencode", args, {
    encoding: "utf8",
    timeout: opts.timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  const durationSec = +((Date.now() - started) / 1000).toFixed(1);

  let forkedSessionID = null;
  let finalText = "";
  for (const line of (res.stdout || "").split(/\r?\n/)) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const ev = JSON.parse(line);
      if (!forkedSessionID && (ev.sessionID || ev.data?.sessionID)) {
        forkedSessionID = ev.sessionID || ev.data.sessionID;
      }
      if (ev.type === "text" && ev.part?.text) {
        finalText += ev.part.text;
      } else if (ev.type === "session.text.delta" && ev.data?.delta) {
        finalText += ev.data.delta;
      }
    } catch {}
  }

  return {
    exitCode: res.status,
    durationSec,
    forkedSessionID,
    finalText: finalText.trim().slice(0, 600),
    stderr: (res.stderr || "").trim().slice(0, 300),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let forkResult = null;

  if (opts.forkSessionID) {
    forkResult = runForkObservation(opts);
    if (!opts.sessionID && forkResult.forkedSessionID) {
      opts.sessionID = forkResult.forkedSessionID;
    }
  }

  const records = readTelemetry(opts.logPath);
  const report = analyzeTelemetry(records, opts.sessionID);

  if (opts.json) {
    console.log(JSON.stringify({ forkResult, report }, null, 2));
    return;
  }

  if (forkResult) {
    console.log("=== Fork Observation Run ===");
    console.log(JSON.stringify(forkResult, null, 2));
  }

  console.log(`\n=== Telemetry Observer (${opts.logPath}) ===`);
  console.log(
    JSON.stringify(
      {
        totalRecords: report.totalRecords,
        sessionsObserved: report.sessionsObserved,
        patternTotals: report.patternTotals,
        interventionEffectiveness: report.interventionEffectiveness,
      },
      null,
      2,
    ),
  );
  if (report.sessions.length > 0) {
    console.log("\n=== Recent Sessions ===");
    console.table(
      report.sessions.slice(0, opts.limit).map(({ fullSessionID, lastTs, ...row }) => row),
    );
  }
}

main();
