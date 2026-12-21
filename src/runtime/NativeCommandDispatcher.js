import { DEFAULT_TELEMETRY_LOG_PATH, PLUGIN_ID } from "../contracts.js";
import {
  LEAD_ONLY_SUBCOMMANDS,
  TARGETABLE_SUBCOMMANDS,
  parseCommandWithTargets,
} from "./SubagentRegistry.js";

/**
 * Host adapter for OpenCode V2 native `/ea*` slash commands.
 * Isolates session hydration, storage persistence, subagent targeting, and dashboard lifecycle
 * from the server plugin composition root.
 * @param {{
 *   ctx: any,
 *   coordinator: import("./EfficiencyCoordinator.js").EfficiencyCoordinator,
 *   baseName: string,
 *   identifyLead: (sessionID: string | null) => Promise<void>,
 *   notifyFlow: (sessionID: string, text: string, action: string, delivery?: string) => Promise<void>,
 *   dashboardControl: {
 *     defaultPort: number,
 *     start: (opts: { logPath: string, port: number }) => Promise<{ url: string, alreadyRunning?: boolean }>,
 *     stop: () => Promise<boolean>,
 *     status: () => { running: boolean, url?: string | null },
 *   },
 * }} deps
 */
export function createNativeCommandDispatcher({
  ctx,
  coordinator,
  baseName,
  identifyLead,
  notifyFlow,
  dashboardControl,
}) {
  const hydrateChildren = async (sessionID, includeParent = false) => {
    if (!sessionID || !ctx.session) return;
    if (typeof ctx.session.list === "function") {
      try {
        const listRes = await ctx.session.list({ parentID: sessionID, limit: 100 });
        coordinator.registry.syncChildrenFromList(sessionID, listRes);
      } catch {
        // Best-effort hydration from server session list
      }
    }
    if (
      includeParent &&
      !coordinator.registry.getSession(sessionID)?.parentID &&
      typeof ctx.session.get === "function"
    ) {
      try {
        const info = await ctx.session.get({ sessionID });
        const data = info?.data || info;
        if (data?.parentID) {
          coordinator.registry.registerSession({
            sessionID,
            parentID: data.parentID,
            agent: typeof data.agent === "string" ? data.agent : null,
            title: typeof data.title === "string" ? data.title : "",
          });
        }
      } catch {
        // Best-effort parent lookup
      }
    }
  };

  const persistPruneState = async (targetSessionID, persistPrune) => {
    if (!targetSessionID || !persistPrune || !ctx?.storage) return;
    try {
      if (persistPrune.op === "set" && typeof ctx.storage.set === "function") {
        await ctx.storage.set(`prune:${targetSessionID}`, persistPrune.value);
      } else if (persistPrune.op === "remove" && typeof ctx.storage.remove === "function") {
        await ctx.storage.remove(`prune:${targetSessionID}`);
      }
    } catch {
      // Best-effort persistence
    }
  };

  const fetchSessionContext = async (targetSessionID) => {
    if (!targetSessionID || !ctx.session?.context) return null;
    try {
      const ctxRes = await ctx.session.context({ sessionID: targetSessionID });
      return Array.isArray(ctxRes)
        ? ctxRes
        : Array.isArray(ctxRes?.data)
          ? ctxRes.data
          : null;
    } catch {
      return null;
    }
  };

  const emitSynthetic = async (sessionID, summary, action, delivery, prompt) => {
    if (ctx.session && typeof ctx.session.synthetic === "function") {
      const firstLine = summary.split(/\r?\n/)[0] || summary;
      await ctx.session.synthetic({
        sessionID,
        text: summary,
        description: firstLine.slice(0, 140),
        resume: false,
        delivery,
        metadata: { source: PLUGIN_ID, action },
      });
      return;
    }
    await ctx.session.prompt({
      ...prompt,
      sessionID,
      text: summary,
      delivery,
    });
  };

  const handleSendCommand = async (sessionID, parsed, delivery, prompt) => {
    if (parsed.targets.length === 0 || !parsed.rest) {
      await emitSynthetic(
        sessionID,
        "[ea] 用法：/ea-send #1 [#2|#all|#running] <指导消息>（支持 #编号、#别名、#all、#running、#idle、#parent；正文以 # 开头时用 -- 分隔）。",
        "send-usage",
        delivery,
        prompt,
      );
      return;
    }
    const needsParent = parsed.targets.some((t) => t.toLowerCase() === "#parent");
    await hydrateChildren(sessionID, needsParent);
    const resolved = coordinator.registry.resolveTargets(sessionID, parsed.targets);
    if (!resolved.ok) {
      await emitSynthetic(sessionID, resolved.error, "send-error", delivery, prompt);
      return;
    }
    const results = await Promise.allSettled(
      resolved.targets.map((target) =>
        ctx.session.prompt({
          sessionID: target.sessionID,
          text: parsed.rest,
          delivery: "steer",
        }),
      ),
    );
    let okCount = 0;
    const lines = [];
    for (let i = 0; i < resolved.targets.length; i += 1) {
      const target = resolved.targets[i];
      const r = results[i];
      if (r.status === "fulfilled") {
        okCount += 1;
        const stateText = target.status === "running" ? "已投递(steer) · 运行中" : "已投递(steer) · 唤醒会话";
        lines.push(`  ${target.label}  ${stateText}`);
      } else {
        lines.push(`  ${target.label}  投递失败：${r.reason?.message || r.reason}`);
      }
    }
    coordinator.recordCommandTelemetry(sessionID, "agent-send", {
      targetCount: resolved.targets.length,
      deliveredCount: okCount,
    });
    const summary = [`[ea] 消息已投递 ${okCount}/${resolved.targets.length}`, ...lines].join("\n");
    await emitSynthetic(sessionID, summary, "agent-send", delivery, prompt);
  };

  const handleTargetedCommand = async (sessionID, parsed, delivery, prompt) => {
    if (LEAD_ONLY_SUBCOMMANDS.has(parsed.subcommand)) {
      await emitSynthetic(
        sessionID,
        `[ea] /${baseName}-${parsed.subcommand} 仅允许在主控会话执行，不支持指定 #目标。`,
        "target-forbidden",
        delivery,
        prompt,
      );
      return;
    }
    if (!TARGETABLE_SUBCOMMANDS.has(parsed.subcommand)) {
      await emitSynthetic(
        sessionID,
        `[ea] 命令 ${parsed.subcommand || baseName} 不支持指定 #目标。`,
        "target-unsupported",
        delivery,
        prompt,
      );
      return;
    }
    const needsParent = parsed.targets.some((t) => t.toLowerCase() === "#parent");
    await hydrateChildren(sessionID, needsParent);
    const resolved = coordinator.registry.resolveTargets(sessionID, parsed.targets);
    if (!resolved.ok) {
      await emitSynthetic(sessionID, resolved.error, "target-error", delivery, prompt);
      return;
    }

    const targetArgs = parsed.subcommand
      ? (parsed.rest ? `${parsed.subcommand} ${parsed.rest}` : parsed.subcommand)
      : parsed.rest;
    const needsContext = parsed.subcommand === "prune";
    const contexts = needsContext
      ? await Promise.all(resolved.targets.map((t) => fetchSessionContext(t.sessionID)))
      : resolved.targets.map(() => null);

    const lines = [];
    let okCount = 0;
    for (let i = 0; i < resolved.targets.length; i += 1) {
      const target = resolved.targets[i];
      const targetRes = coordinator.executeCommand(target.sessionID, targetArgs, {
        sessionContext: contexts[i],
        targeted: true,
      });
      await persistPruneState(target.sessionID, targetRes.persistPrune);
      if (targetRes.dispatch === "prompt") {
        try {
          await ctx.session.prompt({
            sessionID: target.sessionID,
            text: targetRes.promptText,
            delivery: "steer",
          });
          okCount += 1;
          lines.push(`  ${target.label}  ${targetRes.summary.replace(/^\[ea\]\s*/, "")}（已 steer 派发任务）`);
        } catch (err) {
          lines.push(`  ${target.label}  派发失败：${err?.message || err}`);
        }
      } else {
        okCount += 1;
        const concise = targetRes.summary.replace(/^\[ea\]\s*/, "").replace(/\n/g, "\n    ");
        lines.push(`  ${target.label}  ${concise}`);
      }
    }
    const cmdLabel = parsed.subcommand ? `/${baseName}-${parsed.subcommand}` : `/${baseName}`;
    const summary = [`[ea] 已对 ${okCount}/${resolved.targets.length} 个目标执行 ${cmdLabel}`, ...lines].join("\n");
    await emitSynthetic(sessionID, summary, `targeted-${parsed.subcommand || "status"}`, delivery, prompt);
  };

  const handleDashboardAction = async (res) => {
    const argStr = String(res.dashboardArgs || "").trim();
    const lowerArg = argStr.toLowerCase();
    const logPath = coordinator.config.telemetryLogPath || DEFAULT_TELEMETRY_LOG_PATH;
    try {
      if (lowerArg === "stop" || lowerArg === "off" || lowerArg === "close") {
        const stopped = await dashboardControl.stop();
        res.summary = stopped
          ? "[ea] 已停止本地效能遥测 Web 面板。"
          : "[ea] 效能遥测面板当前未运行。";
      } else if (lowerArg === "status") {
        const st = dashboardControl.status();
        res.summary = st.running
          ? `[ea] 效能遥测面板运行中：${st.url}（数据源：${logPath}）。停止用 /ea-dashboard stop。`
          : "[ea] 效能遥测面板未运行。执行 /ea-dashboard（或 /ea dashboard）手动启动。";
      } else {
        const portMatch = argStr.match(/(?:--port|-p)\s+(\d+)|^(\d+)$/);
        const port = portMatch ? Number(portMatch[1] || portMatch[2]) : dashboardControl.defaultPort;
        const started = await dashboardControl.start({ logPath, port });
        res.summary = started.alreadyRunning
          ? `[ea] 效能遥测面板已在运行：${started.url}（实时 SSE 推送，停止用 /ea-dashboard stop）。`
          : `[ea] 效能遥测面板已启动：${started.url}（监听局域网，实时 SSE 推送，数据源：${logPath}）。停止用 /ea-dashboard stop。`;
      }
    } catch (err) {
      res.summary = `[ea] 启动效能遥测面板失败：${err?.message || err}`;
    }
    res.promptText = res.summary;
  };

  return async (fixedSubcommand, { sessionID, prompt, delivery }) => {
    const userArgs = typeof prompt?.text === "string" ? prompt.text.trim() : "";
    const rawArgs = fixedSubcommand
      ? (userArgs ? `${fixedSubcommand} ${userArgs}` : fixedSubcommand)
      : userArgs;
    const parsed = parseCommandWithTargets(rawArgs);

    if (parsed.subcommand === "agents") {
      await hydrateChildren(sessionID, false);
      const summary = coordinator.formatAgentsList(sessionID);
      await emitSynthetic(sessionID, summary, "agents", delivery, prompt);
      return;
    }
    if (parsed.subcommand === "send") {
      await handleSendCommand(sessionID, parsed, delivery, prompt);
      return;
    }
    if (parsed.targets.length > 0) {
      await handleTargetedCommand(sessionID, parsed, delivery, prompt);
      return;
    }

    if (/^(flow|next|audit|spike)$/.test(parsed.subcommand)) await identifyLead(sessionID);
    const sessionContext = /^prune(?:\s|$)/i.test(rawArgs) ? await fetchSessionContext(sessionID) : null;
    const res = coordinator.executeCommand(sessionID, rawArgs, { sessionContext });
    if (res.action === "dashboard") {
      await handleDashboardAction(res);
    }
    await persistPruneState(sessionID, res.persistPrune);
    if (res.dispatch === "prompt") {
      if (res.action.startsWith("flow-")) await notifyFlow(sessionID, res.summary, res.action, delivery);
      await ctx.session.prompt({
        ...prompt,
        sessionID,
        text: res.promptText,
        delivery,
      });
      return;
    }
    await emitSynthetic(sessionID, res.summary, res.action, delivery, prompt);
  };
}
