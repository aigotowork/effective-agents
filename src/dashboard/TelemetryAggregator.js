import fs from "node:fs";
import path from "node:path";
import { DEFAULT_OPENCODE_DB_PATH, OpencodeDbReader } from "./OpencodeDbReader.js";
import {
  deriveRollupPath,
  formatDayKey,
  loadRollup,
  mergeDayBucket,
  mergeSessionSummaries,
} from "../runtime/TelemetryRollup.js";

const MAX_RECORDS_IN_MEMORY = 25_000;

function safeNum(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

function parseJsonlFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  let raw = "";
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const out = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line[0] !== "{") continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // ignore partial/corrupt lines
    }
  }
  return out;
}

function fileSignature(filePath) {
  if (!filePath) return "none";
  try {
    const st = fs.statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

function fileSize(filePath) {
  if (!filePath) return 0;
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function ensureDayBucket(map, dayKey) {
  if (!map[dayKey]) {
    map[dayKey] = {
      day: dayKey,
      steps: 0,
      turns: 0,
      toolCalls: 0,
      batchedSteps: 0,
      lowEffSteps: 0,
      failedTools: 0,
      rawInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalInputTokens: 0,
      cacheMeasuredInputTokens: 0,
      outputTokens: 0,
      linesAdded: 0,
      linesDeleted: 0,
      eaActionsCount: 0,
      interventionsCount: 0,
      pruneSavedTokens: 0,
    };
  }
  return map[dayKey];
}

/**
 * High-efficiency, mtime-cached aggregator for Effective Agents telemetry.
 * Combines:
 *  - Hot layer (`effective-agents.jsonl` + optional `.1` fallback)
 *  - Cold layer (`effective-agents-rollup.json` permanent summaries)
 *  - OpenCode SQLite metadata (`opencode.db` read-only titles, directories, parent links, models)
 */
export class TelemetryAggregator {
  /**
   * @param {string} logPath
   * @param {{ includeRotated?: boolean, rollupPath?: string | null, dbPath?: string | null }} [options]
   */
  constructor(
    logPath,
    {
      includeRotated = true,
      rollupPath = undefined,
      dbPath = DEFAULT_OPENCODE_DB_PATH,
    } = {},
  ) {
    this.logPath = logPath;
    this.includeRotated = includeRotated;
    this.rollupPath = rollupPath === undefined ? deriveRollupPath(logPath) : rollupPath;
    this.dbReader = dbPath ? new OpencodeDbReader(dbPath) : null;
    this._sig = null;
    this._cache = null;
  }

  async ready() {
    if (this.dbReader) {
      await this.dbReader.ready();
    }
  }

  getSignature() {
    const activeSig = fileSignature(this.logPath);
    const rotSig = this.includeRotated ? fileSignature(`${this.logPath}.1`) : "skip";
    const rollupSig = this.rollupPath ? fileSignature(this.rollupPath) : "none";
    const dbSig = this.dbReader ? this.dbReader.getSignature() : "none";
    return `${rotSig}|${activeSig}|${rollupSig}|${dbSig}`;
  }

  /**
   * Load & aggregate all sessions (hot + cold rollup + SQLite metadata), cached by signatures.
   */
  load() {
    const sig = this.getSignature();
    if (this._cache && this._sig === sig) {
      return this._cache;
    }

    const records = [];
    if (this.includeRotated) {
      records.push(...parseJsonlFile(`${this.logPath}.1`));
    }
    records.push(...parseJsonlFile(this.logPath));

    const bounded = records.length > MAX_RECORDS_IN_MEMORY
      ? records.slice(records.length - MAX_RECORDS_IN_MEMORY)
      : records;

    const rollup = this.rollupPath ? loadRollup(this.rollupPath) : null;
    const dbMeta = this.dbReader ? this.dbReader.loadSessionMap() : new Map();
    const aggregated = aggregateTelemetryRecords(bounded, {
      logPath: this.logPath,
      rollupPath: this.rollupPath,
      rollup,
      dbMeta,
    });
    this._sig = sig;
    this._cache = aggregated;
    return aggregated;
  }

  /**
   * Return overview payload (global KPIs + filtered KPIs + project breakdown + daily trend + sessions).
   */
  getOverview({ project = "", profile = "", rangeHours = 0, query = "" } = {}) {
    const data = this.load();
    const now = Date.now();
    const minTs = rangeHours > 0 ? now - rangeHours * 3600_000 : 0;
    const q = String(query || "").trim().toLowerCase();

    const filtered = data.sessions.filter((s) => {
      if (minTs > 0 && s.lastTs < minTs) return false;
      if (project && s.projectName !== project && s.projectDir !== project) return false;
      if (profile && s.profile !== profile) return false;
      if (q) {
        const hay = `${s.title || ""} ${s.sessionID} ${s.projectName} ${s.profile} ${s.agent} ${s.model || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const isFiltered = Boolean(project || profile || rangeHours > 0 || q);
    const projectBreakdown = computeProjectBreakdown(filtered);
    const dailyTrend = computeDailyTrend(data.byDay, rangeHours);

    return {
      generatedAt: now,
      logPath: this.logPath,
      logBytes: data.storage.totalBytes,
      storage: data.storage,
      isFiltered,
      projects: data.projects,
      globalKpis: data.globalKpis,
      kpis: isFiltered ? computeKpis(filtered) : data.globalKpis,
      projectBreakdown,
      dailyTrend,
      profileComparison: computeProfileComparison(filtered),
      sessions: filtered,
    };
  }

  /**
   * Return full step-by-step timeline (or archived summary) for one session.
   */
  getSessionDetail(sessionID) {
    if (!sessionID) return null;
    const data = this.load();
    const detail = data.detailsBySession.get(sessionID);
    if (!detail) return null;
    const children = data.sessions.filter((s) => s.parentID === sessionID);
    return { ...detail, children };
  }
}

function computeKpis(sessions) {
  let totalTurns = 0;
  let totalSteps = 0;
  let totalTools = 0;
  let batchedSteps = 0;
  let lowEffSteps = 0;
  let failedTools = 0;
  let rawInputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let totalInputTokens = 0;
  let cacheMeasuredInputTokens = 0;
  let outputTokens = 0;
  let positiveDeltaInTotal = 0;
  let positiveDeltaInSteps = 0;
  let filesReadCount = 0;
  let filesWrittenCount = 0;
  let linesAdded = 0;
  let linesDeleted = 0;
  let eaActionsCount = 0;
  let interventionsCount = 0;
  let pruneSavedTokens = 0;
  let pruneCount = 0;
  const projectNames = new Set();

  for (const s of sessions) {
    if (s.projectName && s.projectName !== "untagged") projectNames.add(s.projectName);
    totalTurns += s.turns;
    totalSteps += s.steps;
    totalTools += s.toolCalls;
    batchedSteps += s.batchedSteps;
    lowEffSteps += s.lowEffSteps;
    failedTools += s.failedTools;
    rawInputTokens += s.rawInputTokens;
    cacheReadTokens += s.cacheReadTokens;
    cacheWriteTokens += s.cacheWriteTokens;
    totalInputTokens += s.totalInputTokens;
    cacheMeasuredInputTokens += s.cacheMeasuredInputTokens || 0;
    outputTokens += s.outputTokens;
    positiveDeltaInTotal += s.positiveDeltaInTotal || 0;
    positiveDeltaInSteps += s.positiveDeltaInSteps || 0;
    filesReadCount += s.filesReadCount;
    filesWrittenCount += s.filesWrittenCount;
    linesAdded += s.linesAdded;
    linesDeleted += s.linesDeleted;
    eaActionsCount += s.eaActionsCount;
    interventionsCount += s.interventionsCount;
    pruneSavedTokens += s.pruneSavedTokens;
    pruneCount += s.pruneCount;
  }

  const avgToolsPerStep = totalSteps > 0 ? +(totalTools / totalSteps).toFixed(2) : 0;
  const batchRatePct = totalSteps > 0 ? +((batchedSteps / totalSteps) * 100).toFixed(1) : 0;
  const cacheHitRatePct = cacheMeasuredInputTokens > 0
    ? +((cacheReadTokens / cacheMeasuredInputTokens) * 100).toFixed(1)
    : 0;
  const toolFailRatePct = totalTools > 0 ? +((failedTools / totalTools) * 100).toFixed(1) : 0;
  const avgOutputPerStep = totalSteps > 0 ? Math.round(outputTokens / totalSteps) : 0;
  const avgDeltaInPerStep =
    positiveDeltaInSteps > 0 ? Math.round(positiveDeltaInTotal / positiveDeltaInSteps) : 0;

  return {
    sessions: sessions.length,
    projects: projectNames.size,
    totalTurns,
    totalSteps,
    totalTools,
    avgToolsPerStep,
    batchedSteps,
    batchRatePct,
    lowEffSteps,
    failedTools,
    toolFailRatePct,
    rawInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalInputTokens,
    outputTokens,
    avgOutputPerStep,
    avgDeltaInPerStep,
    cacheHitRatePct,
    filesReadCount,
    filesWrittenCount,
    linesAdded,
    linesDeleted,
    eaActionsCount,
    interventionsCount,
    pruneCount,
    pruneSavedTokens,
  };
}

function computeProjectBreakdown(sessions) {
  const byProj = new Map();
  for (const s of sessions) {
    const key = s.projectName || "untagged";
    let list = byProj.get(key);
    if (!list) {
      list = [];
      byProj.set(key, list);
    }
    list.push(s);
  }
  const rows = [];
  for (const [projectName, list] of byProj.entries()) {
    const k = computeKpis(list);
    let lastTs = 0;
    let projectDir = "";
    for (const s of list) {
      if (s.lastTs > lastTs) lastTs = s.lastTs;
      if (!projectDir && s.projectDir) projectDir = s.projectDir;
    }
    rows.push({
      projectName,
      projectDir,
      sessions: list.length,
      turns: k.totalTurns,
      steps: k.totalSteps,
      toolCalls: k.totalTools,
      avgToolsPerStep: k.avgToolsPerStep,
      batchRatePct: k.batchRatePct,
      cacheHitRatePct: k.cacheHitRatePct,
      totalInputTokens: k.totalInputTokens,
      outputTokens: k.outputTokens,
      avgOutputPerStep: k.avgOutputPerStep,
      avgDeltaInPerStep: k.avgDeltaInPerStep,
      linesAdded: k.linesAdded,
      linesDeleted: k.linesDeleted,
      eaActionsCount: k.eaActionsCount,
      interventionsCount: k.interventionsCount,
      pruneSavedTokens: k.pruneSavedTokens,
      lastTs,
    });
  }
  rows.sort((a, b) => b.steps - a.steps || b.lastTs - a.lastTs);
  return rows;
}

function computeDailyTrend(byDayMap, rangeHours = 0) {
  const keys = Object.keys(byDayMap || {}).sort();
  const limitDays = rangeHours > 0 ? Math.max(1, Math.ceil(rangeHours / 24)) : 30;
  const sliced = keys.slice(-limitDays);
  return sliced.map((day) => {
    const d = byDayMap[day];
    const avgToolsPerStep = d.steps > 0 ? +(d.toolCalls / d.steps).toFixed(2) : 0;
    const batchRatePct = d.steps > 0 ? +((d.batchedSteps / d.steps) * 100).toFixed(1) : 0;
    const cacheHitRatePct = d.cacheMeasuredInputTokens > 0
      ? +((d.cacheReadTokens / d.cacheMeasuredInputTokens) * 100).toFixed(1)
      : 0;
    return {
      day,
      steps: d.steps,
      turns: d.turns,
      toolCalls: d.toolCalls,
      avgToolsPerStep,
      batchRatePct,
      cacheHitRatePct,
      totalInputTokens: d.totalInputTokens,
      outputTokens: d.outputTokens,
      linesAdded: d.linesAdded,
      linesDeleted: d.linesDeleted,
      eaActionsCount: d.eaActionsCount,
      interventionsCount: d.interventionsCount,
      pruneSavedTokens: d.pruneSavedTokens,
    };
  });
}

function computeProfileComparison(sessions) {
  const buckets = {
    standard: [],
    sprint: [],
    "sprint-team": [],
  };
  for (const s of sessions) {
    const key = buckets[s.profile] ? s.profile : "standard";
    buckets[key].push(s);
  }
  return Object.entries(buckets).map(([profile, list]) => {
    const k = computeKpis(list);
    return {
      profile,
      sessions: list.length,
      avgStepsPerSession: list.length > 0 ? +(k.totalSteps / list.length).toFixed(1) : 0,
      avgToolsPerStep: k.avgToolsPerStep,
      batchRatePct: k.batchRatePct,
      cacheHitRatePct: k.cacheHitRatePct,
      avgOutputPerStep: k.avgOutputPerStep,
      avgDeltaInPerStep: k.avgDeltaInPerStep,
      linesChanged: k.linesAdded + k.linesDeleted,
    };
  });
}

function applyDbMetadata(summary, dbEntry) {
  if (!dbEntry) return summary;
  const out = { ...summary };
  if (dbEntry.title) out.title = dbEntry.title;
  if (!out.parentID && dbEntry.parentID) {
    out.parentID = dbEntry.parentID;
    out.isSubagent = true;
  }
  if ((!out.projectDir || out.projectName === "untagged") && dbEntry.directory) {
    out.projectDir = dbEntry.directory;
    out.projectName = path.basename(dbEntry.directory) || "untagged";
  }
  if (dbEntry.model && !out.model) {
    out.model = dbEntry.model;
  }
  // Backfill historical sessions that predate line-diff or cache-split telemetry
  if (out.linesAdded === 0 && out.linesDeleted === 0 && (dbEntry.summaryAdditions > 0 || dbEntry.summaryDeletions > 0)) {
    out.linesAdded = dbEntry.summaryAdditions;
    out.linesDeleted = dbEntry.summaryDeletions;
  }
  if (out.cacheReadTokens === 0 && dbEntry.tokensCacheRead > 0) {
    const dbTotalIn = dbEntry.tokensInput + dbEntry.tokensCacheRead + dbEntry.tokensCacheWrite;
    if (dbTotalIn > 0) {
      out.cacheReadTokens = dbEntry.tokensCacheRead;
      out.cacheWriteTokens = dbEntry.tokensCacheWrite;
      out.cacheMeasuredInputTokens = dbTotalIn;
      out.cacheHitRatePct = +((dbEntry.tokensCacheRead / dbTotalIn) * 100).toFixed(1);
    }
  }
  return out;
}

/**
 * Pure aggregation function combining hot JSONL records, cold rollup, and OpenCode SQLite metadata.
 * @param {any[]} records
 * @param {string | { logPath?: string, rollupPath?: string | null, rollup?: any, dbMeta?: Map<string, any> }} [options]
 */
export function aggregateTelemetryRecords(records, options = {}) {
  const opts = typeof options === "string" ? { logPath: options } : (options || {});
  const logPath = opts.logPath || "";
  const rollupPath = opts.rollupPath || null;
  const rollup = opts.rollup || null;
  const dbMeta = opts.dbMeta instanceof Map ? opts.dbMeta : new Map();

  const bySession = new Map();
  const byDay = {};

  // Seed daily trend with cold-layer rollup buckets
  if (rollup?.byDay) {
    for (const [dayKey, bucket] of Object.entries(rollup.byDay)) {
      mergeDayBucket(ensureDayBucket(byDay, dayKey), bucket);
    }
  }

  for (const rec of records) {
    const sid = rec?.sessionID;
    if (!sid || typeof sid !== "string") continue;
    let bucket = bySession.get(sid);
    if (!bucket) {
      bucket = {
        sessionID: sid,
        meta: { projectDir: null, parentID: null, isSubagent: false },
        events: [],
      };
      bySession.set(sid, bucket);
    }
    if (rec.kind === "session.meta") {
      if (rec.projectDir) bucket.meta.projectDir = rec.projectDir;
      if (rec.parentID) bucket.meta.parentID = rec.parentID;
      if (rec.isSubagent) bucket.meta.isSubagent = true;
    } else {
      bucket.events.push(rec);
    }
  }

  const mergedSessionsById = new Map();
  const detailsBySession = new Map();

  // 1. Seed archived sessions from cold rollup
  if (rollup?.sessions) {
    for (const [sid, archivedSummary] of Object.entries(rollup.sessions)) {
      const enriched = applyDbMetadata(
        { ...archivedSummary, archived: true, hasStepDetail: false, partialDetail: false },
        dbMeta.get(sid),
      );
      mergedSessionsById.set(sid, enriched);
      detailsBySession.set(sid, {
        summary: enriched,
        steps: [],
        turns: [],
        markers: [],
        eaImpacts: [],
        toolCounts: {},
        filesRead: [],
        filesWritten: [],
      });
    }
  }

  // 2. Process hot JSONL sessions and merge with any archived base
  for (const [sessionID, bucket] of bySession.entries()) {
    const events = bucket.events;
    if (events.length === 0) continue;
    events.sort((a, b) => safeNum(a.ts) - safeNum(b.ts));

    const steps = [];
    const markers = [];
    const uniqueFilesRead = new Set();
    const uniqueFilesWritten = new Set();
    const toolCounts = {};
    const profileCounts = {};

    let explicitTurns = 0;
    let inferredTurns = 0;
    let currentTurnIndex = 1;
    let pendingTurnAdvance = false;
    let totalTools = 0;
    let batchedSteps = 0;
    let lowEffSteps = 0;
    let failedTools = 0;
    let rawInputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let totalInputTokens = 0;
    let cacheMeasuredInputTokens = 0;
    let peakContextTokens = 0;
    let outputTokens = 0;
    let reasoningTokens = 0;
    let filesReadCount = 0;
    let filesWrittenCount = 0;
    let linesAdded = 0;
    let linesDeleted = 0;
    let eaActionsCount = 0;
    let interventionsCount = 0;
    let pruneSavedTokens = 0;
    let pruneCount = 0;
    let lastAgent = "unknown";
    let firstTs = safeNum(events[0].ts);
    let lastTs = safeNum(events[events.length - 1].ts);

    for (const ev of events) {
      const ts = safeNum(ev.ts);
      if (ts > 0 && (firstTs === 0 || ts < firstTs)) firstTs = ts;
      if (ts > lastTs) lastTs = ts;
      const dayKey = formatDayKey(ts);
      const day = dayKey ? ensureDayBucket(byDay, dayKey) : null;

      if (ev.kind === "turn.started") {
        explicitTurns += 1;
        currentTurnIndex = ev.turnIndex || explicitTurns;
        pendingTurnAdvance = false;
        if (day) day.turns += 1;
        markers.push({
          type: "turn",
          ts,
          stepIndex: steps.length,
          turnIndex: currentTurnIndex,
          label: `Turn ${currentTurnIndex}`,
          profile: ev.profile || "standard",
        });
        continue;
      }

      if (ev.kind === "ea.action") {
        eaActionsCount += 1;
        if (day) day.eaActionsCount += 1;
        if (ev.action === "prune-set") {
          pruneCount += 1;
          const saved = safeNum(ev.savedTokens);
          pruneSavedTokens += saved;
          if (day) day.pruneSavedTokens += saved;
        }
        markers.push({
          type: "ea",
          ts,
          stepIndex: steps.length,
          action: ev.action || "ea",
          label: formatEaActionLabel(ev),
          detail: ev,
        });
        continue;
      }

      if (ev.kind === "intervention.enforced" || ev.kind === "intervention.shadow") {
        interventionsCount += 1;
        if (day) day.interventionsCount += 1;
        markers.push({
          type: "intervention",
          ts,
          stepIndex: steps.length,
          shadow: ev.kind === "intervention.shadow",
          level: safeNum(ev.level),
          pattern: ev.pattern || "guard",
          label: `Guard L${safeNum(ev.level)} · ${ev.pattern || "guard"}`,
          reasons: Array.isArray(ev.reasons) ? ev.reasons : [],
        });
        continue;
      }

      if (ev.kind === "step.ended") {
        if (pendingTurnAdvance && explicitTurns === 0) {
          currentTurnIndex += 1;
          pendingTurnAdvance = false;
        }
        const stepIdx = steps.length + 1;
        const agent = ev.agent || lastAgent || "unknown";
        lastAgent = agent;
        const prof = ev.profile || "standard";
        profileCounts[prof] = (profileCounts[prof] || 0) + 1;

        const toolCount = safeNum(ev.toolCount);
        const failed = safeNum(ev.failedToolCount);
        const outTok = safeNum(ev.outputTokens);
        const reasTok = safeNum(ev.reasoningTokens);
        const totIn = safeNum(ev.totalInputTokens);
        const cacheRead = safeNum(ev.cacheReadTokens);
        const cacheWrite = safeNum(ev.cacheWriteTokens);
        const rawIn = ev.rawInputTokens !== undefined
          ? safeNum(ev.rawInputTokens)
          : Math.max(0, totIn - cacheRead - cacheWrite);
        const hasCacheMeasure = ev.rawInputTokens !== undefined || cacheRead > 0 || cacheWrite > 0;
        const fRead = Array.isArray(ev.filesRead) ? ev.filesRead : [];
        const fWrite = Array.isArray(ev.filesWritten) ? ev.filesWritten : [];
        const fReadCnt = ev.filesReadCount !== undefined ? safeNum(ev.filesReadCount) : fRead.length;
        const fWriteCnt = ev.filesWrittenCount !== undefined ? safeNum(ev.filesWrittenCount) : fWrite.length;
        const added = safeNum(ev.linesAdded);
        const deleted = safeNum(ev.linesDeleted);

        for (const p of fRead) uniqueFilesRead.add(p);
        for (const p of fWrite) uniqueFilesWritten.add(p);
        const names = Array.isArray(ev.toolNames) ? ev.toolNames : [];
        for (const n of names) {
          toolCounts[n] = (toolCounts[n] || 0) + 1;
        }

        totalTools += toolCount;
        failedTools += failed;
        if (ev.batched) batchedSteps += 1;
        if (ev.lowEfficiency) lowEffSteps += 1;
        rawInputTokens += rawIn;
        cacheReadTokens += cacheRead;
        cacheWriteTokens += cacheWrite;
        totalInputTokens += totIn;
        if (hasCacheMeasure) cacheMeasuredInputTokens += totIn;
        if (totIn > peakContextTokens) peakContextTokens = totIn;
        outputTokens += outTok;
        reasoningTokens += reasTok;
        filesReadCount += fReadCnt;
        filesWrittenCount += fWriteCnt;
        linesAdded += added;
        linesDeleted += deleted;
        if (ev.finish === "stop") {
          inferredTurns += 1;
          pendingTurnAdvance = true;
        }

        if (day) {
          day.steps += 1;
          day.toolCalls += toolCount;
          day.failedTools += failed;
          if (ev.batched) day.batchedSteps += 1;
          if (ev.lowEfficiency) day.lowEffSteps += 1;
          day.rawInputTokens += rawIn;
          day.cacheReadTokens += cacheRead;
          day.cacheWriteTokens += cacheWrite;
          day.totalInputTokens += totIn;
          if (hasCacheMeasure) day.cacheMeasuredInputTokens += totIn;
          day.outputTokens += outTok;
          day.linesAdded += added;
          day.linesDeleted += deleted;
        }

        steps.push({
          index: stepIdx,
          turnIndex: currentTurnIndex,
          ts,
          messageID: ev.messageID || "",
          agent,
          mode: ev.mode || "enforce",
          profile: prof,
          flowPhase: ev.flowPhase || null,
          finish: ev.finish || "unknown",
          toolCount,
          toolNames: names,
          failedToolCount: failed,
          batched: Boolean(ev.batched),
          lowEfficiency: Boolean(ev.lowEfficiency),
          exempt: Boolean(ev.exempt),
          rawInputTokens: rawIn,
          cacheReadTokens: cacheRead,
          cacheWriteTokens: cacheWrite,
          totalInputTokens: totIn,
          cacheHitRatePct: totIn > 0 && hasCacheMeasure ? +((cacheRead / totIn) * 100).toFixed(1) : 0,
          inputDeltaTokens: ev.inputDeltaTokens ?? null,
          nextDeltaIn: null,
          outputTokens: outTok,
          reasoningTokens: reasTok,
          filesRead: fRead,
          filesWritten: fWrite,
          filesReadCount: fReadCnt,
          filesWrittenCount: fWriteCnt,
          linesAdded: added,
          linesDeleted: deleted,
          reasons: Array.isArray(ev.reasons) ? ev.reasons : [],
          structuralSignals: Array.isArray(ev.structuralSignals) ? ev.structuralSignals : [],
        });
      }
    }

    if (steps.length === 0 && eaActionsCount === 0) continue;

    // Compute per-step feed into next step (`nextDeltaIn`) and positive-delta averages
    let positiveDeltaInTotal = 0;
    let positiveDeltaInSteps = 0;
    for (let i = 0; i < steps.length; i += 1) {
      if (i + 1 < steps.length) {
        const nextDelta = steps[i + 1].totalInputTokens - steps[i].totalInputTokens;
        steps[i].nextDeltaIn = nextDelta;
        if (nextDelta > 0) {
          positiveDeltaInTotal += nextDelta;
          positiveDeltaInSteps += 1;
        }
      }
      if (steps[i].inputDeltaTokens === null && i > 0) {
        steps[i].inputDeltaTokens = steps[i].totalInputTokens - steps[i - 1].totalInputTokens;
      }
    }
    const turnsTimeline = buildTurnsTimeline(steps);

    const turns = explicitTurns > 0 ? explicitTurns : Math.max(1, inferredTurns);
    const avgToolsPerStep = steps.length > 0 ? +(totalTools / steps.length).toFixed(2) : 0;
    const batchRatePct = steps.length > 0 ? +((batchedSteps / steps.length) * 100).toFixed(1) : 0;
    const cacheHitRatePct = cacheMeasuredInputTokens > 0
      ? +((cacheReadTokens / cacheMeasuredInputTokens) * 100).toFixed(1)
      : 0;
    const dominantProfile = Object.entries(profileCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "standard";
    const projectDir = bucket.meta.projectDir || "";
    const projectName = projectDir ? path.basename(projectDir) : "untagged";

    const hotSummary = {
      sessionID,
      title: null,
      model: null,
      parentID: bucket.meta.parentID,
      isSubagent: bucket.meta.isSubagent,
      projectDir,
      projectName,
      agent: lastAgent,
      profile: dominantProfile,
      firstTs,
      lastTs,
      durationSec: firstTs > 0 && lastTs >= firstTs ? Math.round((lastTs - firstTs) / 1000) : 0,
      turns,
      steps: steps.length,
      toolCalls: totalTools,
      avgToolsPerStep,
      batchedSteps,
      batchRatePct,
      lowEffSteps,
      failedTools,
      rawInputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalInputTokens,
      cacheMeasuredInputTokens,
      peakContextTokens,
      outputTokens,
      reasoningTokens,
      positiveDeltaInTotal,
      positiveDeltaInSteps,
      avgOutputPerStep: steps.length > 0 ? Math.round(outputTokens / steps.length) : 0,
      avgDeltaInPerStep:
        positiveDeltaInSteps > 0 ? Math.round(positiveDeltaInTotal / positiveDeltaInSteps) : 0,
      cacheHitRatePct,
      filesReadCount,
      filesWrittenCount,
      uniqueFilesReadCount: uniqueFilesRead.size,
      uniqueFilesWrittenCount: uniqueFilesWritten.size,
      linesAdded,
      linesDeleted,
      eaActionsCount,
      interventionsCount,
      pruneCount,
      pruneSavedTokens,
      archived: false,
      hasStepDetail: true,
      partialDetail: false,
    };

    const archivedBase = mergedSessionsById.get(sessionID);
    const merged = archivedBase ? mergeSessionSummaries(archivedBase, hotSummary) : hotSummary;
    const enriched = applyDbMetadata(merged, dbMeta.get(sessionID));
    mergedSessionsById.set(sessionID, enriched);

    detailsBySession.set(sessionID, {
      summary: enriched,
      steps,
      turns: turnsTimeline,
      markers,
      eaImpacts: computeEaImpacts(steps, markers),
      toolCounts,
      filesRead: [...uniqueFilesRead],
      filesWritten: [...uniqueFilesWritten],
    });
  }

  const sessions = [...mergedSessionsById.values()];
  sessions.sort((a, b) => b.lastTs - a.lastTs);

  const projectSet = new Set();
  let archivedSessionsCount = 0;
  for (const s of sessions) {
    if (s.projectName) projectSet.add(s.projectName);
    if (s.archived && !s.hasStepDetail) archivedSessionsCount += 1;
  }

  const hotBytes = fileSize(logPath) + fileSize(logPath ? `${logPath}.1` : "");
  const rollupBytes = fileSize(rollupPath);

  return {
    storage: {
      hotBytes,
      rollupBytes,
      totalBytes: hotBytes + rollupBytes,
      compactionCount: rollup?.compactionCount || 0,
      archivedSessionsCount,
    },
    projects: [...projectSet].sort(),
    globalKpis: computeKpis(sessions),
    byDay,
    sessions,
    detailsBySession,
  };
}

function formatEaActionLabel(ev) {
  const act = ev.action || "ea";
  if (act === "prune-set") {
    const pct = ev.savedPct ? ` -${ev.savedPct}%` : "";
    return `/ea-prune${pct}`;
  }
  if (act === "prune-off") return "/ea-prune off";
  if (act === "sprint-on") return "/ea-sprint";
  if (act === "sprint-team-on") return "/ea-team";
  if (act === "profile-standard") return "/ea-standard";
  if (act === "flow-start") return "/ea-flow start";
  if (act === "flow-next") return `/ea-next → ${ev.phase || ""}`.trim();
  if (act === "flow-audit") return `/ea-audit P0=${ev.p0 ?? 0} P1=${ev.p1 ?? 0}`;
  if (act === "flow-spike") return "/ea-spike";
  if (act === "flow-stop") return "/ea-flow stop";
  return `/ea-${act}`;
}

function buildTurnsTimeline(steps) {
  if (!steps || steps.length === 0) return [];
  const byTurn = new Map();
  for (const st of steps) {
    const tIdx = st.turnIndex || 1;
    let b = byTurn.get(tIdx);
    if (!b) {
      b = {
        turnIndex: tIdx,
        stepStart: st.index,
        stepEnd: st.index,
        stepCount: 0,
        firstTs: st.ts,
        lastTs: st.ts,
        startInputTokens: st.totalInputTokens,
        peakInputTokens: st.totalInputTokens,
        endInputTokens: st.totalInputTokens,
        totalInputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        toolCalls: 0,
        linesAdded: 0,
        linesDeleted: 0,
      };
      byTurn.set(tIdx, b);
    }
    b.stepEnd = st.index;
    b.stepCount += 1;
    b.lastTs = st.ts;
    if (st.totalInputTokens > b.peakInputTokens) b.peakInputTokens = st.totalInputTokens;
    b.endInputTokens = st.totalInputTokens;
    b.totalInputTokens += st.totalInputTokens;
    b.cacheReadTokens += st.cacheReadTokens;
    b.outputTokens += st.outputTokens;
    b.reasoningTokens += st.reasoningTokens;
    b.toolCalls += st.toolCount;
    b.linesAdded += st.linesAdded;
    b.linesDeleted += st.linesDeleted;
  }
  const list = [...byTurn.values()].sort((a, b) => a.turnIndex - b.turnIndex);
  for (let i = 0; i < list.length; i += 1) {
    const cur = list[i];
    cur.cacheHitRatePct = cur.totalInputTokens > 0
      ? +((cur.cacheReadTokens / cur.totalInputTokens) * 100).toFixed(1)
      : 0;
    cur.nextTurnDeltaIn = i + 1 < list.length
      ? list[i + 1].startInputTokens - cur.startInputTokens
      : null;
  }
  return list;
}

function computeEaImpacts(steps, markers) {
  const impacts = [];
  for (const m of markers) {
    if (m.type !== "ea" && m.type !== "intervention") continue;
    const idx = m.stepIndex;
    const before = steps.slice(Math.max(0, idx - 3), idx);
    const after = steps.slice(idx, Math.min(steps.length, idx + 3));
    if (before.length === 0 || after.length === 0) continue;
    const avgTools = (arr) => +(arr.reduce((sum, s) => sum + s.toolCount, 0) / arr.length).toFixed(2);
    const avgCtx = (arr) => Math.round(arr.reduce((sum, s) => sum + s.totalInputTokens, 0) / arr.length);
    impacts.push({
      ts: m.ts,
      stepIndex: idx,
      type: m.type,
      label: m.label,
      beforeToolsPerStep: avgTools(before),
      afterToolsPerStep: avgTools(after),
      beforeAvgContext: avgCtx(before),
      afterAvgContext: avgCtx(after),
    });
  }
  return impacts;
}
