import { DEFAULT_TELEMETRY_LOG_PATH, PLUGIN_ID } from "./contracts.js";
import {
  DEFAULT_DASHBOARD_PORT,
  getSharedDashboardStatus,
  startSharedDashboard,
  stopSharedDashboard,
} from "./dashboard/DashboardServer.js";
import { TelemetryAggregator } from "./dashboard/TelemetryAggregator.js";
import { EfficiencyCoordinator } from "./runtime/EfficiencyCoordinator.js";
import { loadEaRpc } from "./rpc.js";
import {
  LEAD_ONLY_SUBCOMMANDS,
  TARGETABLE_SUBCOMMANDS,
  parseCommandWithTargets,
} from "./runtime/SubagentRegistry.js";

// Reloads can overlap. Each host context owns an independent command registry.
const activeContexts = new WeakSet();

const SUBSCRIBED_EVENTS = [
  "session.created",
  "session.deleted",
  "session.step.started",
  "session.step.ended",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
];

/**
 * OpenCode's shared server broadcasts events from all loaded locations to every
 * subscriber. Restrict each plugin instance to events matching its own location
 * so multi-project servers never duplicate state updates or JSONL telemetry.
 * @param {any} event
 * @param {any} pluginLocation
 * @returns {boolean}
 */
function matchesLocation(event, pluginLocation) {
  const eventLoc = event?.location;
  if (!eventLoc || !pluginLocation || typeof pluginLocation.directory !== "string") {
    return true;
  }
  if (typeof eventLoc.directory === "string" && eventLoc.directory !== pluginLocation.directory) {
    return false;
  }
  const eventWs = eventLoc.workspaceID || "";
  const pluginWs = pluginLocation.workspaceID || "";
  return eventWs === pluginWs;
}

/**
 * OpenCode V2 server plugin entrypoint.
 * Loaded automatically from `.opencode/plugins/effective-agents/` or via `opencode.json(c)` `plugins`.
 */
export default {
  id: PLUGIN_ID,
  async setup(ctx) {
    if (activeContexts.has(ctx)) return () => {};

    const rawOptions = ctx?.options && typeof ctx.options === "object" ? ctx.options : {};
    const runtimeOptions = {
      telemetryLogPath: DEFAULT_TELEMETRY_LOG_PATH,
      projectDir: typeof ctx?.location?.directory === "string" ? ctx.location.directory : null,
      ...rawOptions,
    };
    const coordinator = new EfficiencyCoordinator(runtimeOptions);
    const abortController = new AbortController();
    /** @type {Array<{ dispose?: () => Promise<void> | void }>} */
    const registrations = [];

    activeContexts.add(ctx);
    const cleanup = async () => {
      if (abortController.signal.aborted) return;
      abortController.abort();
      for (const reg of registrations) {
        try {
          await reg?.dispose?.();
        } catch {
          // Best-effort disposal on unload
        }
      }
      registrations.length = 0;
      activeContexts.delete(ctx);
    };

    try {
      // Expose real-time HUD & guard-alert RPC channel for the ./tui part
      if (ctx?.rpc && typeof ctx.rpc.register === "function") {
        try {
          const eaRpc = await loadEaRpc();
          const rpcReg = await ctx.rpc.register(eaRpc, {
            getSessionHud: async (input) => {
              const sid = typeof input?.sessionID === "string" ? input.sessionID : "";
              return coordinator.getSessionHud(sid);
            },
            getSessionTrace: async (input) => {
              const sid = typeof input?.sessionID === "string" ? input.sessionID : "";
              const inMem = coordinator.getSessionTrace(sid);
              if (inMem.steps.length > 0) return inMem;
              try {
                const logPath = coordinator.config.telemetryLogPath || DEFAULT_TELEMETRY_LOG_PATH;
                const agg = new TelemetryAggregator(logPath, { dbPath: null });
                const fallbackDetail = agg.getSessionDetail(sid);
                return coordinator.getSessionTrace(sid, { fallbackDetail });
              } catch {
                return inMem;
              }
            },
            setHudVisibility: async (input) => {
              const sid = typeof input?.sessionID === "string" ? input.sessionID : "";
              const visible = input?.visible !== false;
              return coordinator.setSessionHudVisible(sid, visible);
            },
          });
          if (rpcReg) {
            registrations.push(rpcReg);
            if (rpcReg.events && typeof rpcReg.events.emit === "function") {
              coordinator.setHudListener((eventName, payload) => {
                void Promise.resolve(rpcReg.events.emit(eventName, payload)).catch(() => {});
              });
            }
          }
        } catch {
          // RPC registration is optional for headless/non-RPC hosts
        }
      }

      // Hydrate persisted per-session prune watermarks from ctx.storage (best-effort)
      if (ctx?.storage && typeof ctx.storage.scan === "function") {
        try {
          const page = await ctx.storage.scan({ prefix: "prune:", limit: 200 });
          for (const entry of page?.entries || []) {
            if (typeof entry?.key === "string" && entry.key.startsWith("prune:")) {
              coordinator.setSessionPruneState(entry.key.slice(6), entry.value);
            }
          }
        } catch {
          // Storage scan is best-effort
        }
      }

      void (async () => {
        try {
          for await (const event of ctx.event.subscribe({
            types: SUBSCRIBED_EVENTS,
            signal: abortController.signal,
          })) {
            if (!matchesLocation(event, ctx?.location)) continue;
            coordinator.handleEvent(event);
            if (event?.type === "session.deleted" && event?.data?.sessionID && ctx?.storage?.remove) {
              void Promise.resolve(ctx.storage.remove(`prune:${event.data.sessionID}`)).catch(() => {});
            }
          }
        } catch {
          // Stream closed or aborted on plugin unload
        }
      })();

      const contextReg = await ctx.session.hook("context", (event) => {
        coordinator.handleContextHook(event);
      });
      if (contextReg) registrations.push(contextReg);

      // After reload, session.created may have been missed. Resolve only on control paths.
      const identifyLead = async (sessionID) => {
        if (!sessionID || coordinator.registry.getSession(sessionID) || !ctx.session.get) return;
        const result = await ctx.session.get({ sessionID });
        const parentID = (result?.data || result)?.parentID;
        if (parentID) coordinator.getOrCreateSession(sessionID, { isSubagent: true, parentID });
      };
      const promptReg = await ctx.session.hook("prompt", (event) => {
        if (/^\s*\/(?:ea|effective-agents)[ -](?:flow|next|audit|spike)\b/i.test(event.prompt?.text)) {
          return identifyLead(event.sessionID).then(() => { coordinator.handlePromptHook(event); });
        }
        coordinator.handlePromptHook(event);
      });
      if (promptReg) registrations.push(promptReg);

      // Progress must never start another model turn or prevent a phase handoff.
      const notifyFlow = async (sessionID, text, action, delivery = "steer") => {
        if (!text || !ctx.session.synthetic) return;
        try {
          await ctx.session.synthetic({ sessionID, text, description: text, delivery, resume: false,
            metadata: { source: PLUGIN_ID, action } });
        } catch {
          // The phase has already changed; retain the original prompt/tool result.
        }
      };

      // Persist enforced guard reminders into the real session message history (zero extra model turn)
      // so subsequent steps continue to see the guidance during the long cooldown window.
      if (ctx.session && typeof ctx.session.synthetic === "function") {
        coordinator.setGuardPersistListener((sessionID, directive, pending) => {
          const desc = `[ea] Guard L${pending?.level || 1} · ${pending?.pattern || "guard"}`;
          void Promise.resolve(
            ctx.session.synthetic({
              sessionID,
              text: directive,
              description: desc,
              delivery: "steer",
              resume: false,
              metadata: {
                source: PLUGIN_ID,
                action: "guard-intervention",
                pattern: pending?.pattern || "guard",
                level: pending?.level || 1,
              },
            }),
          ).catch(() => {});
        });
      }

      if (ctx.tool && typeof ctx.tool.transform === "function") {
        const toolReg = await ctx.tool.transform((editor) => {
          editor.add({
            name: "ea_flow_advance",
            description:
              "Use only when explicitly requested by the current session directive.",
            input: {
              type: "object",
              properties: {
                summary: {
                  type: "string",
                  description: "Concise 1-line completion summary.",
                },
                p0: {
                  type: "integer",
                  minimum: 0,
                  description: "Optional P0 count.",
                },
                p1: {
                  type: "integer",
                  minimum: 0,
                  description: "Optional P1 count.",
                },
                p2: {
                  type: "integer",
                  minimum: 0,
                  description: "Optional P2 count.",
                },
                target: {
                  type: "string",
                  enum: ["build", "design", "ship"],
                  description: "Optional TRIAGE routing override: build (same-round fix), design (next-round redesign), or ship.",
                },
                auditScope: {
                  type: "string",
                  enum: ["none", "targeted", "full"],
                  description: "Optional post-BUILD audit scope: none (ship after verification), targeted (re-audit prior P0/P1 & diff), or full.",
                },
              },
              additionalProperties: false,
            },
            options: { codemode: false },
            execute: async (input, context) => {
              const sessionID = context?.sessionID || null;
              await identifyLead(sessionID);
              const res = coordinator.executeFlowAdvanceTool(sessionID, input || {});
              if (sessionID && res.persistPrune && ctx?.storage) {
                try {
                  if (res.persistPrune.op === "set" && typeof ctx.storage.set === "function") {
                    await ctx.storage.set(`prune:${sessionID}`, res.persistPrune.value);
                  }
                } catch {
                  // Best-effort persistence
                }
              }
              await notifyFlow(sessionID, res.receipt, "flow-progress");
              return { content: res.text };
            },
          });
        });
        if (toolReg) registrations.push(toolReg);
      }

      if (ctx.command && typeof ctx.command.transform === "function") {
        const baseName = coordinator.config.commandPrefix.replace(/^\/+/, "") || "ea";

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
          if (includeParent && !coordinator.registry.getSession(sessionID)?.parentID && typeof ctx.session.get === "function") {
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

        const runNativeCommand = async (fixedSubcommand, { sessionID, prompt, delivery }) => {
          const userArgs = typeof prompt?.text === "string" ? prompt.text.trim() : "";
          const rawArgs = fixedSubcommand
            ? (userArgs ? `${fixedSubcommand} ${userArgs}` : fixedSubcommand)
            : userArgs;
          const parsed = parseCommandWithTargets(rawArgs);

          // 1. `/ea-agents` (or `/ea agents`): hydrate children and render team list
          if (parsed.subcommand === "agents") {
            await hydrateChildren(sessionID, false);
            const summary = coordinator.formatAgentsList(sessionID);
            await emitSynthetic(sessionID, summary, "agents", delivery, prompt);
            return;
          }

          // 2. `/ea-send #1 [#2|#all] <message>` (always steer delivery)
          if (parsed.subcommand === "send") {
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
            return;
          }

          // 3. Targeted EA commands: `/ea-mode #1 #2 enforce`, `/ea-sprint #1 [task]`, `/ea-standard #all`, `/ea-prune #1 off`, `/ea #1`
          if (parsed.targets.length > 0) {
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
                sessionContext: contexts[i], targeted: true,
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
            return;
          }

          if (/^(flow|next|audit|spike)$/.test(parsed.subcommand)) await identifyLead(sessionID);
          const sessionContext = /^prune(?:\s|$)/i.test(rawArgs) ? await fetchSessionContext(sessionID) : null;
          const res = coordinator.executeCommand(sessionID, rawArgs, { sessionContext });
          if (res.action === "dashboard") {
            const argStr = String(res.dashboardArgs || "").trim();
            const lowerArg = argStr.toLowerCase();
            const logPath = coordinator.config.telemetryLogPath || DEFAULT_TELEMETRY_LOG_PATH;
            try {
              if (lowerArg === "stop" || lowerArg === "off" || lowerArg === "close") {
                const stopped = await stopSharedDashboard();
                res.summary = stopped
                  ? "[ea] 已停止本地效能遥测 Web 面板。"
                  : "[ea] 效能遥测面板当前未运行。";
              } else if (lowerArg === "status") {
                const st = getSharedDashboardStatus();
                res.summary = st.running
                  ? `[ea] 效能遥测面板运行中：${st.url}（数据源：${logPath}）。停止用 /ea-dashboard stop。`
                  : "[ea] 效能遥测面板未运行。执行 /ea-dashboard（或 /ea dashboard）手动启动。";
              } else {
                const portMatch = argStr.match(/(?:--port|-p)\s+(\d+)|^(\d+)$/);
                const port = portMatch ? Number(portMatch[1] || portMatch[2]) : DEFAULT_DASHBOARD_PORT;
                const started = await startSharedDashboard({ logPath, port });
                res.summary = started.alreadyRunning
                  ? `[ea] 效能遥测面板已在运行：${started.url}（实时 SSE 推送，停止用 /ea-dashboard stop）。`
                  : `[ea] 效能遥测面板已启动：${started.url}（监听局域网，实时 SSE 推送，数据源：${logPath}）。停止用 /ea-dashboard stop。`;
              }
            } catch (err) {
              res.summary = `[ea] 启动效能遥测面板失败：${err?.message || err}`;
            }
            res.promptText = res.summary;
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
          // Pure control / status commands: zero-model synthetic receipt (never triggers an LLM turn)
          await emitSynthetic(sessionID, res.summary, res.action, delivery, prompt);
        };

        const commandDefs = [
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
            description: "无损剪枝历史过程 [#目标] [all | N | off | status]（默认保留最近1轮）",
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

        const cmdReg = await ctx.command.transform((editor) => {
          for (const def of commandDefs) {
            editor.add({
              name: def.name,
              description: def.description,
              execute: (invocation) => runNativeCommand(def.sub, invocation),
            });
          }
        });
        if (cmdReg) registrations.push(cmdReg);
      }
    } catch (error) {
      await cleanup();
      throw error;
    }

    return cleanup;
  },
};
