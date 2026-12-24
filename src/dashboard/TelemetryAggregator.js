import fs from "node:fs";
import path from "node:path";
import { DEFAULT_OPENCODE_DB_PATH, OpencodeDbReader } from "./OpencodeDbReader.js";
import {
  classifyStepArchetype,
  compute6hTrendFromSteps,
  computeArchetypeComposition,
  computeGuardUplift,
  computeSessionRadar,
  computeStepAnalytics,
  generateAutoInsights,
  summarizeTrendBucket,
} from "./ObservatoryMetrics.js";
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
      reasoningTokens: 0,
      smallOutputSteps: 0,
      largeOutputSteps: 0,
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
    let minHotTs = 0;
    for (let i = 0; i < bounded.length; i += 1) {
      const ts = safeNum(bounded[i]?.ts);
      if (ts > 0 && (minHotTs === 0 || ts < minHotTs)) minHotTs = ts;
    }
    const stepMeta = this.dbReader ? this.dbReader.loadStepMetaMap(minHotTs) : new Map();
    const aggregated = aggregateTelemetryRecords(bounded, {
      logPath: this.logPath,
      rollupPath: this.rollupPath,
      rollup,
      dbMeta,
      stepMeta,
    });
    this._sig = sig;
    this._cache = aggregated;
    return aggregated;
  }

  /**
   * Return overview payload (global KPIs + filtered KPIs + North Star analytics + archetype composition + dual-granularity trend + insights + sessions).
   */
  getOverview({
    project = "",
    profile = "",
    model = "",
    role = "",
    rangeHours = 0,
    query = "",
    excludeNoise = false,
    granularity = "day",
    archetype = "",
    onlyAlert = false,
  } = {}) {
    const data = this.load();
    const now = Date.now();
    const minTs = rangeHours > 0 ? now - rangeHours * 3600_000 : 0;
    const q = String(query || "").trim().toLowerCase();
    const normRole = role === "main" || role === "sub" ? role : "";
    const normGranularity = granularity === "6h" ? "6h" : "day";
    const normArch = ["batch", "write", "micro", "retry", "light"].includes(archetype) ? archetype : "";

    let noiseExcludedCount = 0;
    const filtered = data.sessions.filter((s) => {
      if (minTs > 0 && s.lastTs < minTs) return false;
      if (project && s.projectName !== project && s.projectDir !== project) return false;
      if (profile && s.profile !== profile) return false;
      if (normRole === "main" && s.isSubagent) return false;
      if (normRole === "sub" && !s.isSubagent) return false;
      if (model) {
        const hasModel = s.model === model || (Array.isArray(s.models) && s.models.includes(model));
        if (!hasModel) return false;
      }
      if (excludeNoise && s.isNoisyAuto) {
        noiseExcludedCount += 1;
        return false;
      }
      if (onlyAlert && s.status !== "alert") return false;
      if (q) {
        const hay = `${s.title || ""} ${s.sessionID} ${s.projectName} ${s.profile} ${s.agent} ${s.model || ""} ${(s.models || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Collect filtered hot steps & EA impacts
    const filteredSteps = [];
    const filteredImpacts = [];
    const archMatchSessions = normArch ? new Set() : null;
    for (const s of filtered) {
      const detail = data.detailsBySession.get(s.sessionID);
      if (detail?.eaImpacts?.length) {
        for (const im of detail.eaImpacts) {
          if (minTs > 0 && im.ts < minTs) continue;
          filteredImpacts.push(im);
        }
      }
      if (!detail || !detail.steps || detail.steps.length === 0) continue;
      for (const st of detail.steps) {
        if (minTs > 0 && st.ts < minTs) continue;
        if (model && (st.model || s.model || "unknown") !== model) continue;
        const stepObj = {
          ...st,
          sessionID: s.sessionID,
          isSubagent: s.isSubagent,
          projectName: s.projectName,
          model: st.model || s.model || "unknown",
        };
        if (normArch && stepObj.archetype === normArch) {
          archMatchSessions.add(s.sessionID);
        }
        filteredSteps.push(stepObj);
      }
    }

    const finalSessions = normArch
      ? filtered.filter((s) => archMatchSessions.has(s.sessionID))
      : filtered;
    const isFiltered = Boolean(project || profile || model || normRole || rangeHours > 0 || q || excludeNoise || onlyAlert || normArch);
    const projectBreakdown = computeProjectBreakdown(finalSessions);
    const dailyTrend = isFiltered
      ? computeDailyTrendFromSteps(filteredSteps, rangeHours)
      : computeDailyTrend(data.byDay, rangeHours, filteredSteps);
    const trendSeries = normGranularity === "6h"
      ? compute6hTrendFromSteps(filteredSteps, rangeHours)
      : dailyTrend;
    const guardUplift = computeGuardUplift(filteredImpacts);
    const rawKpis = isFiltered
      ? ((model || excludeNoise) && filteredSteps.length > 0
          ? computeKpisFromSteps(filteredSteps, finalSessions)
          : computeKpis(finalSessions, filteredSteps))
      : data.globalKpis;
    const kpis = { ...rawKpis, ...guardUplift };
    const periodComparison = computePeriodComparison(filteredSteps, now, rangeHours);
    const sparkBase = dailyTrend.slice(-7);
    const sparklines = {
      stepsPerTurn: sparkBase.map((d) => d.stepsPerTurn || 0),
      avgToolsPerStep: sparkBase.map((d) => d.avgToolsPerStep || 0),
      microStepPct: sparkBase.map((d) => d.microStepPct || 0),
      writeAvgOutput: sparkBase.map((d) => d.writeAvgOutput || d.avgOutputPerStep || 0),
      rawInputPer1kOut: sparkBase.map((d) => d.rawInputPer1kOut || 0),
      cacheHitRatePct: sparkBase.map((d) => d.cacheHitRatePct || 0),
    };
    const insights = generateAutoInsights({
      kpis,
      periodComparison,
      sessions: finalSessions,
      filters: { project, profile, model, role: normRole, rangeHours },
      noiseExcludedCount,
    });

    return {
      generatedAt: now,
      logPath: this.logPath,
      logBytes: data.storage.totalBytes,
      storage: data.storage,
      isFiltered,
      granularity: normGranularity,
      noiseExcludedCount,
      projects: data.projects,
      models: data.models,
      globalKpis: data.globalKpis,
      kpis,
      insights,
      sparklines,
      archetypeComposition: computeArchetypeComposition(filteredSteps),
      projectBreakdown,
      modelComparison: computeModelComparison(filteredSteps, finalSessions),
      roleComparison: computeRoleComparison(filteredSteps, finalSessions),
      periodComparison,
      dailyTrend,
      trendSeries,
      profileComparison: computeProfileComparison(finalSessions),
      sessions: finalSessions,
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

function computeKpis(sessions, steps = null) {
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
  let reasoningTokens = 0;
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
    reasoningTokens += s.reasoningTokens || 0;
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
  const avgReasoningPerStep = totalSteps > 0 ? Math.round(reasoningTokens / totalSteps) : 0;
  const reasoningDenom = outputTokens + reasoningTokens;
  const reasoningRatioPct = reasoningDenom > 0 ? +((reasoningTokens / reasoningDenom) * 100).toFixed(1) : 0;
  const dist = steps && steps.length > 0 ? computeStepAnalytics(steps) : null;
  const stepsPerTurn = totalTurns > 0 ? +(totalSteps / totalTurns).toFixed(1) : (dist ? dist.stepsPerTurn : 0);
  const rawInputPer1kOut = outputTokens > 0 ? Math.round((rawInputTokens / outputTokens) * 1000) : 0;
  const linesPerTurn = totalTurns > 0 ? Math.round((linesAdded + linesDeleted) / totalTurns) : 0;

  return {
    sessions: sessions.length,
    projects: projectNames.size,
    totalTurns,
    totalSteps,
    stepsPerTurn,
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
    reasoningTokens,
    avgOutputPerStep,
    medianOutputPerStep: dist ? dist.medianOutputPerStep : avgOutputPerStep,
    p90OutputPerStep: dist ? dist.p90OutputPerStep : 0,
    writeStepCount: dist ? dist.writeStepCount : 0,
    writeAvgOutput: dist ? dist.writeAvgOutput : avgOutputPerStep,
    writeP90Output: dist ? dist.writeP90Output : 0,
    smallOutputPct: dist ? dist.smallOutputPct : 0,
    largeOutputPct: dist ? dist.largeOutputPct : 0,
    avgReasoningPerStep,
    reasoningRatioPct,
    medianDurationMs: dist ? dist.medianDurationMs : 0,
    rawInputPer1kOut,
    microStepPct: dist ? dist.microStepPct : 0,
    retryStepPct: dist ? dist.retryStepPct : 0,
    mttrSteps: dist ? dist.mttrSteps : 0,
    archetypePcts: dist ? dist.archetypePcts : { batch: 0, write: 0, micro: 0, retry: 0, light: 0 },
    linesPerTurn,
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

function computeKpisFromSteps(steps, sessions) {
  const base = computeKpis(sessions, steps);
  if (!steps || steps.length === 0) return base;
  const n = steps.length;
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
  let reasoningTokens = 0;
  let positiveDeltaInTotal = 0;
  let positiveDeltaInSteps = 0;
  let filesReadCount = 0;
  let filesWrittenCount = 0;
  let linesAdded = 0;
  let linesDeleted = 0;
  const sessionSet = new Set();
  const projectSet = new Set();

  for (const st of steps) {
    if (st.sessionID) sessionSet.add(st.sessionID);
    if (st.projectName && st.projectName !== "untagged") projectSet.add(st.projectName);
    totalTools += safeNum(st.toolCount);
    if (st.batched) batchedSteps += 1;
    if (st.lowEfficiency) lowEffSteps += 1;
    failedTools += safeNum(st.failedToolCount);
    rawInputTokens += safeNum(st.rawInputTokens);
    cacheReadTokens += safeNum(st.cacheReadTokens);
    cacheWriteTokens += safeNum(st.cacheWriteTokens);
    totalInputTokens += safeNum(st.totalInputTokens);
    if (st.hasCacheMeasure ?? (st.cacheReadTokens > 0 || st.cacheWriteTokens > 0)) {
      cacheMeasuredInputTokens += safeNum(st.totalInputTokens);
    }
    outputTokens += safeNum(st.outputTokens);
    reasoningTokens += safeNum(st.reasoningTokens);
    if (st.nextDeltaIn !== null && st.nextDeltaIn > 0) {
      positiveDeltaInTotal += st.nextDeltaIn;
      positiveDeltaInSteps += 1;
    }
    filesReadCount += safeNum(st.filesReadCount);
    filesWrittenCount += safeNum(st.filesWrittenCount);
    linesAdded += safeNum(st.linesAdded);
    linesDeleted += safeNum(st.linesDeleted);
  }
  const dist = computeStepAnalytics(steps);
  return {
    ...base,
    sessions: sessionSet.size || base.sessions,
    projects: projectSet.size || base.projects,
    totalTurns: dist.turns || base.totalTurns,
    totalSteps: n,
    stepsPerTurn: dist.stepsPerTurn,
    totalTools,
    avgToolsPerStep: +(totalTools / n).toFixed(2),
    batchedSteps,
    batchRatePct: +((batchedSteps / n) * 100).toFixed(1),
    lowEffSteps,
    failedTools,
    toolFailRatePct: totalTools > 0 ? +((failedTools / totalTools) * 100).toFixed(1) : 0,
    rawInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalInputTokens,
    outputTokens,
    reasoningTokens,
    avgOutputPerStep: Math.round(outputTokens / n),
    medianOutputPerStep: dist.medianOutputPerStep,
    p90OutputPerStep: dist.p90OutputPerStep,
    writeStepCount: dist.writeStepCount,
    writeAvgOutput: dist.writeAvgOutput,
    writeP90Output: dist.writeP90Output,
    smallOutputPct: dist.smallOutputPct,
    largeOutputPct: dist.largeOutputPct,
    avgReasoningPerStep: dist.avgReasoningPerStep,
    reasoningRatioPct: dist.reasoningRatioPct,
    medianDurationMs: dist.medianDurationMs,
    rawInputPer1kOut: dist.rawInputPer1kOut,
    microStepPct: dist.microStepPct,
    retryStepPct: dist.retryStepPct,
    mttrSteps: dist.mttrSteps,
    archetypePcts: dist.archetypePcts,
    linesPerTurn: dist.turns > 0 ? Math.round((linesAdded + linesDeleted) / dist.turns) : 0,
    avgDeltaInPerStep: positiveDeltaInSteps > 0 ? Math.round(positiveDeltaInTotal / positiveDeltaInSteps) : 0,
    cacheHitRatePct: cacheMeasuredInputTokens > 0 ? +((cacheReadTokens / cacheMeasuredInputTokens) * 100).toFixed(1) : 0,
    filesReadCount,
    filesWrittenCount,
    linesAdded,
    linesDeleted,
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

function computeDailyTrend(byDayMap, rangeHours = 0, hotSteps = []) {
  const keys = Object.keys(byDayMap || {}).sort();
  const limitDays = rangeHours > 0 ? Math.max(1, Math.ceil(rangeHours / 24)) : 30;
  const sliced = keys.slice(-limitDays);
  const stepsByDay = new Map();
  for (const st of hotSteps || []) {
    const dk = formatDayKey(st.ts);
    if (!dk) continue;
    let list = stepsByDay.get(dk);
    if (!list) {
      list = [];
      stepsByDay.set(dk, list);
    }
    list.push(st);
  }
  return sliced.map((day) => {
    const d = byDayMap[day];
    const avgToolsPerStep = d.steps > 0 ? +(d.toolCalls / d.steps).toFixed(2) : 0;
    const batchRatePct = d.steps > 0 ? +((d.batchedSteps / d.steps) * 100).toFixed(1) : 0;
    const cacheHitRatePct = d.cacheMeasuredInputTokens > 0
      ? +((d.cacheReadTokens / d.cacheMeasuredInputTokens) * 100).toFixed(1)
      : 0;
    const avgOutputPerStep = d.steps > 0 ? Math.round(d.outputTokens / d.steps) : 0;
    const reasTok = safeNum(d.reasoningTokens);
    const avgReasoningPerStep = d.steps > 0 ? Math.round(reasTok / d.steps) : 0;
    const denom = d.outputTokens + reasTok;
    const reasoningRatioPct = denom > 0 ? +((reasTok / denom) * 100).toFixed(1) : 0;
    const daySteps = stepsByDay.get(day) || [];
    const dist = daySteps.length > 0 ? computeStepAnalytics(daySteps) : null;
    const stepsPerTurn = d.turns > 0 ? +(d.steps / d.turns).toFixed(1) : (dist ? dist.stepsPerTurn : 0);
    const rawInputPer1kOut = d.outputTokens > 0 ? Math.round((safeNum(d.rawInputTokens) / d.outputTokens) * 1000) : 0;
    return {
      day,
      label: day.slice(5),
      steps: d.steps,
      turns: d.turns,
      stepsPerTurn,
      toolCalls: d.toolCalls,
      avgToolsPerStep,
      batchRatePct,
      cacheHitRatePct,
      totalInputTokens: d.totalInputTokens,
      rawInputTokens: safeNum(d.rawInputTokens),
      outputTokens: d.outputTokens,
      avgOutputPerStep,
      medianOutputPerStep: dist ? dist.medianOutputPerStep : avgOutputPerStep,
      p90OutputPerStep: dist ? dist.p90OutputPerStep : 0,
      writeAvgOutput: dist ? dist.writeAvgOutput : avgOutputPerStep,
      writeP90Output: dist ? dist.writeP90Output : 0,
      smallOutputPct: dist ? dist.smallOutputPct : (d.steps > 0 ? +((safeNum(d.smallOutputSteps) / d.steps) * 100).toFixed(1) : 0),
      largeOutputPct: dist ? dist.largeOutputPct : (d.steps > 0 ? +((safeNum(d.largeOutputSteps) / d.steps) * 100).toFixed(1) : 0),
      reasoningTokens: reasTok,
      avgReasoningPerStep,
      reasoningRatioPct,
      microStepPct: dist ? dist.microStepPct : 0,
      retryStepPct: dist ? dist.retryStepPct : 0,
      rawInputPer1kOut,
      medianDurationMs: dist ? dist.medianDurationMs : 0,
      archetypes: dist ? dist.archetypePcts : { batch: 0, write: 0, micro: 0, retry: 0, light: 0 },
      linesAdded: d.linesAdded,
      linesDeleted: d.linesDeleted,
      eaActionsCount: d.eaActionsCount,
      interventionsCount: d.interventionsCount,
      pruneSavedTokens: d.pruneSavedTokens,
    };
  });
}

function computeDailyTrendFromSteps(steps, rangeHours = 0) {
  if (!steps || steps.length === 0) return [];
  const byDay = new Map();
  for (const st of steps) {
    const dk = formatDayKey(st.ts);
    if (!dk) continue;
    let list = byDay.get(dk);
    if (!list) {
      list = [];
      byDay.set(dk, list);
    }
    list.push(st);
  }
  const limitDays = rangeHours > 0 ? Math.max(1, Math.ceil(rangeHours / 24)) : 30;
  const keys = [...byDay.keys()].sort().slice(-limitDays);
  return keys.map((day) => summarizeTrendBucket(day, day.slice(5), byDay.get(day)));
}

function summarizeStepGroup(label, steps, sessionCount = 0) {
  const n = steps.length;
  if (n === 0) {
    return {
      key: label,
      sessions: sessionCount,
      steps: 0,
      turns: 0,
      stepsPerTurn: 0,
      toolCalls: 0,
      avgToolsPerStep: 0,
      batchRatePct: 0,
      cacheHitRatePct: 0,
      avgOutputPerStep: 0,
      medianOutputPerStep: 0,
      p90OutputPerStep: 0,
      writeAvgOutput: 0,
      writeP90Output: 0,
      smallOutputPct: 0,
      largeOutputPct: 0,
      avgReasoningPerStep: 0,
      reasoningRatioPct: 0,
      microStepPct: 0,
      retryStepPct: 0,
      rawInputPer1kOut: 0,
      medianDurationMs: 0,
    };
  }
  let toolCalls = 0;
  let batched = 0;
  let cacheRead = 0;
  let cacheMeasured = 0;
  let outSum = 0;
  const sessSet = new Set();
  for (const st of steps) {
    if (st.sessionID) sessSet.add(st.sessionID);
    toolCalls += safeNum(st.toolCount);
    if (st.batched) batched += 1;
    cacheRead += safeNum(st.cacheReadTokens);
    if (st.hasCacheMeasure ?? (st.cacheReadTokens > 0 || st.cacheWriteTokens > 0)) {
      cacheMeasured += safeNum(st.totalInputTokens);
    }
    outSum += safeNum(st.outputTokens);
  }
  const dist = computeStepAnalytics(steps);
  return {
    key: label,
    sessions: sessSet.size || sessionCount,
    steps: n,
    turns: dist.turns,
    stepsPerTurn: dist.stepsPerTurn,
    toolCalls,
    avgToolsPerStep: +(toolCalls / n).toFixed(2),
    batchRatePct: +((batched / n) * 100).toFixed(1),
    cacheHitRatePct: cacheMeasured > 0 ? +((cacheRead / cacheMeasured) * 100).toFixed(1) : 0,
    avgOutputPerStep: Math.round(outSum / n),
    medianOutputPerStep: dist.medianOutputPerStep,
    p90OutputPerStep: dist.p90OutputPerStep,
    writeAvgOutput: dist.writeAvgOutput,
    writeP90Output: dist.writeP90Output,
    smallOutputPct: dist.smallOutputPct,
    largeOutputPct: dist.largeOutputPct,
    avgReasoningPerStep: dist.avgReasoningPerStep,
    reasoningRatioPct: dist.reasoningRatioPct,
    microStepPct: dist.microStepPct,
    retryStepPct: dist.retryStepPct,
    rawInputPer1kOut: dist.rawInputPer1kOut,
    medianDurationMs: dist.medianDurationMs,
  };
}

function computeModelComparison(steps, sessions) {
  if (steps && steps.length > 0) {
    const byModel = new Map();
    for (const st of steps) {
      const m = st.model || "unknown";
      let list = byModel.get(m);
      if (!list) {
        list = [];
        byModel.set(m, list);
      }
      list.push(st);
    }
    const rows = [];
    for (const [model, list] of byModel.entries()) {
      rows.push({ model, ...summarizeStepGroup(model, list) });
    }
    rows.sort((a, b) => b.steps - a.steps);
    return rows;
  }
  const byModel = new Map();
  for (const s of sessions || []) {
    const m = s.model || "unknown";
    let list = byModel.get(m);
    if (!list) {
      list = [];
      byModel.set(m, list);
    }
    list.push(s);
  }
  const rows = [];
  for (const [model, list] of byModel.entries()) {
    const k = computeKpis(list);
    rows.push({
      model,
      key: model,
      sessions: list.length,
      steps: k.totalSteps,
      toolCalls: k.totalTools,
      avgToolsPerStep: k.avgToolsPerStep,
      batchRatePct: k.batchRatePct,
      cacheHitRatePct: k.cacheHitRatePct,
      avgOutputPerStep: k.avgOutputPerStep,
      medianOutputPerStep: k.medianOutputPerStep,
      p90OutputPerStep: k.p90OutputPerStep,
      smallOutputPct: k.smallOutputPct,
      largeOutputPct: k.largeOutputPct,
      avgReasoningPerStep: k.avgReasoningPerStep,
      reasoningRatioPct: k.reasoningRatioPct,
      medianDurationMs: k.medianDurationMs,
    });
  }
  rows.sort((a, b) => b.steps - a.steps);
  return rows;
}

function computeRoleComparison(steps, sessions) {
  const mainSteps = [];
  const subSteps = [];
  for (const st of steps || []) {
    if (st.isSubagent) subSteps.push(st);
    else mainSteps.push(st);
  }
  const mainSess = (sessions || []).filter((s) => !s.isSubagent).length;
  const subSess = (sessions || []).filter((s) => s.isSubagent).length;
  return [
    { role: "main", label: "主会话 (MAIN)", ...summarizeStepGroup("main", mainSteps, mainSess) },
    { role: "sub", label: "子 Agent (SUB)", ...summarizeStepGroup("sub", subSteps, subSess) },
  ];
}

function computePeriodComparison(steps, now, rangeHours = 0) {
  if (!steps || steps.length === 0) return null;
  const recentHours = rangeHours > 0 && rangeHours <= 48 ? Math.max(6, Math.floor(rangeHours / 2)) : 24;
  const priorHours = rangeHours > 0 && rangeHours <= 48 ? recentHours : 72;
  const recentStart = now - recentHours * 3600_000;
  const priorStart = recentStart - priorHours * 3600_000;
  const recentSteps = [];
  const priorSteps = [];
  for (const st of steps) {
    if (st.ts >= recentStart) recentSteps.push(st);
    else if (st.ts >= priorStart) priorSteps.push(st);
  }
  if (recentSteps.length === 0 && priorSteps.length === 0) return null;
  return {
    recentLabel: `近 ${recentHours}h`,
    priorLabel: `前 ${priorHours}h`,
    recent: summarizeStepGroup("recent", recentSteps),
    prior: summarizeStepGroup("prior", priorSteps),
  };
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
  const stepMeta = opts.stepMeta instanceof Map ? opts.stepMeta : new Map();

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
      const enrichedBase = applyDbMetadata(
        { ...archivedSummary, archived: true, hasStepDetail: false, partialDetail: false },
        dbMeta.get(sid),
      );
      const enriched = { ...enrichedBase, ...computeSessionRadar(enrichedBase, []) };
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
          day.reasoningTokens += reasTok;
          if (outTok < 100) day.smallOutputSteps += 1;
          if (outTok >= 1000) day.largeOutputSteps += 1;
          day.linesAdded += added;
          day.linesDeleted += deleted;
        }

        const dbStep = ev.messageID ? stepMeta.get(ev.messageID) : null;
        const stepModel = ev.model || dbStep?.model || dbMeta.get(sessionID)?.model || null;
        const stepDurationMs = ev.durationMs !== undefined && ev.durationMs !== null
          ? safeNum(ev.durationMs)
          : (dbStep?.durationMs ?? null);

        const stepObj = {
          index: stepIdx,
          turnIndex: currentTurnIndex,
          ts,
          messageID: ev.messageID || "",
          agent,
          model: stepModel,
          durationMs: stepDurationMs,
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
          hasCacheMeasure: Boolean(hasCacheMeasure),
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
        };
        stepObj.archetype = classifyStepArchetype(stepObj);
        steps.push(stepObj);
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
    const modelCounts = {};
    for (const st of steps) {
      if (st.model) modelCounts[st.model] = (modelCounts[st.model] || 0) + 1;
    }
    const sessionModels = Object.entries(modelCounts).sort((a, b) => b[1] - a[1]).map((e) => e[0]);
    const dominantModel = sessionModels[0] || null;
    const stepDist = computeStepAnalytics(steps);
    const projectDir = bucket.meta.projectDir || "";
    const projectName = projectDir ? path.basename(projectDir) : "untagged";

    const hotSummary = {
      sessionID,
      title: null,
      model: dominantModel,
      models: sessionModels,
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
      medianOutputPerStep: stepDist.medianOutputPerStep,
      p90OutputPerStep: stepDist.p90OutputPerStep,
      smallOutputPct: stepDist.smallOutputPct,
      largeOutputPct: stepDist.largeOutputPct,
      avgReasoningPerStep: stepDist.avgReasoningPerStep,
      reasoningRatioPct: stepDist.reasoningRatioPct,
      medianDurationMs: stepDist.medianDurationMs,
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
    const enrichedBase = applyDbMetadata(merged, dbMeta.get(sessionID));
    const radar = computeSessionRadar(enrichedBase, steps);
    const enriched = { ...enrichedBase, ...radar };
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
  const modelSet = new Set();
  const allHotSteps = [];
  const allImpacts = [];
  let archivedSessionsCount = 0;
  for (const s of sessions) {
    if (s.projectName) projectSet.add(s.projectName);
    if (s.model) modelSet.add(s.model);
    if (Array.isArray(s.models)) {
      for (const m of s.models) if (m) modelSet.add(m);
    }
    if (s.archived && !s.hasStepDetail) archivedSessionsCount += 1;
    const det = detailsBySession.get(s.sessionID);
    if (det?.eaImpacts?.length) {
      for (const im of det.eaImpacts) allImpacts.push(im);
    }
    if (det?.steps?.length) {
      for (const st of det.steps) {
        allHotSteps.push({ ...st, sessionID: s.sessionID, isSubagent: s.isSubagent, projectName: s.projectName, model: st.model || s.model || "unknown" });
      }
    }
  }

  const hotBytes = fileSize(logPath) + fileSize(logPath ? `${logPath}.1` : "");
  const rollupBytes = fileSize(rollupPath);
  const globalGuardUplift = computeGuardUplift(allImpacts);

  return {
    storage: {
      hotBytes,
      rollupBytes,
      totalBytes: hotBytes + rollupBytes,
      compactionCount: rollup?.compactionCount || 0,
      archivedSessionsCount,
    },
    projects: [...projectSet].sort(),
    models: [...modelSet].sort(),
    globalKpis: { ...computeKpis(sessions, allHotSteps), ...globalGuardUplift },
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
