import { FLOW_PHASES, PROFILES, RUNTIME_MODES } from "../contracts.js";
import { analyzeSessionContext, formatTokenCount } from "../domain/ContextPruner.js";
import { isSameEpoch } from "../domain/EpochAnchor.js";
import { flowReceipt, modeReceipt } from "../domain/FlowState.js";

/**
 * Single source of truth for native `/ea*` command registration and help text.
 * @param {string} [baseName]
 */
export function getCommandDefinitions(baseName = "ea") {
  return [
    {
      name: baseName,
      sub: "",
      description: "查看当前或指定子 Agent 状态（支持 #1 / /ea help）",
    },
    {
      name: `${baseName}-agents`,
      sub: "agents",
      description: "查看当前会话的子 Agent 列表与 #编号",
    },
    {
      name: `${baseName}-send`,
      sub: "send",
      description: "向指定子 Agent 发送 steer 指导 <#1 [#2|#all] 指导消息>",
    },
    {
      name: `${baseName}-prune`,
      sub: "prune",
      description: "无损剪枝历史过程 [#目标] [all | N | off | status]（默认保留最近1段）",
    },
    {
      name: `${baseName}-sprint`,
      sub: "sprint",
      description: "开启单 Agent 10 步冲刺模式 [#目标] [可选任务，附任务立即执行]",
    },
    {
      name: `${baseName}-team`,
      sub: "team",
      description: "开启 8 轮主从并发冲刺模式 [可选任务，附任务立即执行]",
    },
    {
      name: `${baseName}-standard`,
      sub: "standard",
      description: "切回默认日常平衡模式 [#目标]",
    },
    {
      name: `${baseName}-flow`,
      sub: "flow",
      description: "启动交付流并立即执行 DESIGN [--manual|--gates] [<目标> | mode | status | stop]",
    },
    {
      name: `${baseName}-next`,
      sub: "next",
      description: "推进 Flow 下一阶段并立即执行 [--force] [补充指令]",
    },
    {
      name: `${baseName}-audit`,
      sub: "audit",
      description: "记录本轮盲评计数 <p0> <p1> [p2]",
    },
    {
      name: `${baseName}-spike`,
      sub: "spike",
      description: "启动 6 步隔离范式实验并立即执行 <假设> [| 指标]",
    },
    {
      name: `${baseName}-mode`,
      sub: "mode",
      description: "切换运行时守卫模式 [#目标] <enforce | shadow | off | on | reset>",
    },
    {
      name: `${baseName}-hud`,
      sub: "hud",
      description: "显示/隐藏终端底部实时效能状态栏 [on | off | status]",
    },
    {
      name: `${baseName}-dashboard`,
      sub: "dashboard",
      description: "启动/查看/停止本地效能遥测 Web 面板 [stop | status | --port N]",
    },
  ];
}

const TRACKED_ACTIONS = new Set([
  "off",
  "on",
  "shadow",
  "enforce",
  "profile-standard",
  "sprint-on",
  "sprint-team-on",
  "prune-off",
  "flow-start",
  "flow-next",
  "flow-audit",
  "flow-spike",
  "flow-stop",
  "reset",
]);

function syntheticReply(action, summary, extra = {}) {
  return {
    handled: true,
    dispatch: "synthetic",
    action,
    summary,
    promptText: summary,
    ...extra,
  };
}

/**
 * Execute a parsed `/ea` (or `/ea-*` / legacy `/effective-agents`) command against the coordinator.
 * @param {import("./EfficiencyCoordinator.js").EfficiencyCoordinator} coordinator
 * @param {string | null | undefined} sessionID
 * @param {string} [rawArgs]
 * @param {{ sessionContext?: any[] | null, targeted?: boolean }} [options]
 */
export function routeCommand(coordinator, sessionID, rawArgs = "", options = {}) {
  const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
  const lower = trimmed.toLowerCase();
  const state = sessionID ? coordinator.getOrCreateSession(sessionID) : null;

  const emitResult = (action, summary, extra = {}) => {
    if (sessionID && TRACKED_ACTIONS.has(action)) {
      coordinator.recordCommandTelemetry(sessionID, action);
    }
    if (sessionID) coordinator.emitHudUpdate(sessionID);
    return syntheticReply(action, summary, extra);
  };

  if (lower === "help" || lower === "-h" || lower === "--help" || lower === "?") {
    return emitResult("help", formatHelp());
  }

  if (lower === "off" || lower === "disable") {
    if (state) {
      state.enabledOverride = false;
      state.resetStreak();
    } else {
      coordinator.enabled = false;
    }
    return emitResult("off", "[ea] 已关闭当前会话的效率守卫。");
  }

  if (lower === "on" || lower === "enable") {
    if (state) {
      state.enabledOverride = true;
    } else {
      coordinator.enabled = true;
    }
    const mode = coordinator.getSessionMode(state);
    return emitResult("on", `[ea] 已开启当前会话的效率守卫（mode=${mode}）。`);
  }

  if (lower === "shadow") {
    if (state) {
      state.enabledOverride = true;
      state.modeOverride = RUNTIME_MODES.SHADOW;
    } else {
      coordinator.enabled = true;
      coordinator.mode = RUNTIME_MODES.SHADOW;
    }
    return emitResult("shadow", "[ea] 当前会话已切换为 shadow 观测模式（仅记录遥测，不注入提示）。");
  }

  if (lower === "enforce") {
    if (state) {
      state.enabledOverride = true;
      state.modeOverride = RUNTIME_MODES.ENFORCE;
    } else {
      coordinator.enabled = true;
      coordinator.mode = RUNTIME_MODES.ENFORCE;
    }
    return emitResult("enforce", "[ea] 当前会话已切换为 enforce 拦截模式。");
  }

  if (
    lower === "standard" ||
    lower === "std" ||
    lower === "sprint off" ||
    lower === "team off" ||
    lower === "sprint-team off"
  ) {
    if (state) {
      state.profileOverride = PROFILES.STANDARD;
      state.onNewUserTurn();
    } else {
      coordinator.profile = PROFILES.STANDARD;
    }
    return emitResult("profile-standard", "[ea] 当前会话已切回 standard 日常模式。");
  }

  const buildProfile = () =>
    state?.flow.active &&
    state.flow.phase === FLOW_PHASES.BUILD &&
    coordinator.config.enableBaseline &&
    coordinator.getSessionMode(state) !== RUNTIME_MODES.SHADOW
      ? coordinator.composer.getProfilePrompt(coordinator.getSessionProfile(state))
      : null;

  if (lower === "sprint" || lower === "sprint on" || lower === "profile sprint" || lower.startsWith("sprint ")) {
    if (state) {
      state.profileOverride = PROFILES.SPRINT;
      state.onNewUserTurn();
    } else {
      coordinator.profile = PROFILES.SPRINT;
    }
    const task =
      lower === "sprint" || lower === "sprint on" || lower === "profile sprint"
        ? ""
        : trimmed.slice(6).trim();
    const profile = buildProfile();
    const summary = `[ea] 当前会话已开启 sprint 单 Agent 冲刺模式（预算 ${coordinator.config.sprintBudgetSteps} 步）。${state?.flow.active ? "仅在 BUILD 阶段生效。" : ""}`;
    if (task) {
      if (sessionID) coordinator.recordCommandTelemetry(sessionID, "sprint-on", { hasTask: true });
      return {
        handled: true,
        dispatch: "prompt",
        action: "sprint-on",
        summary,
        promptText: profile ? `${task}\n\n${profile}` : task,
      };
    }
    return emitResult("sprint-on", profile ? `${summary}\n\n${profile}` : summary);
  }

  const teamMatch = trimmed.match(/^(?:profile\s+)?(?:sprint-team|team)(?:\s+(.*))?$/i);
  if (teamMatch) {
    if (state?.isSubagent) {
      return emitResult("team-forbidden", "[ea] 团队调度仅限主会话。子会话请使用 /ea-sprint。");
    }
    if (state) {
      state.profileOverride = PROFILES.SPRINT_TEAM;
      state.onNewUserTurn();
    } else {
      coordinator.profile = PROFILES.SPRINT_TEAM;
    }
    const rest = (teamMatch[1] || "").trim();
    const task = rest.toLowerCase() === "on" ? "" : rest;
    const profile = buildProfile();
    const summary = `[ea] 当前会话已开启 sprint-team 团队并发冲刺模式（预算 ${coordinator.config.sprintTeamBudgetSteps} 轮主控）。${state?.flow.active ? "仅在 BUILD 阶段生效。" : ""}`;
    if (task) {
      if (sessionID) coordinator.recordCommandTelemetry(sessionID, "sprint-team-on", { hasTask: true });
      return {
        handled: true,
        dispatch: "prompt",
        action: "sprint-team-on",
        summary,
        promptText: profile ? `${task}\n\n${profile}` : task,
      };
    }
    return emitResult("sprint-team-on", profile ? `${summary}\n\n${profile}` : summary);
  }

  if (lower === "agents" || lower.startsWith("agents ")) {
    return emitResult("agents", formatAgentsList(coordinator, sessionID));
  }

  if (lower === "send" || lower.startsWith("send ")) {
    return emitResult(
      "send-usage",
      "[ea] 用法：/ea-send #1 [#2|#all|#running] <指导消息>（支持 #编号、#别名、#all、#running、#idle、#parent；正文以 # 开头时用 -- 分隔）。",
    );
  }

  if (lower === "dashboard" || lower.startsWith("dashboard ")) {
    const dashArgs = trimmed.slice(9).trim();
    return emitResult("dashboard", "[ea] 正在处理效能遥测面板请求…", { dashboardArgs: dashArgs });
  }

  if (lower === "hud" || lower.startsWith("hud ")) {
    const hudArg = trimmed.slice(3).trim().toLowerCase();
    if (hudArg === "off" || hudArg === "hide") {
      if (state) state.hudVisible = false;
      return emitResult("hud-off", "[ea] 已隐藏当前会话的底部效能状态栏（恢复用 /ea-hud on）。");
    }
    if (hudArg === "on" || hudArg === "show") {
      if (state) state.hudVisible = true;
      return emitResult("hud-on", "[ea] 已显示当前会话的底部效能状态栏。");
    }
    const visible = state ? state.hudVisible !== false : true;
    return emitResult(
      "hud-status",
      `[ea] 底部效能状态栏当前为：${visible ? "显示" : "隐藏"}（切换用 /ea-hud on | off）。`,
    );
  }

  if (lower === "prune" || lower.startsWith("prune ")) {
    return handlePruneCommand(coordinator, trimmed.slice(5).trim(), state, options.sessionContext || null);
  }

  if (lower === "mode" || lower.startsWith("mode ")) {
    const modeArg = trimmed.slice(4).trim();
    if (!modeArg) {
      return emitResult("status", formatStatus(coordinator, sessionID, !options.targeted));
    }
    return routeCommand(coordinator, sessionID, modeArg, options);
  }

  if (lower === "next" || lower.startsWith("next ")) {
    return handleFlowCommand(coordinator, trimmed, state);
  }
  if (lower === "audit" || lower.startsWith("audit ")) {
    return handleFlowCommand(coordinator, trimmed, state);
  }
  if (lower === "spike" || lower.startsWith("spike ")) {
    return handleFlowCommand(coordinator, trimmed, state);
  }
  if (lower === "flow" || lower.startsWith("flow ")) {
    return handleFlowCommand(coordinator, trimmed.slice(4).trim(), state);
  }

  if (lower === "reset") {
    state?.resetStreak();
    return emitResult("reset", "[ea] 已重置当前会话的低效计数与冷却状态。");
  }

  return emitResult("status", formatStatus(coordinator, sessionID, !options.targeted));
}

function handleFlowCommand(coordinator, rawArgs, state = null) {
  if (!state || state.isSubagent || coordinator.registry.getSession(state.sessionID)?.parentID) {
    return syntheticReply("flow-forbidden", "[ea] 仅主会话可操作自己的交付流。");
  }
  const flow = state.flow.sync();
  const trimmed = rawArgs.trim();
  if (!trimmed || trimmed.toLowerCase() === "status") {
    return syntheticReply("flow-status", flow.formatStatus(coordinator.config.flowMaxAutoRounds));
  }

  const parts = trimmed.split(/\s+/);
  const sub = parts[0].toLowerCase();
  const rest = trimmed.slice(parts[0].length).trim();

  if (sub === "attach" || sub === "resume" || sub === "list") {
    return syntheticReply("flow-unsupported", "[ea] 仅管理当前会话，使用 /ea-flow 查看状态。");
  }
  if (!flow.active && ["mode", "audit", "stop", "off", "next"].includes(sub)) {
    return syntheticReply("flow-inactive", "[ea] 工作流未启动 · /ea-flow <目标>");
  }

  if (sub === "audit") {
    const p0Match = rest.match(/p0\s*[:=]\s*(\d+)/i);
    const p1Match = rest.match(/p1\s*[:=]\s*(\d+)/i);
    const p2Match = rest.match(/p2\s*[:=]\s*(\d+)/i);
    let p0 = p0Match ? Number(p0Match[1]) : null;
    let p1 = p1Match ? Number(p1Match[1]) : null;
    let p2 = p2Match ? Number(p2Match[1]) : 0;
    if (p0 === null || p1 === null) {
      const nums = rest.match(/^(\d+)\s+(\d+)(?:\s+(\d+))?$/);
      if (nums) {
        p0 = Number(nums[1]);
        p1 = Number(nums[2]);
        p2 = nums[3] !== undefined ? Number(nums[3]) : 0;
      }
    }
    if (p0 === null || p1 === null) {
      const parsed = flow.parseAuditCountsFromReport();
      if (parsed) {
        p0 = parsed.p0;
        p1 = parsed.p1;
        p2 = parsed.p2;
      }
    }
    if (p0 === null || p1 === null) {
      return syntheticReply(
        "flow-audit-invalid",
        "[ea] 用法：/ea-audit <p0> <p1> [p2]（或 p0=0 p1=0），也支持从盲评报告自动读取。",
      );
    }
    const snap = flow.recordAudit({ p0, p1, p2 });
    const summary = flowReceipt("audit", snap);
    coordinator.recordCommandTelemetry(state.sessionID, "flow-audit", {
      round: snap.round,
      p0: snap.audit.p0,
      p1: snap.audit.p1,
      p2: snap.audit.p2,
    });
    return syntheticReply("flow-audit", summary);
  }

  if (sub === "mode") {
    const targetMode = rest.toLowerCase();
    if (!targetMode) {
      return syntheticReply("flow-mode-status", modeReceipt(flow, coordinator.config.flowMaxAutoRounds));
    }
    const previousMode = flow.gateMode;
    const res = flow.setGateMode(targetMode);
    if (!res.ok) {
      return syntheticReply(
        "flow-mode-invalid",
        "[ea] 用法：/ea-flow mode <gates | auto | manual>（gates=决策设闸流转自动，auto=全自动，manual=全手动）。",
      );
    }
    const summary = modeReceipt(flow, coordinator.config.flowMaxAutoRounds, previousMode);
    coordinator.recordCommandTelemetry(state.sessionID, "flow-mode", { gateMode: targetMode });
    return syntheticReply("flow-mode", summary);
  }

  if (sub === "next") {
    const force = /(?:^|\s)--force\b/.test(rest);
    const note = rest.replace(/(?:^|\s)--force\b/g, "").trim();
    const from = flow.phase;
    const res = flow.advance({
      force,
      severeP0Threshold: coordinator.config.flowSevereP0Threshold,
      severeP1Threshold: coordinator.config.flowSevereP1Threshold,
    });
    if (!res.ok) return syntheticReply("flow-next-blocked", "[ea] 当前会话无法推进。");
    const autoNote = res.autoParsed ? "（已自动读取盲评报告计数）" : "";
    const summary = flowReceipt(res.completed ? "complete" : "advance", res.snapshot, from);
    coordinator.recordCommandTelemetry(state.sessionID, "flow-next", {
      round: res.snapshot.round,
      phase: res.snapshot.phase,
    });
    if (res.completed) {
      return syntheticReply("flow-next", summary);
    }
    const persistPrune = coordinator.schedulePhaseAutoPrune(state);
    state.onNewUserTurn();
    const phaseUpper = res.snapshot.phase.toUpperCase();
    const kickoff = note
      ? `推进至 Round ${res.snapshot.round} · ${phaseUpper}${autoNote}：${note}`
      : `推进至 Round ${res.snapshot.round} · ${phaseUpper}${autoNote}，开始执行本阶段任务。`;
    return {
      handled: true,
      dispatch: "prompt",
      action: "flow-next",
      summary,
      promptText: `${kickoff}\n\n${coordinator.buildPhaseMessage(res.snapshot)}`,
      ...(persistPrune ? { persistPrune } : {}),
    };
  }

  if (sub === "spike") {
    const segments = rest.split("|").map((s) => s.trim());
    const hypothesis = segments[0] || "";
    const winMetric = segments[1] || "";
    if (!hypothesis) return syntheticReply("flow-spike-invalid", "[ea] 用法：/ea-spike <假设> [| 指标]");
    const snap = flow.startSpike({
      hypothesis,
      winMetric,
      budgetSteps: coordinator.config.spikeBudgetSteps,
      ownerSessionID: state.sessionID,
    });
    state.onNewUserTurn();
    const summary = flowReceipt("spike", snap);
    coordinator.recordCommandTelemetry(state.sessionID, "flow-spike", { spikeId: snap.spike.id });
    return {
      handled: true,
      dispatch: "prompt",
      action: "flow-spike",
      summary,
      promptText: `SPIKE: ${hypothesis}\n\n${coordinator.buildPhaseMessage(snap)}`,
    };
  }

  if (sub === "stop" || sub === "off") {
    flow.stop();
    const summary = flowReceipt("stop", flow);
    coordinator.recordCommandTelemetry(state.sessionID, "flow-stop");
    return syntheticReply("flow-stop", summary);
  }

  let rawGoal = sub === "start" ? rest : trimmed;
  let requestedGateMode;
  const flagMatch = rawGoal.match(/^--(gates|auto|manual)(?=\s|$)/i);
  if (flagMatch) {
    requestedGateMode = flagMatch[1].toLowerCase();
    rawGoal = rawGoal.slice(flagMatch[0].length).trim();
  }
  if (!rawGoal) return syntheticReply("flow-start-invalid", "[ea] 用法：/ea-flow <目标>");
  const snap = flow.start(rawGoal, {
    ...(requestedGateMode ? { gateMode: requestedGateMode } : {}),
    ownerSessionID: state.sessionID,
  });
  state.onNewUserTurn();
  const summary = flowReceipt("start", snap);
  coordinator.recordCommandTelemetry(state.sessionID, "flow-start", {
    round: snap.round,
    gateMode: snap.gateMode,
    goal: snap.goal || "",
  });
  return {
    handled: true,
    dispatch: "prompt",
    action: "flow-start",
    summary,
    promptText: `${snap.goal}\n\n${coordinator.buildPhaseMessage(snap)}`,
  };
}

function describePrunePreview({ measuredInput, beforeTokens, afterTokens, removedFiles }) {
  if (removedFiles) {
    const measured = measuredInput ? `最近输入 ${formatTokenCount(measuredInput)} tokens · ` : "";
    return `${measured}消息文本预估 ${formatTokenCount(beforeTokens)} → ${formatTokenCount(afterTokens)} tokens · 另移除 ${removedFiles} 个附件（未计入文本）`;
  }
  const before = measuredInput > 0 ? measuredInput : beforeTokens;
  const after = afterTokens + Math.max(0, before - beforeTokens);
  const pct = before ? Math.round((Math.abs(before - after) * 100) / before) : 0;
  return `预估 ${formatTokenCount(before)} → ${formatTokenCount(after)} tokens（${after > before ? "↑" : "↓"}${pct}%）`;
}

function handlePruneCommand(coordinator, rawArgs, state = null, sessionContext = null) {
  const arg = (rawArgs || "").trim().toLowerCase();

  if (arg === "off" || arg === "undo" || arg === "clear" || arg === "reset") {
    if (state) {
      coordinator.clearSessionPruneState(state.sessionID, { persist: false });
    }
    return syntheticReply(
      "prune-off",
      "[ea] 已撤销上下文剪枝，下一次请求将恢复全量原始上下文。",
      { persistPrune: { op: "remove" } },
    );
  }

  if (arg === "status") {
    const ps = state?.pruneState;
    const stats = state?.lastPruneStats;
    let stale = false;
    let result = ps?.preview ? describePrunePreview(ps.preview) : "剪枝已开启";
    if (ps && Array.isArray(sessionContext) && sessionContext.length) {
      const preview = analyzeSessionContext(sessionContext, {
        keepRecent: ps.keepRecent,
        watermark: ps.pendingKeepRecent == null ? ps.pruneUpToTurn : undefined,
        language: coordinator.config.language,
      });
      const base = ps.preview;
      if (
        !isSameEpoch(ps, {
          anchorID: preview.compactionAnchorID,
          checkpointDigest: preview.checkpointDigest,
          checkpointCount: preview.compactionAnchorID || preview.checkpointDigest ? 1 : 0,
        })
      ) {
        stale = true;
        result = "会话已压缩。";
      } else if (
        base?.measuredInput > 0 &&
        preview.measuredInput > 0 &&
        base.measuredID &&
        preview.measuredID &&
        base.measuredID !== preview.measuredID
      ) {
        result = `实报 ${formatTokenCount(base.measuredInput)} → ${formatTokenCount(preview.measuredInput)} tokens`;
      } else if (!base && preview.measuredInput) {
        result = `最近输入 ${formatTokenCount(preview.measuredInput)} tokens`;
      }
    }
    if (stats && !stale) result += ` · 已过滤 ${stats.removedToolCalls} 次工具调用`;
    const summary = !ps
      ? "[ea] 当前会话未开启上下文剪枝。"
      : stale
        ? `[ea] ${result}请重新执行 /ea-prune。`
        : `[ea] ${result} · ≤ Turn ${ps.pruneUpToTurn} · 撤销 /ea-prune off`;
    return syntheticReply("prune-status", summary);
  }

  let keepRecent = 1;
  let modeLabel = "常规剪枝（保留最近 1 轮）";
  if (arg === "" || arg === "normal" || arg === "default") {
    keepRecent = 1;
  } else if (arg === "all" || arg === "super" || arg === "0") {
    keepRecent = 0;
    modeLabel = "超级剪枝（含最近 1 轮）";
  } else if (/^\d+$/.test(arg)) {
    keepRecent = Number(arg);
    modeLabel = `自定义剪枝（保留最近 ${keepRecent} 轮）`;
  } else {
    return syntheticReply("prune-invalid", "[ea] 用法：/ea-prune [all | <保留轮数> | off | status]");
  }

  if (Array.isArray(sessionContext)) {
    const analysis = analyzeSessionContext(sessionContext, {
      keepRecent,
      previous: state?.pruneState,
      language: coordinator.config.language,
    });
    if (analysis.configured > 0 && analysis.configured === analysis.pruneUpToTurn) {
      const keptHint =
        analysis.keptToolCalls > 0 && keepRecent > 0
          ? ` · 保留的最近 ${keepRecent} 段含 ${analysis.keptToolCalls} 次工具调用（如需一并压缩请用 /ea-prune all）`
          : "";
      const summary = `[ea] 无新增剪枝 · ≤ Turn ${analysis.configured}${analysis.measuredInput ? ` · 最近输入 ${formatTokenCount(analysis.measuredInput)} tokens` : ""}${keptHint}`;
      return syntheticReply("prune-noop", summary);
    }
    if (analysis.pruneUpToTurn <= 0) {
      const keptHint = analysis.keptToolCalls > 0 ? `（含 ${analysis.keptToolCalls} 次工具调用）` : "";
      const summary = `[ea] 当前仅有 ${analysis.totalRealTurns} 个工作段${keptHint}（保留最近 ${keepRecent} 段），暂无可剪枝的历史过程。如需连最近 1 段也压缩，可执行 /ea-prune all。`;
      return syntheticReply("prune-noop", summary);
    }

    const watermark = {
      pruneUpToTurn: analysis.pruneUpToTurn,
      keepRecent,
      compactionAnchorID: analysis.compactionAnchorID,
      checkpointDigest: analysis.checkpointDigest,
      preview: {
        prior: analysis.prior,
        removedFiles: analysis.removedFiles,
        measuredID: analysis.measuredID,
        measuredInput: analysis.measuredInput,
        beforeTokens: analysis.beforeTokens,
        afterTokens: analysis.afterTokens,
        savedPct: analysis.savedPct,
      },
      updatedAt: Date.now(),
    };
    if (state) {
      coordinator.setSessionPruneState(
        state.sessionID,
        { ...watermark, trackApplication: true },
        { persist: false, clearStats: true },
      );
    }
    const summary = `[ea] ${describePrunePreview(analysis)} · 剪枝 ${analysis.prunedTurns} 轮 · 移除 ${analysis.removedToolCalls} 次工具调用`;
    return syntheticReply("prune-set", summary, { persistPrune: { op: "set", value: state ? state.pruneState : watermark } });
  }

  const pendingWatermark = {
    pruneUpToTurn: 0,
    keepRecent,
    pendingKeepRecent: keepRecent,
    updatedAt: Date.now(),
  };
  if (state) {
    coordinator.setSessionPruneState(state.sessionID, pendingWatermark, { persist: false });
  }
  const summary = `[ea] 已开启${modeLabel}，将在下一次请求时锁定固定水位线。撤销用 /ea-prune off。`;
  return syntheticReply("prune-set", summary, { persistPrune: { op: "set", value: state ? state.pruneState : pendingWatermark } });
}

export function formatAgentsList(coordinator, sessionID) {
  const children = sessionID ? coordinator.registry.listChildren(sessionID) : [];
  if (children.length === 0) {
    return "[ea] 当前会话暂无子 Agent。使用 /ea-team 或 subagent 启动子会话后，可用 /ea-agents 查看并用 #1 / #all 控制。";
  }
  const runningCount = children.filter((c) => c.status === "running").length;
  const idleCount = children.length - runningCount;
  const lines = [
    `[ea] 当前团队 · ${children.length} 个子 Agent（运行中 ${runningCount} · 空闲 ${idleCount}）`,
  ];
  for (const child of children) {
    const st = coordinator.sessions.get(child.sessionID);
    const profile = coordinator.getSessionProfile(st);
    const mode = coordinator.isSessionEnabled(st) ? coordinator.getSessionMode(st) : "off";
    const steps = st?.totalStepsObserved || 0;
    const icon = child.status === "running" ? "●" : "○";
    const statusLabel = child.status === "running" ? "运行中" : "空闲";
    const aliasCol = child.alias ? `#${child.alias}` : "-";
    const titleCol = child.title ? `  ${child.title.slice(0, 48)}` : "";
    lines.push(
      `  #${child.index}  ${aliasCol}  ${icon} ${statusLabel}  [${profile}/${mode} · ${steps}步]${titleCol}`,
    );
  }
  lines.push("提示：/ea-send #1 <指导> · /ea-mode #1 #2 enforce · /ea-sprint #all");
  return lines.join("\n");
}

export function formatHelp() {
  return [
    "Effective Agents (/ea-*) 命令速查",
    "────────────────────────────────",
    "/ea [#目标 ...]               查看当前或指定子 Agent 状态（兼容 /ea <子命令>）",
    "/ea-agents                    查看当前会话下的子 Agent 列表与 #编号",
    "/ea-send #1 [#2] <指导>       向运行中/空闲子 Agent 发送 steer 指导（支持 #all/#running/#idle）",
    "/ea-prune [#目标] [all|N|off] 无损剪枝历史过程（默认留近1段 / all全压 / off撤销）",
    "/ea-sprint [#目标] [任务]     单 Agent 10 步冲刺（附任务则立即执行）",
    "/ea-team [任务]               8 轮主从并发冲刺（主控会话）",
    "/ea-standard [#目标]          切回默认日常模式",
    "/ea-flow [--gates|--manual] <目标>  启动交付流并立即执行 DESIGN（mode|status|stop）",
    "/ea-next [--force] [补充指令]       推进 Flow 下一阶段并立即执行",
    "/ea-audit <p0> <p1> [p2]            手动记录盲评计数（如 /ea-audit 0 1）",
    "/ea-spike <假设> [| 指标]           启动 6 步隔离实验并立即执行（worktree）",
    "/ea-mode [#目标] <enforce|shadow|off|reset> 切换守卫模式",
    "/ea-hud [on | off | status]   显示/隐藏终端底部实时状态栏",
    "/ea-dashboard [stop | status] 启动/查看/停止本地效能遥测 Web 面板",
  ].join("\n");
}

export function formatStatus(coordinator, sessionID, includeFlow = true) {
  const state = sessionID ? coordinator.sessions.get(sessionID) : null;
  const snapshot = state?.getSnapshot() || null;
  const effectiveEnabled = coordinator.isSessionEnabled(state);
  const effectiveMode = coordinator.getSessionMode(state);
  const effectiveProfile = coordinator.getSessionProfile(state);
  const cfg = coordinator.config;
  const lines = [
    `effective-agents: ${effectiveEnabled ? "enabled" : "disabled"} (mode=${effectiveMode}, profile=${effectiveProfile}, baseline=${cfg.enableBaseline}, runtime=${cfg.enableRuntimeGuard}, inject=${cfg.injectionTarget})`,
    `thresholds: output < ${cfg.minOutputTokens} tok, input_delta < ${cfg.minInputDeltaTokens} tok (${cfg.tokenMatchMode}), batch_exempt >= ${cfg.batchToolThreshold} tools`,
    `triggers: level1 >= ${cfg.consecutiveThreshold} steps, level2 >= ${cfg.escalationThreshold} steps, fail_window=${cfg.repeatedFailureThreshold}/${cfg.failureWindowSteps}, cooldown=${cfg.cooldownSteps}`,
  ];
  if (snapshot) {
    const patterns = Object.entries(snapshot.patternCounts)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    lines.push(
      `session(${snapshot.sessionID}): steps=${snapshot.totalStepsObserved}, low_streak=${snapshot.consecutiveLowSteps}, cooldown=${snapshot.cooldownRemaining}, enforced=${snapshot.totalInterventions}, shadow=${snapshot.totalShadowTriggers}, suppressed=${snapshot.suppressedByCooldown}, patterns=[${patterns || "none"}]`,
    );
    if (snapshot.lastStep) {
      lines.push(
        `last_step: output=${snapshot.lastStep.outputTokens}, input_delta=${snapshot.lastStep.inputDeltaTokens ?? "n/a"}, tools=${snapshot.lastStep.toolCount}[${snapshot.lastStep.toolNames.join(",")}], failed=${snapshot.lastStep.failedToolCount}, finish=${snapshot.lastStep.finish}`,
      );
    }
  } else {
    lines.push("session: no steps recorded yet");
  }
  if (state?.pruneState && state.pruneState.pruneUpToTurn > 0) {
    const ps = state.pruneState;
    const st = state.lastPruneStats;
    lines.push(
      `prune: active (watermark <= Turn ${ps.pruneUpToTurn}, keep=${ps.keepRecent}${st ? `, saved=-${st.savedPct}%` : ""})`,
    );
  }
  if (includeFlow && state?.flow.sync().active && !state.isSubagent) {
    lines.push(state.flow.formatStatus(cfg.flowMaxAutoRounds));
  }
  return lines.join("\n");
}
