import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DashboardServer, renderStaticReportHtml, stopSharedDashboard } from "../src/dashboard/DashboardServer.js";
import { TelemetryAggregator } from "../src/dashboard/TelemetryAggregator.js";
import { EfficiencyCoordinator } from "../src/runtime/EfficiencyCoordinator.js";
import { TelemetryRecorder } from "../src/runtime/TelemetryRecorder.js";
import plugin from "../src/server.js";

test("TelemetryRecorder compacts hot log into cold rollup JSON on rotation without losing summaries", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-rot-"));
  try {
    const logPath = path.join(tmpDir, "telemetry.jsonl");
    const rollupPath = path.join(tmpDir, "telemetry-rollup.json");
    const recorder = new TelemetryRecorder(logPath, { maxBytes: 512 });
    for (let i = 0; i < 65; i += 1) {
      recorder.record({
        kind: "step.ended",
        sessionID: i < 30 ? "ses_old" : "ses_new",
        agent: "build",
        finish: "tool-calls",
        toolCount: 2,
        totalInputTokens: 10000,
        cacheReadTokens: 8000,
        rawInputTokens: 2000,
        outputTokens: 300,
        linesAdded: 5,
        payload: "x".repeat(40),
      });
    }
    assert.ok(fs.existsSync(logPath), "active hot log should exist");
    assert.ok(fs.existsSync(rollupPath), "cold rollup JSON should exist");
    const agg = new TelemetryAggregator(logPath, { dbPath: null });
    const ov = agg.getOverview();
    assert.equal(ov.globalKpis.totalSteps, 65);
    assert.equal(ov.globalKpis.linesAdded, 65 * 5);
    assert.ok(ov.storage.compactionCount >= 1);
    const oldSession = ov.sessions.find((s) => s.sessionID === "ses_old");
    assert.ok(oldSession);
    assert.equal(oldSession.steps, 30);
    assert.equal(oldSession.archived, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("TelemetryAggregator enriches titles, projects, and breakdowns from OpenCode SQLite DB", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-db-"));
  try {
    const dbPath = path.join(tmpDir, "opencode.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT,
        agent TEXT, model TEXT, summary_additions INTEGER, summary_deletions INTEGER,
        tokens_input INTEGER, tokens_output INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER,
        time_created INTEGER, time_updated INTEGER
      );
    `);
    db.prepare(
      "INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      "ses_titled",
      null,
      "修复账单缓存命中率",
      "/repo/billing-core",
      "build",
      JSON.stringify({ id: "gemini-4-neon" }),
      120,
      30,
      2000,
      500,
      18000,
      0,
      Date.now() - 5000,
      Date.now(),
    );
    db.close();

    const logPath = path.join(tmpDir, "effective-agents.jsonl");
    fs.writeFileSync(
      logPath,
      JSON.stringify({
        ts: Date.now() - 1000,
        kind: "step.ended",
        sessionID: "ses_titled",
        agent: "build",
        finish: "stop",
        toolCount: 4,
        batched: true,
        totalInputTokens: 20000,
        outputTokens: 500,
      }) + "\n",
      "utf8",
    );

    const agg = new TelemetryAggregator(logPath, { dbPath });
    const ov = agg.getOverview();
    assert.equal(ov.sessions.length, 1);
    const s = ov.sessions[0];
    assert.equal(s.title, "修复账单缓存命中率");
    assert.equal(s.projectName, "billing-core");
    assert.equal(s.model, "gemini-4-neon");
    assert.equal(s.linesAdded, 120);
    assert.equal(s.cacheHitRatePct, 90);
    assert.equal(ov.projectBreakdown.length, 1);
    assert.equal(ov.projectBreakdown[0].projectName, "billing-core");
    assert.equal(ov.dailyTrend.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("EfficiencyCoordinator records file/line metrics, cache split, turns, and EA actions into JSONL", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-tel-"));
  try {
    const logPath = path.join(tmpDir, "effective-agents.jsonl");
    const coordinator = new EfficiencyCoordinator({
      telemetryLogPath: logPath,
      projectDir: "/workspace/demo-app",
    });

    coordinator.handleEvent({ type: "session.created", data: { sessionID: "ses_main" } });
    coordinator.handlePromptHook({ sessionID: "ses_main", prompt: { text: "Implement billing" } });
    coordinator.executeCommand("ses_main", "sprint");

    coordinator.handleEvent({ type: "session.step.started", data: { sessionID: "ses_main", assistantMessageID: "m1", agent: "build", model: { id: "gemini-4-neon" } } });
    coordinator.handleEvent({
      type: "session.tool.called",
      data: { sessionID: "ses_main", assistantMessageID: "m1", id: "c1", name: "read", input: { path: "src/a.js" } },
    });
    coordinator.handleEvent({
      type: "session.tool.called",
      data: {
        sessionID: "ses_main",
        assistantMessageID: "m1",
        id: "c2",
        name: "edit",
        input: { path: "src/a.js", oldString: "const x = 1;", newString: "const x = 1;\nconst y = 2;\nconst z = 3;" },
      },
    });
    coordinator.handleEvent({
      type: "session.tool.called",
      data: {
        sessionID: "ses_main",
        assistantMessageID: "m1",
        id: "c3",
        name: "write",
        input: { path: "src/b.js", content: "export const a = 1;\nexport const b = 2;" },
      },
    });
    coordinator.handleEvent({
      type: "session.step.ended",
      data: {
        sessionID: "ses_main",
        assistantMessageID: "m1",
        finish: "tool-calls",
        tokens: { input: 2000, output: 800, reasoning: 150, cache: { read: 18000, write: 500 } },
      },
    });

    const agg = new TelemetryAggregator(logPath, { dbPath: null });
    const ov = agg.getOverview();
    assert.equal(ov.sessions.length, 1);
    const s = ov.sessions[0];
    assert.equal(s.projectName, "demo-app");
    assert.equal(s.profile, "sprint");
    assert.equal(s.turns, 1);
    assert.equal(s.steps, 1);
    assert.equal(s.toolCalls, 3);
    assert.equal(s.filesReadCount, 1);
    assert.equal(s.filesWrittenCount, 2);
    assert.equal(s.linesAdded, 4); // +2 from edit, +2 from write
    assert.equal(s.linesDeleted, 0);
    assert.equal(s.cacheReadTokens, 18000);
    assert.equal(s.totalInputTokens, 20500);
    assert.ok(s.cacheHitRatePct > 85);
    assert.equal(s.eaActionsCount, 1);

    const detail = agg.getSessionDetail("ses_main");
    assert.equal(detail.steps.length, 1);
    assert.equal(detail.steps[0].model, "gemini-4-neon");
    assert.equal(detail.markers.filter((m) => m.type === "ea").length, 1);
    assert.deepEqual(detail.filesWritten.sort(), ["src/a.js", "src/b.js"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("DashboardServer serves UI, overview/session JSON, static HTML report, and native /ea-dashboard command", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-dash-"));
  try {
    const logPath = path.join(tmpDir, "effective-agents.jsonl");
    const now = Date.now();
    const lines = [
      { ts: now - 5000, kind: "session.meta", sessionID: "ses_d1", projectDir: "/repo/alpha" },
      { ts: now - 4900, kind: "turn.started", sessionID: "ses_d1", turnIndex: 1, stepIndex: 0, profile: "standard" },
      { ts: now - 4000, kind: "step.ended", sessionID: "ses_d1", profile: "standard", agent: "build", finish: "tool-calls", totalInputTokens: 20000, cacheReadTokens: 15000, rawInputTokens: 5000, outputTokens: 600, toolCount: 1, toolNames: ["read"], filesReadCount: 1, filesRead: ["a.js"] },
      { ts: now - 3500, kind: "ea.action", sessionID: "ses_d1", action: "prune-set", stepIndex: 1, savedTokens: 12000, savedPct: 60 },
      { ts: now - 3000, kind: "step.ended", sessionID: "ses_d1", profile: "sprint", agent: "build", finish: "stop", totalInputTokens: 8000, cacheReadTokens: 6000, rawInputTokens: 2000, outputTokens: 900, toolCount: 4, batched: true, toolNames: ["edit", "edit", "write", "shell"], filesWrittenCount: 3, filesWritten: ["a.js", "b.js", "c.js"], linesAdded: 45, linesDeleted: 10 },
      { ts: now - 2500, kind: "turn.started", sessionID: "ses_d1", turnIndex: 2, stepIndex: 2, profile: "sprint" },
      { ts: now - 2000, kind: "step.ended", sessionID: "ses_d1", profile: "sprint", agent: "build", finish: "stop", totalInputTokens: 14000, cacheReadTokens: 11000, rawInputTokens: 3000, outputTokens: 1200, toolCount: 2, toolNames: ["read", "edit"], filesReadCount: 1, filesWrittenCount: 1, linesAdded: 10, linesDeleted: 2 },
    ];
    fs.writeFileSync(logPath, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");

    const srv = new DashboardServer({ logPath, host: "127.0.0.1", port: 0, dbPath: null });
    const info = await srv.start();
    try {
      const htmlRes = await fetch(`${info.url}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(html, /Effective Agents · Telemetry/);

      const ovRes = await fetch(`${info.url}/api/overview`);
      assert.equal(ovRes.status, 200);
      const ov = await ovRes.json();
      assert.equal(ov.sessions.length, 1);
      assert.equal(ov.kpis.pruneSavedTokens, 12000);
      assert.equal(ov.kpis.linesAdded, 55);
      assert.equal(ov.kpis.avgOutputPerStep, 900);
      assert.equal(ov.kpis.avgDeltaInPerStep, 6000);

      const detRes = await fetch(`${info.url}/api/session/ses_d1`);
      assert.equal(detRes.status, 200);
      const det = await detRes.json();
      assert.equal(det.steps.length, 3);
      assert.equal(det.steps[0].nextDeltaIn, -12000);
      assert.equal(det.steps[1].nextDeltaIn, 6000);
      assert.equal(det.steps[2].nextDeltaIn, null);
      assert.equal(det.summary.avgOutputPerStep, 900);
      assert.equal(det.summary.avgDeltaInPerStep, 6000);
      assert.equal(det.turns.length, 2);
      assert.equal(det.turns[0].outputTokens, 1500);
      assert.equal(det.turns[0].nextTurnDeltaIn, -6000);
      assert.equal(det.turns[1].outputTokens, 1200);
      assert.equal(det.eaImpacts.length, 1);
      assert.equal(det.eaImpacts[0].afterToolsPerStep, 3);

      const staticHtml = renderStaticReportHtml(logPath, { dbPath: null });
      assert.match(staticHtml, /window\.__EA_STATIC_SNAPSHOT__/);
    } finally {
      await srv.stop();
    }

    // Native /ea-dashboard command lifecycle in src/server.js
    const registered = [];
    const synthetics = [];
    const fakeCtx = {
      location: { directory: tmpDir, workspaceID: "ws-dash" },
      options: { projectDir: tmpDir, telemetryLogPath: logPath },
      event: { subscribe: () => (async function* () {})() },
      session: {
        hook: async () => ({ dispose() {} }),
        synthetic: async (input) => synthetics.push(input),
        prompt: async () => {},
      },
      command: {
        transform: async (cb) => {
          cb({ add: (def) => registered.push(def) });
          return { dispose() {} };
        },
      },
    };
    const cleanup = await plugin.setup(fakeCtx);
    try {
      const dashCmd = registered.find((c) => c.name === "ea-dashboard");
      assert.ok(dashCmd, "ea-dashboard command should be registered");
      await dashCmd.execute({ sessionID: "ses_d1", prompt: { text: "--port 0" }, delivery: "steer" });
      assert.match(synthetics[0].text, /效能遥测面板已启动：http:\/\//);
      assert.equal(synthetics[0].resume, false);

      await dashCmd.execute({ sessionID: "ses_d1", prompt: { text: "status" }, delivery: "steer" });
      assert.match(synthetics[1].text, /运行中/);

      await dashCmd.execute({ sessionID: "ses_d1", prompt: { text: "stop" }, delivery: "steer" });
      assert.match(synthetics[2].text, /已停止/);
    } finally {
      await stopSharedDashboard();
      await cleanup();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("TelemetryAggregator supports model/role filtering, step-level distribution, filtered daily trend, and period comparison", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-cmp-"));
  try {
    const logPath = path.join(tmpDir, "effective-agents.jsonl");
    const now = Date.now();
    const dayMs = 86_400_000;
    const lines = [
      { ts: now - 2 * dayMs, kind: "session.meta", sessionID: "ses_main", projectDir: "/repo/app" },
      { ts: now - 2 * dayMs + 1000, kind: "step.ended", sessionID: "ses_main", model: "gpt-6-astra", durationMs: 5000, agent: "build", finish: "tool-calls", totalInputTokens: 20000, cacheReadTokens: 10000, rawInputTokens: 10000, outputTokens: 200, reasoningTokens: 10, toolCount: 2, batched: true },
      { ts: now - 2 * dayMs + 2000, kind: "step.ended", sessionID: "ses_main", model: "gemini-4-neon", durationMs: 12000, agent: "build", finish: "tool-calls", totalInputTokens: 25000, cacheReadTokens: 18000, rawInputTokens: 7000, outputTokens: 1200, reasoningTokens: 400, toolCount: 4, batched: true },
      { ts: now - 3600_000, kind: "step.ended", sessionID: "ses_main", model: "gemini-4-neon", durationMs: 15000, agent: "build", finish: "stop", totalInputTokens: 30000, cacheReadTokens: 24000, rawInputTokens: 6000, outputTokens: 1500, reasoningTokens: 500, toolCount: 3, batched: true },
      { ts: now - 3500_000, kind: "session.meta", sessionID: "ses_sub", projectDir: "/repo/app", parentID: "ses_main", isSubagent: true },
      { ts: now - 3000_000, kind: "step.ended", sessionID: "ses_sub", model: "gemini-4-neon", durationMs: 8000, agent: "build", finish: "tool-calls", totalInputTokens: 15000, cacheReadTokens: 12000, rawInputTokens: 3000, outputTokens: 80, reasoningTokens: 320, toolCount: 5, batched: true },
    ];
    fs.writeFileSync(logPath, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");

    const agg = new TelemetryAggregator(logPath, { dbPath: null });
    const all = agg.getOverview();
    assert.deepEqual(all.models, ["gemini-4-neon", "gpt-6-astra"]);
    assert.equal(all.modelComparison.length, 2);
    assert.equal(all.modelComparison[0].model, "gemini-4-neon");
    assert.equal(all.modelComparison[0].steps, 3);
    assert.equal(all.modelComparison[1].model, "gpt-6-astra");
    assert.equal(all.modelComparison[1].steps, 1);

    // Filter strictly to gemini-4-neon (excludes Astra even inside mixed ses_main)
    const gem = agg.getOverview({ model: "gemini-4-neon" });
    assert.equal(gem.kpis.totalSteps, 3);
    assert.equal(gem.kpis.medianOutputPerStep, 1200);
    assert.equal(gem.kpis.smallOutputPct, 33.3);
    assert.equal(gem.kpis.largeOutputPct, 66.7);
    assert.equal(gem.kpis.reasoningRatioPct, 30.5);
    assert.equal(gem.kpis.medianDurationMs, 12000);
    assert.equal(gem.dailyTrend.reduce((s, d) => s + d.steps, 0), 3);
    assert.ok(gem.periodComparison);
    assert.equal(gem.periodComparison.recent.steps, 2);
    assert.equal(gem.periodComparison.prior.steps, 1);

    // Filter to SUB only
    const sub = agg.getOverview({ model: "gemini-4-neon", role: "sub" });
    assert.equal(sub.sessions.length, 1);
    assert.equal(sub.kpis.totalSteps, 1);
    assert.equal(sub.kpis.smallOutputPct, 100);
    assert.equal(sub.kpis.reasoningRatioPct, 80);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Observatory analytics: 5 archetypes, North Star KPIs, noise filtering, 6h granularity, insights, and session radar", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-obs-"));
  try {
    const logPath = path.join(tmpDir, "effective-agents.jsonl");
    const now = Date.now();
    const lines = [
      // Healthy interactive session
      { ts: now - 7200_000, kind: "session.meta", sessionID: "ses_good", projectDir: "/repo/core" },
      { ts: now - 7100_000, kind: "turn.started", sessionID: "ses_good", turnIndex: 1 },
      { ts: now - 7000_000, kind: "step.ended", sessionID: "ses_good", model: "gemini-4-neon", agent: "build", finish: "tool-calls", totalInputTokens: 20000, cacheReadTokens: 16000, rawInputTokens: 4000, outputTokens: 120, toolCount: 4, batched: true, toolNames: ["read", "read", "grep", "glob"] },
      { ts: now - 6900_000, kind: "step.ended", sessionID: "ses_good", model: "gemini-4-neon", agent: "build", finish: "tool-calls", totalInputTokens: 24000, cacheReadTokens: 20000, rawInputTokens: 4000, outputTokens: 2000, toolCount: 1, toolNames: ["edit"], filesWrittenCount: 1, linesAdded: 40, linesDeleted: 5 },
      { ts: now - 6800_000, kind: "step.ended", sessionID: "ses_good", model: "gemini-4-neon", agent: "build", finish: "stop", totalInputTokens: 25000, cacheReadTokens: 22000, rawInputTokens: 3000, outputTokens: 80, toolCount: 0 },
      // Alert session with retries and micro-steps
      { ts: now - 30_000, kind: "session.meta", sessionID: "ses_alert", projectDir: "/repo/core" },
      { ts: now - 25_000, kind: "step.ended", sessionID: "ses_alert", model: "gemini-4-neon", agent: "build", finish: "tool-calls", totalInputTokens: 10000, cacheReadTokens: 5000, rawInputTokens: 5000, outputTokens: 60, toolCount: 1, toolNames: ["read"] },
      { ts: now - 20_000, kind: "step.ended", sessionID: "ses_alert", model: "gemini-4-neon", agent: "build", finish: "tool-calls", totalInputTokens: 11000, cacheReadTokens: 5000, rawInputTokens: 6000, outputTokens: 50, toolCount: 1, failedToolCount: 1, toolNames: ["shell"] },
      { ts: now - 15_000, kind: "step.ended", sessionID: "ses_alert", model: "gemini-4-neon", agent: "build", finish: "tool-calls", totalInputTokens: 12000, cacheReadTokens: 6000, rawInputTokens: 6000, outputTokens: 55, toolCount: 1, failedToolCount: 1, toolNames: ["shell"] },
      // Noisy automated single-tool session (no code changes, low output)
      { ts: now - 3600_000, kind: "session.meta", sessionID: "ses_auto", projectDir: "/repo/core" },
      { ts: now - 3500_000, kind: "step.ended", sessionID: "ses_auto", model: "gpt-6-astra", agent: "build", finish: "tool-calls", totalInputTokens: 8000, cacheReadTokens: 6000, rawInputTokens: 2000, outputTokens: 120, toolCount: 1, toolNames: ["execute"] },
      { ts: now - 3400_000, kind: "step.ended", sessionID: "ses_auto", model: "gpt-6-astra", agent: "build", finish: "stop", totalInputTokens: 9000, cacheReadTokens: 7000, rawInputTokens: 2000, outputTokens: 100, toolCount: 1, toolNames: ["execute"] },
    ];
    fs.writeFileSync(logPath, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");

    const agg = new TelemetryAggregator(logPath, { dbPath: null });
    const all = agg.getOverview({ granularity: "6h" });
    assert.equal(all.sessions.length, 3);
    assert.equal(all.granularity, "6h");
    assert.ok(all.trendSeries.length >= 1);
    assert.ok(all.insights.headline.includes("每轮"));
    assert.ok(all.sparklines.stepsPerTurn.length >= 1);
    assert.ok(all.archetypeComposition.byModel.length === 2);

    const goodSess = all.sessions.find((s) => s.sessionID === "ses_good");
    assert.deepEqual(goodSess.archetypeStrip, ["B", "W", "L"]);
    const alertSess = all.sessions.find((s) => s.sessionID === "ses_alert");
    assert.equal(alertSess.status, "alert");
    assert.deepEqual(alertSess.archetypeStrip, ["M", "R", "R"]);
    const autoSess = all.sessions.find((s) => s.sessionID === "ses_auto");
    assert.equal(autoSess.isNoisyAuto, true);

    // Exclude noisy automated sessions
    const clean = agg.getOverview({ excludeNoise: true });
    assert.equal(clean.sessions.length, 2);
    assert.equal(clean.noiseExcludedCount, 1);
    assert.ok(clean.kpis.writeAvgOutput >= 2000);
    assert.ok(clean.kpis.rawInputPer1kOut > 0);

    // Filter to alert sessions only
    const alerts = agg.getOverview({ onlyAlert: true });
    assert.equal(alerts.sessions.length, 1);
    assert.equal(alerts.sessions[0].sessionID, "ses_alert");

    // Filter by archetype
    const retries = agg.getOverview({ archetype: "retry" });
    assert.equal(retries.sessions.length, 1);
    assert.equal(retries.sessions[0].sessionID, "ses_alert");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
