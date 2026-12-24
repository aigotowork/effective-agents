import { ANTI_PATTERNS, INTERVENTION_LEVELS, PROFILES, RUNTIME_MODES } from "../contracts.js";

const PATTERN_SHORT_LABELS = Object.freeze({
  [ANTI_PATTERNS.SERIAL_EXPLORATION]: "serial-read",
  [ANTI_PATTERNS.MICRO_PATCHING]: "micro-patch",
  [ANTI_PATTERNS.RETRY_LOOP]: "retry-loop",
  [ANTI_PATTERNS.STALLED_DRIFT]: "stalled",
  [ANTI_PATTERNS.SPRINT_PACING]: "pacing",
  [ANTI_PATTERNS.CONSERVATIVE_BATCHING]: "low-batch",
});

const PATTERN_ZH_TITLES = Object.freeze({
  [ANTI_PATTERNS.SERIAL_EXPLORATION]: "串行探索（可并行读取）",
  [ANTI_PATTERNS.MICRO_PATCHING]: "碎片化微调（应合并批量改写）",
  [ANTI_PATTERNS.RETRY_LOOP]: "重复报错循环（需停下审视根因）",
  [ANTI_PATTERNS.STALLED_DRIFT]: "空转漂移（低产出连续步）",
  [ANTI_PATTERNS.SPRINT_PACING]: "冲刺节奏预警（接近步数预算）",
  [ANTI_PATTERNS.CONSERVATIVE_BATCHING]: "保守小批节奏（建议合并为大波次并行执行）",
});

/**
 * Compact unsigned token formatter for narrow terminal HUD slots.
 * @param {number} n
 * @returns {string}
 */
export function fmtCompactTokens(n) {
  const v = Math.abs(Number(n || 0));
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 10_000) return `${Math.round(v / 1000)}k`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

/**
 * Compact signed token formatter for input deltas (`+4.2k`, `-80k`, `+0`).
 * @param {number | null | undefined} n
 * @returns {string}
 */
export function fmtSignedCompactTokens(n) {
  if (n === null || n === undefined) return "—";
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  const sign = v < 0 ? "-" : "+";
  return `${sign}${fmtCompactTokens(v)}`;
}

/**
 * Compact unsigned K-unit formatter for ultra-tight bottom-right HUD:
 * - Default unit is K (no `k` suffix).
 * - < 3k: 1 decimal place (0 -> `0`, 300 -> `0.3`, 1500 -> `1.5`; rounds to `3` at >= 2950).
 * - >= 3k: integer only (5200 -> `5`, 84200 -> `84`).
 * @param {number} n
 * @returns {string}
 */
export function fmtHudK(n) {
  const v = Math.abs(Number(n || 0));
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 3_000) return String(Math.round(v / 1_000));
  const rounded = Math.round((v / 1_000) * 10) / 10;
  if (rounded >= 3) return String(Math.round(rounded));
  return rounded.toFixed(1);
}

/**
 * Signed K-unit formatter for HUD input deltas (`+4`, `+2.4`, `-80`, `+0`).
 * @param {number | null | undefined} n
 * @returns {string}
 */
export function fmtSignedHudK(n) {
  if (n === null || n === undefined) return "—";
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  const sign = v < 0 ? "-" : "+";
  return `${sign}${fmtHudK(v)}`;
}

/**
 * Format one slot of the rolling 3-slot I/O queue (unitless K, no `%` on cache):
 * - `in` slot: `+4` / `+2.4…` / `-80`
 * - `out` slot: `1.5(91)` / `5(99)`
 * @param {{ kind: "in" | "out", tokens: number, cachePct?: number, pending?: boolean }} slot
 */
export function formatIoSlot(slot) {
  if (!slot) return "";
  if (slot.kind === "in") {
    const base = fmtSignedHudK(slot.tokens);
    return slot.pending ? `${base}…` : base;
  }
  const outStr = fmtHudK(slot.tokens);
  const pct = typeof slot.cachePct === "number" ? `(${slot.cachePct})` : "";
  return `${outStr}${pct}`;
}

/**
 * Build a serializable, RPC-schema-compliant HUD snapshot from plain domain state.
 * @param {{
 *   sessionID: string,
 *   state?: any,
 *   enabled?: boolean,
 *   mode?: string,
 *   profile?: string,
 *   batchToolThreshold?: number,
 * }} input
 */
export function buildSessionHudSnapshot({
  sessionID,
  state = null,
  enabled = true,
  mode = RUNTIME_MODES.ENFORCE,
  profile = PROFILES.STANDARD,
  batchToolThreshold = 3,
}) {
  const flow = state && !state.isSubagent && state.flow?.active ? state.flow : null;
  const lastStep = state && state.recentSteps.length > 0 ? state.recentSteps[state.recentSteps.length - 1] : null;
  const prevStep = state && state.recentSteps.length > 1 ? state.recentSteps[state.recentSteps.length - 2] : null;

  const totalInputTokens = Math.max(0, Math.round(lastStep?.totalInputTokens || 0));
  const cacheReadTokens = Math.max(0, Math.round(lastStep?.cacheReadTokens || 0));
  const cacheHitRatePct = totalInputTokens > 0
    ? Math.min(100, Math.round((cacheReadTokens / totalInputTokens) * 100))
    : 0;
  const outputTokens = Math.max(0, Math.round(lastStep?.outputTokens || 0));
  const reasoningTokens = Math.max(0, Math.round(lastStep?.reasoningTokens || 0));
  const inputDeltaTokens = Math.round(lastStep?.inputDeltaTokens ?? 0);

  const guard = state?.lastGuardEvent || null;
  const pending = state?.pendingIntervention || null;
  const guardLevel = guard?.level || pending?.level || INTERVENTION_LEVELS.NONE;
  const guardPattern = guard?.pattern || pending?.pattern || ANTI_PATTERNS.NONE;
  const guardReasons = Array.isArray(guard?.reasons)
    ? guard.reasons.slice(0, 4)
    : Array.isArray(pending?.reasons)
      ? pending.reasons.slice(0, 4)
      : [];

  const ioQueue = Array.isArray(state?.ioQueue)
    ? state.ioQueue.slice(-3).map((item) => ({
        kind: item.kind === "in" ? "in" : "out",
        tokens: Math.round(Number(item.tokens) || 0),
        ...(typeof item.cachePct === "number" ? { cachePct: Math.round(item.cachePct) } : {}),
        ...(item.pending ? { pending: true } : {}),
        ...(typeof item.stepIndex === "number" ? { stepIndex: item.stepIndex } : {}),
      }))
    : [];

  return {
    sessionID: String(sessionID || ""),
    enabled,
    hudVisible: state ? state.hudVisible !== false : true,
    mode,
    profile,
    flowPhase: flow ? String(flow.phase || "") : "",
    flowRound: flow ? Math.max(1, Number(flow.round || 1)) : 0,
    stepIndex: state ? Math.max(0, state.totalStepsObserved || 0) : 0,
    turnIndex: state ? Math.max(0, state.totalTurnsObserved || 0) : 0,
    prevToolCount: prevStep ? Math.max(0, prevStep.toolCount || 0) : null,
    toolCount: Math.max(0, lastStep?.toolCount || 0),
    failedToolCount: Math.max(0, lastStep?.failedToolCount || 0),
    totalInputTokens,
    cacheReadTokens,
    cacheHitRatePct,
    outputTokens,
    reasoningTokens,
    inputDeltaTokens,
    ioQueue,
    batched: Boolean(lastStep && (lastStep.toolCount >= batchToolThreshold || lastStep.scriptBatchCount > 0)),
    lowEfficiency: Boolean(state && state.consecutiveLowSteps > 0),
    guardLevel,
    guardPattern,
    guardReasons,
    rev: state ? Math.max(0, state.hudRev || 0) : 0,
    updatedAt: Date.now(),
  };
}

/**
 * Build a complete per-step / per-turn trace payload for the TUI click-to-open dialog.
 * @param {{
 *   sessionID: string,
 *   state?: any,
 *   mode?: string,
 *   profile?: string,
 *   fallbackDetail?: any,
 * }} input
 */
export function buildSessionTracePayload({
  sessionID,
  state = null,
  mode = RUNTIME_MODES.ENFORCE,
  profile = PROFILES.STANDARD,
  fallbackDetail = null,
}) {

  let steps = Array.isArray(state?.traceHistory) && state.traceHistory.length > 0
    ? state.traceHistory.map((st) => ({
        index: st.index,
        turnIndex: st.turnIndex || 1,
        ts: st.ts || 0,
        toolCount: st.toolCount || 0,
        failedToolCount: st.failedToolCount || 0,
        batched: Boolean(st.batched),
        lowEfficiency: Boolean(st.lowEfficiency),
        totalInputTokens: Math.max(0, Math.round(st.totalInputTokens || 0)),
        inputDeltaTokens: st.inputDeltaTokens === null || st.inputDeltaTokens === undefined ? null : Math.round(st.inputDeltaTokens),
        nextDeltaIn: st.nextDeltaIn === null || st.nextDeltaIn === undefined ? null : Math.round(st.nextDeltaIn),
        cacheHitRatePct: Math.max(0, Math.min(100, Math.round(st.cacheHitRatePct || 0))),
        outputTokens: Math.max(0, Math.round(st.outputTokens || 0)),
        reasoningTokens: Math.max(0, Math.round(st.reasoningTokens || 0)),
        guardLevel: st.guardLevel || 0,
        guardPattern: st.guardPattern || ANTI_PATTERNS.NONE,
        toolNames: Array.isArray(st.toolNames) ? st.toolNames.slice(0, 6) : [],
        finish: st.finish || "unknown",
      }))
    : [];

  if (steps.length === 0 && fallbackDetail && Array.isArray(fallbackDetail.steps)) {
    steps = fallbackDetail.steps.slice(-100).map((st) => ({
      index: st.index,
      turnIndex: st.turnIndex || 1,
      ts: st.ts || 0,
      toolCount: st.toolCount || 0,
      failedToolCount: st.failedToolCount || 0,
      batched: Boolean(st.batched),
      lowEfficiency: Boolean(st.lowEfficiency),
      totalInputTokens: Math.max(0, Math.round(st.totalInputTokens || 0)),
      inputDeltaTokens: st.inputDeltaTokens === null || st.inputDeltaTokens === undefined ? null : Math.round(st.inputDeltaTokens),
      nextDeltaIn: st.nextDeltaIn === null || st.nextDeltaIn === undefined ? null : Math.round(st.nextDeltaIn),
      cacheHitRatePct: Math.max(0, Math.min(100, Math.round(st.cacheHitRatePct || 0))),
      outputTokens: Math.max(0, Math.round(st.outputTokens || 0)),
      reasoningTokens: Math.max(0, Math.round(st.reasoningTokens || 0)),
      guardLevel: 0,
      guardPattern: ANTI_PATTERNS.NONE,
      toolNames: Array.isArray(st.toolNames) ? st.toolNames.slice(0, 6) : [],
      finish: st.finish || "unknown",
    }));
  }

  const byTurn = new Map();
  let totalTools = 0;
  let totalOutput = 0;
  let totalInput = 0;
  let weightedCache = 0;
  let posDeltaSum = 0;
  let posDeltaCount = 0;
  let interventions = state?.totalInterventions || 0;

  for (const st of steps) {
    totalTools += st.toolCount;
    totalOutput += st.outputTokens;
    totalInput += st.totalInputTokens;
    weightedCache += (st.totalInputTokens * st.cacheHitRatePct) / 100;
    if (st.nextDeltaIn !== null && st.nextDeltaIn > 0) {
      posDeltaSum += st.nextDeltaIn;
      posDeltaCount += 1;
    }
    const tIdx = st.turnIndex || 1;
    let t = byTurn.get(tIdx);
    if (!t) {
      t = {
        turnIndex: tIdx,
        stepStart: st.index,
        stepEnd: st.index,
        stepCount: 0,
        startInputTokens: st.totalInputTokens,
        peakInputTokens: st.totalInputTokens,
        _totIn: 0,
        _cacheIn: 0,
        outputTokens: 0,
        toolCalls: 0,
        nextTurnDeltaIn: null,
      };
      byTurn.set(tIdx, t);
    }
    t.stepEnd = st.index;
    t.stepCount += 1;
    if (st.totalInputTokens > t.peakInputTokens) t.peakInputTokens = st.totalInputTokens;
    t._totIn += st.totalInputTokens;
    t._cacheIn += (st.totalInputTokens * st.cacheHitRatePct) / 100;
    t.outputTokens += st.outputTokens;
    t.toolCalls += st.toolCount;
  }

  const turns = [...byTurn.values()]
    .sort((a, b) => a.turnIndex - b.turnIndex)
    .map((t, idx, arr) => ({
      turnIndex: t.turnIndex,
      stepStart: t.stepStart,
      stepEnd: t.stepEnd,
      stepCount: t.stepCount,
      startInputTokens: t.startInputTokens,
      peakInputTokens: t.peakInputTokens,
      cacheHitRatePct: t._totIn > 0 ? Math.round((t._cacheIn / t._totIn) * 100) : 0,
      outputTokens: t.outputTokens,
      toolCalls: t.toolCalls,
      nextTurnDeltaIn: idx + 1 < arr.length ? arr[idx + 1].startInputTokens - t.startInputTokens : null,
    }));

  if (interventions === 0 && fallbackDetail?.summary?.interventionsCount) {
    interventions = fallbackDetail.summary.interventionsCount;
  }

  return {
    sessionID: String(sessionID || ""),
    profile,
    mode,
    totalSteps: steps.length,
    totalTurns: turns.length,
    totalTools,
    avgToolsPerStep: steps.length > 0 ? +(totalTools / steps.length).toFixed(2) : 0,
    avgOutputPerStep: steps.length > 0 ? Math.round(totalOutput / steps.length) : 0,
    avgDeltaInPerStep: posDeltaCount > 0 ? Math.round(posDeltaSum / posDeltaCount) : 0,
    cacheHitRatePct: totalInput > 0 ? Math.round((weightedCache / totalInput) * 100) : 0,
    interventions,
    steps,
    turns,
  };
}

/**
 * Build a non-intrusive terminal Toast payload when a guard or prune reminder fires.
 */
export function buildGuardAlertPayload(info) {
  const ts = Date.now();
  if (info.kind === "flat-input") {
    return {
      sessionID: info.sessionID, kind: info.kind, pattern: info.kind, level: 0,
      title: "EA 输入量异常", message: "连续 3 个工具步骤的总输入量未变化，请检查工具结果及 /ea-prune status。",
      variant: "warning", duration: 6000, totalInputTokens: info.totalInputTokens, ts,
    };
  }
  if (info.kind === "prune-reminder") {
    const tok = fmtCompactTokens(info.totalInputTokens || 0);
    const turns = info.unprunedOlderTurns || 0;
    return {
      sessionID: String(info.sessionID || ""),
      kind: "prune-reminder",
      level: 0,
      pattern: "prune-reminder",
      title: "EA 上下文剪枝提醒",
      message: `当前上下文 ${tok} tok（${turns} 轮旧过程可无损清理），可执行 /ea-prune`,
      variant: "info",
      duration: 5000,
      stepIndex: info.stepIndex || 0,
      totalInputTokens: Math.round(info.totalInputTokens || 0),
      ts,
    };
  }

  const level = info.level || INTERVENTION_LEVELS.BATCH_REPLAN;
  const pattern = info.pattern || ANTI_PATTERNS.STALLED_DRIFT;
  const zhTitle = PATTERN_ZH_TITLES[pattern] || pattern;
  const prefix = info.shadow ? "EA 观测" : `EA Guard L${level}`;
  const actionHint = info.shadow
    ? "仅记录遥测（shadow 模式未注入）"
    : level >= INTERVENTION_LEVELS.ARCHITECTURE_REVIEW
      ? "已注入根因停损提醒"
      : "已注入合并批处理提醒";
  const reasons = Array.isArray(info.reasons) && info.reasons.length > 0
    ? ` [${info.reasons.slice(0, 2).join(", ")}]`
    : "";

  return {
    sessionID: String(info.sessionID || ""),
    kind: "guard",
    level,
    pattern,
    title: `${prefix} · ${PATTERN_SHORT_LABELS[pattern] || pattern}`,
    message: `${zhTitle}${reasons} → ${actionHint}`,
    variant: info.shadow ? "info" : level >= INTERVENTION_LEVELS.ARCHITECTURE_REVIEW ? "error" : "warning",
    duration: level >= INTERVENTION_LEVELS.ARCHITECTURE_REVIEW ? 5500 : 4000,
    stepIndex: info.stepIndex || 0,
    totalInputTokens: Math.round(info.totalInputTokens || 0),
    ts,
  };
}

/**
 * Format a compact single-line HUD for `prompt.footer.status` (bottom-right):
 *   `2/4t 1.2(99)/+4/1.5(91)`
 *   - Leading `<prev>/<cur>t` shows previous/current step tool count (or `<cur>t` on step 1).
 *   - All token numbers default to K without unit (`<3k` 1 decimal, `>=3k` integer).
 *   - Cache rate in parentheses without `%`.
 *   - Rolling 3-slot queue separated by `/`:
 *     - Waiting for model: `2/4t +4/1.5(91)/+2.4…`
 *     - After model step:  `2/4t 1.2(99)/+4/1.5(91)`
 *   - Optional ultra-short mode tag (`[S]`, `[T]`, `[BUILD]`, `[off]`) only when non-standard.
 *   - Guard alert appended only when triggered (`⚠L1 ...` / `⛔L2 ...`).
 */
export function formatHudLine(snap) {
  if (!snap || snap.hudVisible === false) return null;

  let tag = "";
  if (!snap.enabled) {
    tag = "[off]";
  } else if (snap.mode === RUNTIME_MODES.SHADOW) {
    tag = "[shadow]";
  } else if (snap.flowPhase) {
    const phaseTag = snap.flowPhase === "blind-audit" ? "AUDIT" : snap.flowPhase.toUpperCase();
    tag = `[${phaseTag}]`;
  } else if (snap.profile === PROFILES.SPRINT) {
    tag = "[S]";
  } else if (snap.profile === PROFILES.SPRINT_TEAM) {
    tag = "[T]";
  }

  const queue = Array.isArray(snap.ioQueue) ? snap.ioQueue.slice(-3) : [];
  if (!snap.stepIndex && queue.length === 0) {
    return {
      tag,
      tools: "0t",
      queueText: snap.enabled ? "ready" : "paused",
      alert: "",
      tone: "muted",
      fullText: [tag, "0t", snap.enabled ? "ready" : "paused"].filter(Boolean).join(" "),
    };
  }

  const curTools = snap.toolCount || 0;
  const hasPrevTools = typeof snap.prevToolCount === "number" && snap.prevToolCount >= 0;
  const tools = hasPrevTools ? `${snap.prevToolCount}/${curTools}t` : `${curTools}t`;
  let queueText = queue.map(formatIoSlot).filter(Boolean).join("/");
  if (!queueText) {
    const deltaStr = fmtSignedHudK(snap.inputDeltaTokens || snap.totalInputTokens);
    const outStr = `${fmtHudK(snap.outputTokens)}(${snap.cacheHitRatePct || 0})`;
    queueText = `${deltaStr}/${outStr}`;
  }

  let alert = "";
  let tone = snap.batched && !snap.failedToolCount ? "success" : "muted";
  if (snap.guardLevel >= INTERVENTION_LEVELS.ARCHITECTURE_REVIEW) {
    alert = `⛔L2 ${PATTERN_SHORT_LABELS[snap.guardPattern] || snap.guardPattern}`;
    tone = "error";
  } else if (snap.guardLevel >= INTERVENTION_LEVELS.BATCH_REPLAN) {
    alert = `⚠L1 ${PATTERN_SHORT_LABELS[snap.guardPattern] || snap.guardPattern}`;
    tone = "warning";
  } else if (snap.failedToolCount > 0) {
    alert = `⚠${snap.failedToolCount}f`;
    tone = "warning";
  }

  const fullText = [tag, tools, queueText, alert].filter(Boolean).join(" ");
  return { tag, tools, queueText, alert, tone, fullText };
}
