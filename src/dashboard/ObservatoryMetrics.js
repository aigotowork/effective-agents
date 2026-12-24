import { formatDayKey } from "../runtime/TelemetryRollup.js";

const WRITE_TOOL_NAMES = new Set([
  "write",
  "edit",
  "patch",
  "apply_patch",
  "multiedit",
  "notebook_edit",
]);

const BATCH_TOOL_NAMES = new Set([
  "subagent",
  "browser_batch",
]);

function safeNum(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

export function percentile(sortedArr, p) {
  if (!sortedArr || sortedArr.length === 0) return 0;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.floor((sortedArr.length - 1) * p)));
  return sortedArr[idx];
}

export function isWriteOrDeliveryStep(step) {
  if (!step) return false;
  if (safeNum(step.filesWrittenCount) > 0 || safeNum(step.linesAdded) > 0 || safeNum(step.linesDeleted) > 0) {
    return true;
  }
  const names = Array.isArray(step.toolNames) ? step.toolNames : [];
  for (const n of names) {
    if (WRITE_TOOL_NAMES.has(String(n).toLowerCase())) return true;
  }
  if (step.finish === "stop" && safeNum(step.outputTokens) >= 100) return true;
  return false;
}

/**
 * Classify a single model step into one of 5 mutually exclusive execution archetypes:
 *  - retry : failed tool(s) or flat-input anomaly
 *  - batch : parallel batched step (>= 2 tools, script batch, or subagent/compound dispatch)
 *  - write : single-tool write/edit or high-output delivery (>= 1k output or final stop >= 200)
 *  - micro : single-tool low-output (< 300 tok) serial probe/tweak (core anti-pattern)
 *  - light : pure text / short confirmation / other
 * @param {any} step
 * @returns {"retry" | "batch" | "write" | "micro" | "light"}
 */
export function classifyStepArchetype(step) {
  if (!step) return "light";
  const signals = Array.isArray(step.structuralSignals) ? step.structuralSignals : [];
  if (safeNum(step.failedToolCount) > 0 || signals.includes("flat-input")) {
    return "retry";
  }
  const names = Array.isArray(step.toolNames) ? step.toolNames : [];
  const hasCompoundBatch = names.some((n) => BATCH_TOOL_NAMES.has(String(n).toLowerCase()));
  if (step.batched || safeNum(step.toolCount) >= 2 || hasCompoundBatch) {
    return "batch";
  }
  const hasWrite = safeNum(step.filesWrittenCount) > 0
    || safeNum(step.linesAdded) > 0
    || safeNum(step.linesDeleted) > 0
    || names.some((n) => WRITE_TOOL_NAMES.has(String(n).toLowerCase()));
  const outTok = safeNum(step.outputTokens);
  if (hasWrite || outTok >= 1000 || (step.finish === "stop" && outTok >= 200)) {
    return "write";
  }
  if (safeNum(step.toolCount) === 1 && outTok < 300) {
    return "micro";
  }
  return "light";
}

export const ARCHETYPE_CODE = {
  batch: "B",
  write: "W",
  micro: "M",
  retry: "R",
  light: "L",
};

export function format6hBucketKey(ts) {
  if (!ts || !Number.isFinite(ts)) return null;
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(Math.floor(d.getHours() / 6) * 6).padStart(2, "0");
  return `${y}-${m}-${day} ${h}:00`;
}

/**
 * Detect short or automated single-tool sessions (e.g., automated site-crawling executors)
 * that can skew interactive engineering metrics when mixed into global averages.
 * @param {any} session
 * @returns {boolean}
 */
export function isNoisyAutoSession(session) {
  if (!session) return false;
  if (session.isSubagent) return false;
  if (safeNum(session.failedTools) > 0 || safeNum(session.eaActionsCount) > 0 || safeNum(session.interventionsCount) > 0) {
    return false;
  }
  const steps = safeNum(session.steps);
  const lines = safeNum(session.linesAdded) + safeNum(session.linesDeleted);
  if (steps < 3 && lines === 0) return true;
  if (lines === 0 && safeNum(session.avgToolsPerStep) <= 1.1 && safeNum(session.avgOutputPerStep) < 250) {
    return true;
  }
  return false;
}

/**
 * Compute step-level distribution, execution archetypes, write-step throughput, cost leverage, and MTTR.
 * @param {any[]} steps
 */
export function computeStepAnalytics(steps) {
  const empty = {
    steps: 0,
    turns: 0,
    stepsPerTurn: 0,
    medianOutputPerStep: 0,
    p90OutputPerStep: 0,
    smallOutputPct: 0,
    largeOutputPct: 0,
    writeStepCount: 0,
    writeAvgOutput: 0,
    writeP90Output: 0,
    avgReasoningPerStep: 0,
    reasoningRatioPct: 0,
    medianDurationMs: 0,
    rawInputPer1kOut: 0,
    microStepPct: 0,
    retryStepPct: 0,
    mttrSteps: 0,
    archetypeCounts: { batch: 0, write: 0, micro: 0, retry: 0, light: 0 },
    archetypePcts: { batch: 0, write: 0, micro: 0, retry: 0, light: 0 },
  };
  if (!steps || steps.length === 0) return empty;

  const n = steps.length;
  const outs = new Array(n);
  const writeOuts = [];
  const durs = [];
  const turnKeys = new Set();
  const counts = { batch: 0, write: 0, micro: 0, retry: 0, light: 0 };
  let smallCnt = 0;
  let largeCnt = 0;
  let totalOut = 0;
  let totalReas = 0;
  let totalRawIn = 0;
  let measuredRawIn = 0;
  let measuredOut = 0;

  // Track recovery steps (MTTR) per session
  const bySess = new Map();
  for (let i = 0; i < n; i += 1) {
    const st = steps[i];
    const o = safeNum(st.outputTokens);
    const r = safeNum(st.reasoningTokens);
    const rawIn = safeNum(st.rawInputTokens);
    outs[i] = o;
    totalOut += o;
    totalReas += r;
    totalRawIn += rawIn;
    if (st.hasCacheMeasure ?? (safeNum(st.cacheReadTokens) > 0 || safeNum(st.cacheWriteTokens) > 0)) {
      measuredRawIn += rawIn;
      measuredOut += o;
    }
    if (o < 100) smallCnt += 1;
    if (o >= 1000) largeCnt += 1;
    if (isWriteOrDeliveryStep(st)) writeOuts.push(o);
    if (st.durationMs !== null && st.durationMs !== undefined && st.durationMs >= 0 && st.durationMs < 600_000) {
      durs.push(st.durationMs);
    }
    const arch = st.archetype || classifyStepArchetype(st);
    counts[arch] = (counts[arch] || 0) + 1;
    if (st.sessionID) {
      turnKeys.add(`${st.sessionID}:${st.turnIndex || 1}`);
      let arr = bySess.get(st.sessionID);
      if (!arr) {
        arr = [];
        bySess.set(st.sessionID, arr);
      }
      arr.push(arch);
    }
  }

  let recoveryTotal = 0;
  let recoveryEvents = 0;
  for (const seq of bySess.values()) {
    let streak = 0;
    for (const a of seq) {
      if (a === "retry") {
        streak += 1;
      } else if (streak > 0) {
        recoveryTotal += streak;
        recoveryEvents += 1;
        streak = 0;
      }
    }
  }

  outs.sort((a, b) => a - b);
  writeOuts.sort((a, b) => a - b);
  durs.sort((a, b) => a - b);
  const denom = totalOut + totalReas;
  const turns = turnKeys.size;
  const writeSum = writeOuts.reduce((s, v) => s + v, 0);

  return {
    steps: n,
    turns,
    stepsPerTurn: turns > 0 ? +(n / turns).toFixed(1) : 0,
    medianOutputPerStep: Math.round(percentile(outs, 0.5)),
    p90OutputPerStep: Math.round(percentile(outs, 0.9)),
    smallOutputPct: +((smallCnt / n) * 100).toFixed(1),
    largeOutputPct: +((largeCnt / n) * 100).toFixed(1),
    writeStepCount: writeOuts.length,
    writeAvgOutput: writeOuts.length > 0 ? Math.round(writeSum / writeOuts.length) : 0,
    writeP90Output: writeOuts.length > 0 ? Math.round(percentile(writeOuts, 0.9)) : 0,
    avgReasoningPerStep: Math.round(totalReas / n),
    reasoningRatioPct: denom > 0 ? +((totalReas / denom) * 100).toFixed(1) : 0,
    medianDurationMs: durs.length > 0 ? Math.round(percentile(durs, 0.5)) : 0,
    rawInputPer1kOut: measuredOut > 0
      ? Math.round((measuredRawIn / measuredOut) * 1000)
      : (totalOut > 0 ? Math.round((totalRawIn / totalOut) * 1000) : 0),
    microStepPct: +((counts.micro / n) * 100).toFixed(1),
    retryStepPct: +((counts.retry / n) * 100).toFixed(1),
    mttrSteps: recoveryEvents > 0 ? +(recoveryTotal / recoveryEvents).toFixed(1) : 0,
    archetypeCounts: counts,
    archetypePcts: {
      batch: +((counts.batch / n) * 100).toFixed(1),
      write: +((counts.write / n) * 100).toFixed(1),
      micro: +((counts.micro / n) * 100).toFixed(1),
      retry: +((counts.retry / n) * 100).toFixed(1),
      light: +((counts.light / n) * 100).toFixed(1),
    },
  };
}

/**
 * Build 100% stacked archetype composition rows grouped by day, model, role, and profile.
 * @param {any[]} steps
 */
export function computeArchetypeComposition(steps) {
  const groupRows = (keyFn, labelFn, limit = 0, sortByKey = false) => {
    const map = new Map();
    for (const st of steps || []) {
      const k = keyFn(st);
      if (!k) continue;
      let bucket = map.get(k);
      if (!bucket) {
        bucket = { key: k, label: labelFn ? labelFn(k) : k, steps: 0, batch: 0, write: 0, micro: 0, retry: 0, light: 0 };
        map.set(k, bucket);
      }
      const arch = st.archetype || classifyStepArchetype(st);
      bucket.steps += 1;
      bucket[arch] += 1;
    }
    let list = [...map.values()];
    if (sortByKey) { list.sort((a, b) => String(a.key).localeCompare(String(b.key))); }
    else { list.sort((a, b) => b.steps - a.steps); }
    if (limit > 0) list = sortByKey ? list.slice(-limit) : list.slice(0, limit);
    return list.map((b) => ({
      key: b.key,
      label: b.label,
      steps: b.steps,
      batch: +((b.batch / b.steps) * 100).toFixed(1),
      write: +((b.write / b.steps) * 100).toFixed(1),
      micro: +((b.micro / b.steps) * 100).toFixed(1),
      retry: +((b.retry / b.steps) * 100).toFixed(1),
      light: +((b.light / b.steps) * 100).toFixed(1),
    }));
  };

  return {
    byDay: groupRows((st) => formatDayKey(st.ts), (k) => k.slice(5), 7, true),
    byModel: groupRows((st) => st.model || "unknown", null, 8, false),
    byRole: groupRows(
      (st) => (st.isSubagent ? "sub" : "main"),
      (k) => (k === "sub" ? "子 Agent (SUB)" : "主会话 (MAIN)"),
      2,
      false,
    ),
    byProfile: groupRows((st) => st.profile || "standard", null, 4, false),
  };
}

/**
 * Build 6-hour granularity trend series from hot steps.
 * @param {any[]} steps
 * @param {number} [rangeHours]
 */
export function compute6hTrendFromSteps(steps, rangeHours = 0) {
  if (!steps || steps.length === 0) return [];
  const bySlot = new Map();
  for (const st of steps) {
    const sk = format6hBucketKey(st.ts);
    if (!sk) continue;
    let list = bySlot.get(sk);
    if (!list) {
      list = [];
      bySlot.set(sk, list);
    }
    list.push(st);
  }
  const maxSlots = rangeHours > 0 ? Math.max(4, Math.min(28, Math.ceil(rangeHours / 6))) : 28;
  const keys = [...bySlot.keys()].sort().slice(-maxSlots);
  return keys.map((slot) => summarizeTrendBucket(slot, slot.slice(5, 13) + "h", bySlot.get(slot)));
}

export function summarizeTrendBucket(key, label, list) {
  const n = list.length;
  let toolCalls = 0;
  let batched = 0;
  let totalInputTokens = 0;
  let rawInputTokens = 0;
  let cacheReadTokens = 0;
  let cacheMeasured = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let linesAdded = 0;
  let linesDeleted = 0;
  for (const st of list) {
    toolCalls += safeNum(st.toolCount);
    if (st.batched) batched += 1;
    totalInputTokens += safeNum(st.totalInputTokens);
    rawInputTokens += safeNum(st.rawInputTokens);
    cacheReadTokens += safeNum(st.cacheReadTokens);
    if (st.hasCacheMeasure ?? (st.cacheReadTokens > 0 || st.cacheWriteTokens > 0)) {
      cacheMeasured += safeNum(st.totalInputTokens);
    }
    outputTokens += safeNum(st.outputTokens);
    reasoningTokens += safeNum(st.reasoningTokens);
    linesAdded += safeNum(st.linesAdded);
    linesDeleted += safeNum(st.linesDeleted);
  }
  const an = computeStepAnalytics(list);
  return {
    day: key,
    label,
    steps: n,
    turns: an.turns,
    stepsPerTurn: an.stepsPerTurn,
    toolCalls,
    avgToolsPerStep: n > 0 ? +(toolCalls / n).toFixed(2) : 0,
    batchRatePct: n > 0 ? +((batched / n) * 100).toFixed(1) : 0,
    cacheHitRatePct: cacheMeasured > 0 ? +((cacheReadTokens / cacheMeasured) * 100).toFixed(1) : 0,
    totalInputTokens,
    rawInputTokens,
    outputTokens,
    avgOutputPerStep: n > 0 ? Math.round(outputTokens / n) : 0,
    medianOutputPerStep: an.medianOutputPerStep,
    p90OutputPerStep: an.p90OutputPerStep,
    writeAvgOutput: an.writeAvgOutput,
    writeP90Output: an.writeP90Output,
    smallOutputPct: an.smallOutputPct,
    largeOutputPct: an.largeOutputPct,
    reasoningTokens,
    avgReasoningPerStep: an.avgReasoningPerStep,
    reasoningRatioPct: an.reasoningRatioPct,
    microStepPct: an.microStepPct,
    retryStepPct: an.retryStepPct,
    rawInputPer1kOut: an.rawInputPer1kOut,
    medianDurationMs: an.medianDurationMs,
    archetypes: an.archetypePcts,
    linesAdded,
    linesDeleted,
    eaActionsCount: 0,
    interventionsCount: 0,
    pruneSavedTokens: 0,
  };
}

/**
 * Compute session radar status and compact last-40 archetype strip.
 * @param {any} summary
 * @param {any[]} steps
 * @param {number} now
 */
export function computeSessionRadar(summary, steps, now = Date.now()) {
  const tail = (steps || []).slice(-40);
  const strip = tail.map((st) => ARCHETYPE_CODE[st.archetype || classifyStepArchetype(st)] || "L");
  const recent5 = (steps || []).slice(-5);
  const recentRetries = recent5.filter((st) => (st.archetype || classifyStepArchetype(st)) === "retry").length;
  const an = computeStepAnalytics(steps || []);
  const ageMs = summary.lastTs > 0 ? now - summary.lastTs : Infinity;
  const failRate = summary.toolCalls > 0 ? summary.failedTools / summary.toolCalls : 0;

  let status = "idle";
  if (summary.archived && !summary.hasStepDetail) {
    status = "archived";
  } else if (recentRetries >= 2 || (summary.steps >= 6 && (an.retryStepPct >= 25 || an.microStepPct >= 50)) || failRate >= 0.3) {
    status = "alert";
  } else if (ageMs <= 120_000) {
    status = "live";
  } else if (ageMs <= 3600_000) {
    status = "recent";
  }

  const stepsPerTurn = summary.turns > 0 ? +(summary.steps / summary.turns).toFixed(1) : 0;
  const rawInputPer1kOut = summary.outputTokens > 0
    ? Math.round((summary.rawInputTokens / summary.outputTokens) * 1000)
    : 0;

  return {
    status,
    archetypeStrip: strip,
    microStepPct: an.microStepPct,
    retryStepPct: an.retryStepPct,
    writeAvgOutput: an.writeAvgOutput,
    stepsPerTurn,
    rawInputPer1kOut,
    isNoisyAuto: isNoisyAutoSession(summary),
  };
}

/**
 * Compute guard uplift across all EA impacts in the current view.
 * @param {any[]} allImpacts
 */
export function computeGuardUplift(allImpacts) {
  const guardOnly = (allImpacts || []).filter((im) => im.type === "intervention");
  if (guardOnly.length === 0) {
    return { guardTotal: 0, guardImproved: 0, guardUpliftPct: 0 };
  }
  let improved = 0;
  for (const im of guardOnly) {
    if (im.afterToolsPerStep >= im.beforeToolsPerStep + 0.3 || im.afterToolsPerStep >= 2) {
      improved += 1;
    }
  }
  return {
    guardTotal: guardOnly.length,
    guardImproved: improved,
    guardUpliftPct: +((improved / guardOnly.length) * 100).toFixed(1),
  };
}

/**
 * Generate a crisp, zero-LLM, rule-based executive insight banner for the current slice.
 */
export function generateAutoInsights({ kpis, periodComparison, sessions, filters = {}, noiseExcludedCount = 0 }) {
  if (!kpis || kpis.totalSteps === 0) {
    return { level: "info", headline: "当前筛选范围内暂无遥测步骤数据。", alertSessions: 0, chips: [] };
  }
  const scopeParts = [];
  if (filters.rangeHours > 0) scopeParts.push(filters.rangeHours <= 24 ? "近 24h" : `近 ${Math.round(filters.rangeHours / 24)}d`);
  else scopeParts.push("全周期");
  if (filters.model) scopeParts.push(filters.model);
  if (filters.role === "main") scopeParts.push("MAIN");
  else if (filters.role === "sub") scopeParts.push("SUB");
  if (filters.project) scopeParts.push(filters.project);

  const alertSessions = (sessions || []).filter((s) => s.status === "alert").length;
  const liveSessions = (sessions || []).filter((s) => s.status === "live").length;
  const spt = kpis.stepsPerTurn || 0;
  const sptTag = spt > 0 ? (spt <= 5 ? "健康" : spt <= 10 ? "偏高" : "过长") : "-";
  const micro = kpis.microStepPct || 0;
  const retry = kpis.retryStepPct || 0;

  let level = "good";
  if (retry >= 15 || micro >= 35 || alertSessions >= 3) level = "warn";
  if (retry >= 25 || micro >= 50) level = "danger";

  const pc = periodComparison;
  const deltaStr = (a, b, unit = "") => {
    if (!pc || !pc.prior?.steps || !pc.recent?.steps) return "";
    const d = +(a - b).toFixed(1);
    if (d === 0) return "";
    return ` (${d > 0 ? "+" : ""}${d}${unit})`;
  };

  const microDelta = pc ? deltaStr(pc.recent.microStepPct, pc.prior.microStepPct, "%") : "";
  const cacheDelta = pc ? deltaStr(pc.recent.cacheHitRatePct, pc.prior.cacheHitRatePct, "%") : "";

  const headline = `${scopeParts.join(" · ")}：每轮 ${spt} 步（${sptTag}），单工具碎步率 ${micro}%${microDelta}，写步均出 ${kpis.writeAvgOutput || kpis.avgOutputPerStep} tok，Cache ${kpis.cacheHitRatePct}%${cacheDelta}，单位成本 ${kpis.rawInputPer1kOut} RawIn/1kOut。`;

  const chips = [];
  if (liveSessions > 0) chips.push({ kind: "live", text: `${liveSessions} 个运行中` });
  if (alertSessions > 0) chips.push({ kind: "alert", text: `${alertSessions} 个异常/高重试会话` });
  if (noiseExcludedCount > 0) chips.push({ kind: "info", text: `已过滤 ${noiseExcludedCount} 个短/自动任务` });
  if (kpis.guardUpliftPct > 0) chips.push({ kind: "good", text: `守卫改善率 ${kpis.guardUpliftPct}%` });

  return { level, headline, alertSessions, liveSessions, chips };
}
