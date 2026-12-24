import fs from "node:fs";
import path from "node:path";

export const ROLLUP_VERSION = 1;

function safeNum(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Derive cold-layer rollup path adjacent to the hot JSONL log.
 * e.g. `/path/effective-agents.jsonl` -> `/path/effective-agents-rollup.json`
 * @param {string | null | undefined} logPath
 * @returns {string | null}
 */
export function deriveRollupPath(logPath) {
  if (!logPath || typeof logPath !== "string") return null;
  if (logPath.endsWith(".jsonl")) {
    return `${logPath.slice(0, -6)}-rollup.json`;
  }
  return `${logPath}.rollup.json`;
}

export function createEmptyRollup() {
  return {
    version: ROLLUP_VERSION,
    updatedAt: 0,
    compactionCount: 0,
    archivedRecordCount: 0,
    /** @type {Record<string, any>} */
    sessions: {},
    /** @type {Record<string, any>} */
    byDay: {},
  };
}

/**
 * Load cold-layer rollup JSON from disk (returns empty rollup on missing/corrupt file).
 * @param {string | null} rollupPath
 */
export function loadRollup(rollupPath) {
  if (!rollupPath || !fs.existsSync(rollupPath)) return createEmptyRollup();
  try {
    const parsed = JSON.parse(fs.readFileSync(rollupPath, "utf8"));
    if (!parsed || typeof parsed !== "object") return createEmptyRollup();
    return {
      version: ROLLUP_VERSION,
      updatedAt: safeNum(parsed.updatedAt),
      compactionCount: safeNum(parsed.compactionCount),
      archivedRecordCount: safeNum(parsed.archivedRecordCount),
      sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
      byDay: parsed.byDay && typeof parsed.byDay === "object" ? parsed.byDay : {},
    };
  } catch {
    return createEmptyRollup();
  }
}

/**
 * Atomically save rollup JSON to disk.
 * @param {string} rollupPath
 * @param {any} rollup
 */
export function saveRollup(rollupPath, rollup) {
  fs.mkdirSync(path.dirname(rollupPath), { recursive: true });
  const tmpPath = `${rollupPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(rollup), "utf8");
  fs.renameSync(tmpPath, rollupPath);
}

export function formatDayKey(ts) {
  if (!ts || !Number.isFinite(ts)) return null;
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function ensureDayBucket(byDay, dayKey) {
  if (!byDay[dayKey]) {
    byDay[dayKey] = {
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
  return byDay[dayKey];
}

/**
 * Merge two daily counter buckets (mutates `target`).
 */
export function mergeDayBucket(target, src) {
  const fields = [
    "steps",
    "turns",
    "toolCalls",
    "batchedSteps",
    "lowEffSteps",
    "failedTools",
    "rawInputTokens",
    "cacheReadTokens",
    "cacheWriteTokens",
    "totalInputTokens",
    "cacheMeasuredInputTokens",
    "outputTokens",
    "reasoningTokens",
    "smallOutputSteps",
    "largeOutputSteps",
    "linesAdded",
    "linesDeleted",
    "eaActionsCount",
    "interventionsCount",
    "pruneSavedTokens",
  ];
  for (const f of fields) {
    target[f] = safeNum(target[f]) + safeNum(src[f]);
  }
  return target;
}

/**
 * Merge an incoming session summary into an existing archived session summary.
 */
export function mergeSessionSummaries(base, incoming) {
  if (!base) return { ...incoming };
  if (!incoming) return { ...base };
  const firstTs = base.firstTs && incoming.firstTs
    ? Math.min(base.firstTs, incoming.firstTs)
    : base.firstTs || incoming.firstTs || 0;
  const lastTs = Math.max(safeNum(base.lastTs), safeNum(incoming.lastTs));
  const steps = safeNum(base.steps) + safeNum(incoming.steps);
  const toolCalls = safeNum(base.toolCalls) + safeNum(incoming.toolCalls);
  const batchedSteps = safeNum(base.batchedSteps) + safeNum(incoming.batchedSteps);
  const cacheReadTokens = safeNum(base.cacheReadTokens) + safeNum(incoming.cacheReadTokens);
  const cacheMeasuredInputTokens =
    safeNum(base.cacheMeasuredInputTokens) + safeNum(incoming.cacheMeasuredInputTokens);

  return {
    ...base,
    ...incoming,
    title: incoming.title || base.title || null,
    projectDir: incoming.projectDir || base.projectDir || "",
    projectName: (incoming.projectName && incoming.projectName !== "untagged")
      ? incoming.projectName
      : (base.projectName || "untagged"),
    parentID: incoming.parentID || base.parentID || null,
    isSubagent: Boolean(base.isSubagent || incoming.isSubagent),
    firstTs,
    lastTs,
    durationSec: firstTs > 0 && lastTs >= firstTs ? Math.round((lastTs - firstTs) / 1000) : 0,
    turns: safeNum(base.turns) + safeNum(incoming.turns),
    steps,
    toolCalls,
    avgToolsPerStep: steps > 0 ? +(toolCalls / steps).toFixed(2) : 0,
    batchedSteps,
    batchRatePct: steps > 0 ? +((batchedSteps / steps) * 100).toFixed(1) : 0,
    lowEffSteps: safeNum(base.lowEffSteps) + safeNum(incoming.lowEffSteps),
    failedTools: safeNum(base.failedTools) + safeNum(incoming.failedTools),
    rawInputTokens: safeNum(base.rawInputTokens) + safeNum(incoming.rawInputTokens),
    cacheReadTokens,
    cacheWriteTokens: safeNum(base.cacheWriteTokens) + safeNum(incoming.cacheWriteTokens),
    totalInputTokens: safeNum(base.totalInputTokens) + safeNum(incoming.totalInputTokens),
    cacheMeasuredInputTokens,
    peakContextTokens: Math.max(safeNum(base.peakContextTokens), safeNum(incoming.peakContextTokens)),
    outputTokens: safeNum(base.outputTokens) + safeNum(incoming.outputTokens),
    reasoningTokens: safeNum(base.reasoningTokens) + safeNum(incoming.reasoningTokens),
    positiveDeltaInTotal: safeNum(base.positiveDeltaInTotal) + safeNum(incoming.positiveDeltaInTotal),
    positiveDeltaInSteps: safeNum(base.positiveDeltaInSteps) + safeNum(incoming.positiveDeltaInSteps),
    avgOutputPerStep: steps > 0 ? Math.round((safeNum(base.outputTokens) + safeNum(incoming.outputTokens)) / steps) : 0,
    avgDeltaInPerStep:
      safeNum(base.positiveDeltaInSteps) + safeNum(incoming.positiveDeltaInSteps) > 0
        ? Math.round(
            (safeNum(base.positiveDeltaInTotal) + safeNum(incoming.positiveDeltaInTotal)) /
              (safeNum(base.positiveDeltaInSteps) + safeNum(incoming.positiveDeltaInSteps)),
          )
        : 0,
    cacheHitRatePct: cacheMeasuredInputTokens > 0
      ? +((cacheReadTokens / cacheMeasuredInputTokens) * 100).toFixed(1)
      : 0,
    filesReadCount: safeNum(base.filesReadCount) + safeNum(incoming.filesReadCount),
    filesWrittenCount: safeNum(base.filesWrittenCount) + safeNum(incoming.filesWrittenCount),
    linesAdded: safeNum(base.linesAdded) + safeNum(incoming.linesAdded),
    linesDeleted: safeNum(base.linesDeleted) + safeNum(incoming.linesDeleted),
    eaActionsCount: safeNum(base.eaActionsCount) + safeNum(incoming.eaActionsCount),
    interventionsCount: safeNum(base.interventionsCount) + safeNum(incoming.interventionsCount),
    pruneCount: safeNum(base.pruneCount) + safeNum(incoming.pruneCount),
    pruneSavedTokens: safeNum(base.pruneSavedTokens) + safeNum(incoming.pruneSavedTokens),
    archived: Boolean(base.archived || incoming.archived),
    hasStepDetail: Boolean(incoming.hasStepDetail),
    partialDetail: Boolean(base.archived && incoming.hasStepDetail),
  };
}

/**
 * Compact a raw hot JSONL log into the cold rollup JSON file.
 * Used by TelemetryRecorder on size-limit rotation so disk stays bounded
 * while global, project, daily, and per-session summary metrics are never lost.
 * @param {string} logPath
 * @param {string | null} [rollupPath]
 * @returns {{ compactedRecords: number, sessionsMerged: number } | null}
 */
export function compactHotLogToRollup(logPath, rollupPath = deriveRollupPath(logPath)) {
  if (!logPath || !rollupPath || !fs.existsSync(logPath)) return null;
  let raw = "";
  try {
    raw = fs.readFileSync(logPath, "utf8");
  } catch {
    return null;
  }
  const lines = raw.split(/\r?\n/);
  const bySession = new Map();
  const hotByDay = {};
  let recordCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line[0] !== "{") continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const sid = rec?.sessionID;
    if (!sid || typeof sid !== "string") continue;
    recordCount += 1;

    let s = bySession.get(sid);
    if (!s) {
      s = {
        sessionID: sid,
        parentID: null,
        isSubagent: false,
        projectDir: "",
        projectName: "untagged",
        agent: "unknown",
        profile: "standard",
        profileCounts: {},
        firstTs: 0,
        lastTs: 0,
        explicitTurns: 0,
        inferredTurns: 0,
        steps: 0,
        toolCalls: 0,
        batchedSteps: 0,
        lowEffSteps: 0,
        failedTools: 0,
        rawInputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalInputTokens: 0,
        cacheMeasuredInputTokens: 0,
        peakContextTokens: 0,
        lastTotalInputTokens: null,
        positiveDeltaInTotal: 0,
        positiveDeltaInSteps: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        filesReadCount: 0,
        filesWrittenCount: 0,
        linesAdded: 0,
        linesDeleted: 0,
        eaActionsCount: 0,
        interventionsCount: 0,
        pruneCount: 0,
        pruneSavedTokens: 0,
      };
      bySession.set(sid, s);
    }

    const ts = safeNum(rec.ts);
    if (ts > 0) {
      if (s.firstTs === 0 || ts < s.firstTs) s.firstTs = ts;
      if (ts > s.lastTs) s.lastTs = ts;
    }
    const dayKey = formatDayKey(ts);
    const day = dayKey ? ensureDayBucket(hotByDay, dayKey) : null;

    if (rec.kind === "session.meta") {
      if (rec.projectDir) {
        s.projectDir = rec.projectDir;
        s.projectName = path.basename(rec.projectDir);
      }
      if (rec.parentID) s.parentID = rec.parentID;
      if (rec.isSubagent) s.isSubagent = true;
    } else if (rec.kind === "turn.started") {
      s.explicitTurns += 1;
      if (day) day.turns += 1;
    } else if (rec.kind === "ea.action") {
      s.eaActionsCount += 1;
      if (day) day.eaActionsCount += 1;
      if (rec.action === "prune-set") {
        s.pruneCount += 1;
        const saved = safeNum(rec.savedTokens);
        s.pruneSavedTokens += saved;
        if (day) day.pruneSavedTokens += saved;
      }
    } else if (rec.kind === "intervention.enforced" || rec.kind === "intervention.shadow") {
      s.interventionsCount += 1;
      if (day) day.interventionsCount += 1;
    } else if (rec.kind === "step.ended") {
      s.steps += 1;
      if (rec.agent) s.agent = rec.agent;
      const prof = rec.profile || "standard";
      s.profileCounts[prof] = (s.profileCounts[prof] || 0) + 1;
      const tc = safeNum(rec.toolCount);
      const ft = safeNum(rec.failedToolCount);
      const totIn = safeNum(rec.totalInputTokens);
      const cr = safeNum(rec.cacheReadTokens);
      const cw = safeNum(rec.cacheWriteTokens);
      const rawIn = rec.rawInputTokens !== undefined ? safeNum(rec.rawInputTokens) : Math.max(0, totIn - cr - cw);
      const outTok = safeNum(rec.outputTokens);
      const reasTok = safeNum(rec.reasoningTokens);
      const fRead = rec.filesReadCount !== undefined ? safeNum(rec.filesReadCount) : (Array.isArray(rec.filesRead) ? rec.filesRead.length : 0);
      const fWrite = rec.filesWrittenCount !== undefined ? safeNum(rec.filesWrittenCount) : (Array.isArray(rec.filesWritten) ? rec.filesWritten.length : 0);
      const added = safeNum(rec.linesAdded);
      const deleted = safeNum(rec.linesDeleted);
      const hasCacheMeasure = rec.rawInputTokens !== undefined || cr > 0 || cw > 0;

      s.toolCalls += tc;
      s.failedTools += ft;
      if (rec.batched) s.batchedSteps += 1;
      if (rec.lowEfficiency) s.lowEffSteps += 1;
      s.rawInputTokens += rawIn;
      s.cacheReadTokens += cr;
      s.cacheWriteTokens += cw;
      s.totalInputTokens += totIn;
      if (hasCacheMeasure) s.cacheMeasuredInputTokens += totIn;
      if (totIn > s.peakContextTokens) s.peakContextTokens = totIn;
      if (s.lastTotalInputTokens !== null) {
        const delta = totIn - s.lastTotalInputTokens;
        if (delta > 0) {
          s.positiveDeltaInTotal += delta;
          s.positiveDeltaInSteps += 1;
        }
      }
      s.lastTotalInputTokens = totIn;
      s.outputTokens += outTok;
      s.reasoningTokens += reasTok;
      s.filesReadCount += fRead;
      s.filesWrittenCount += fWrite;
      s.linesAdded += added;
      s.linesDeleted += deleted;
      if (rec.finish === "stop") s.inferredTurns += 1;

      if (day) {
        day.steps += 1;
        day.toolCalls += tc;
        day.failedTools += ft;
        if (rec.batched) day.batchedSteps += 1;
        if (rec.lowEfficiency) day.lowEffSteps += 1;
        day.rawInputTokens += rawIn;
        day.cacheReadTokens += cr;
        day.cacheWriteTokens += cw;
        day.totalInputTokens += totIn;
        if (hasCacheMeasure) day.cacheMeasuredInputTokens += totIn;
        day.outputTokens += outTok;
        day.reasoningTokens += reasTok;
        if (outTok < 100) day.smallOutputSteps += 1;
        if (outTok >= 1000) day.largeOutputSteps += 1;
        day.linesAdded += added;
        day.linesDeleted += deleted;
      }
    }
  }

  const rollup = loadRollup(rollupPath);
  let sessionsMerged = 0;
  for (const [sid, s] of bySession.entries()) {
    if (s.steps === 0 && s.eaActionsCount === 0) continue;
    const turns = s.explicitTurns > 0 ? s.explicitTurns : Math.max(1, s.inferredTurns);
    const dominantProfile = Object.entries(s.profileCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "standard";
    const summary = {
      sessionID: sid,
      parentID: s.parentID,
      isSubagent: s.isSubagent,
      projectDir: s.projectDir,
      projectName: s.projectName,
      agent: s.agent,
      profile: dominantProfile,
      firstTs: s.firstTs,
      lastTs: s.lastTs,
      durationSec: s.firstTs > 0 && s.lastTs >= s.firstTs ? Math.round((s.lastTs - s.firstTs) / 1000) : 0,
      turns,
      steps: s.steps,
      toolCalls: s.toolCalls,
      avgToolsPerStep: s.steps > 0 ? +(s.toolCalls / s.steps).toFixed(2) : 0,
      batchedSteps: s.batchedSteps,
      batchRatePct: s.steps > 0 ? +((s.batchedSteps / s.steps) * 100).toFixed(1) : 0,
      lowEffSteps: s.lowEffSteps,
      failedTools: s.failedTools,
      rawInputTokens: s.rawInputTokens,
      cacheReadTokens: s.cacheReadTokens,
      cacheWriteTokens: s.cacheWriteTokens,
      totalInputTokens: s.totalInputTokens,
      cacheMeasuredInputTokens: s.cacheMeasuredInputTokens,
      peakContextTokens: s.peakContextTokens,
      outputTokens: s.outputTokens,
      reasoningTokens: s.reasoningTokens,
      positiveDeltaInTotal: s.positiveDeltaInTotal,
      positiveDeltaInSteps: s.positiveDeltaInSteps,
      avgOutputPerStep: s.steps > 0 ? Math.round(s.outputTokens / s.steps) : 0,
      avgDeltaInPerStep:
        s.positiveDeltaInSteps > 0 ? Math.round(s.positiveDeltaInTotal / s.positiveDeltaInSteps) : 0,
      cacheHitRatePct: s.cacheMeasuredInputTokens > 0
        ? +((s.cacheReadTokens / s.cacheMeasuredInputTokens) * 100).toFixed(1)
        : 0,
      filesReadCount: s.filesReadCount,
      filesWrittenCount: s.filesWrittenCount,
      linesAdded: s.linesAdded,
      linesDeleted: s.linesDeleted,
      eaActionsCount: s.eaActionsCount,
      interventionsCount: s.interventionsCount,
      pruneCount: s.pruneCount,
      pruneSavedTokens: s.pruneSavedTokens,
      archived: true,
      hasStepDetail: false,
    };
    rollup.sessions[sid] = mergeSessionSummaries(rollup.sessions[sid], summary);
    rollup.sessions[sid].archived = true;
    rollup.sessions[sid].hasStepDetail = false;
    sessionsMerged += 1;
  }

  for (const [dayKey, bucket] of Object.entries(hotByDay)) {
    const target = ensureDayBucket(rollup.byDay, dayKey);
    mergeDayBucket(target, bucket);
  }

  rollup.updatedAt = Date.now();
  rollup.compactionCount += 1;
  rollup.archivedRecordCount += recordCount;
  saveRollup(rollupPath, rollup);
  return { compactedRecords: recordCount, sessionsMerged };
}
