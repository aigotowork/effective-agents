import { DEFAULT_TELEMETRY_LOG_PATH, PLUGIN_ID } from "./contracts.js";
import { EfficiencyCoordinator } from "./runtime/EfficiencyCoordinator.js";

const ACTIVE_LOCATIONS_KEY = Symbol.for("effective-agents.opencode.activeLocations");
const activeLocations =
  globalThis[ACTIVE_LOCATIONS_KEY] instanceof Set
    ? globalThis[ACTIVE_LOCATIONS_KEY]
    : (globalThis[ACTIVE_LOCATIONS_KEY] = new Set());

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

function getLocationKey(ctx) {
  const loc = ctx?.location;
  if (!loc || typeof loc.directory !== "string") return "default";
  return `${loc.directory}\0${loc.workspaceID || ""}`;
}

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
    const key = getLocationKey(ctx);
    if (activeLocations.has(key)) {
      return () => {};
    }
    activeLocations.add(key);

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeLocations.delete(key);
    };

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

    const cleanup = async () => {
      abortController.abort();
      for (const reg of registrations) {
        try {
          await reg?.dispose?.();
        } catch {
          // Best-effort disposal on unload
        }
      }
      registrations.length = 0;
      release();
    };

    try {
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

      const promptReg = await ctx.session.hook("prompt", (event) => {
        coordinator.handlePromptHook(event);
      });
      if (promptReg) registrations.push(promptReg);

      if (ctx.command && typeof ctx.command.transform === "function") {
        const baseName = coordinator.config.commandPrefix.replace(/^\/+/, "") || "ea";
        const runNativeCommand = async (fixedSubcommand, { sessionID, prompt, delivery }) => {
          const userArgs = typeof prompt?.text === "string" ? prompt.text.trim() : "";
          const rawArgs = fixedSubcommand
            ? (userArgs ? `${fixedSubcommand} ${userArgs}` : fixedSubcommand)
            : userArgs;
          let sessionContext = null;
          if (/^prune(?:\s|$)/i.test(rawArgs) && sessionID && ctx.session?.context) {
            try {
              const ctxRes = await ctx.session.context({ sessionID });
              sessionContext = Array.isArray(ctxRes)
                ? ctxRes
                : Array.isArray(ctxRes?.data)
                  ? ctxRes.data
                  : null;
            } catch {
              sessionContext = null;
            }
          }
          const res = coordinator.executeCommand(sessionID, rawArgs, { sessionContext });
          if (sessionID && res.persistPrune && ctx?.storage) {
            try {
              if (res.persistPrune.op === "set" && typeof ctx.storage.set === "function") {
                await ctx.storage.set(`prune:${sessionID}`, res.persistPrune.value);
              } else if (res.persistPrune.op === "remove" && typeof ctx.storage.remove === "function") {
                await ctx.storage.remove(`prune:${sessionID}`);
              }
            } catch {
              // Best-effort persistence
            }
          }
          if (res.dispatch === "prompt") {
            await ctx.session.prompt({
              ...prompt,
              sessionID,
              text: res.promptText,
              delivery,
            });
            return;
          }
          // Pure control / status commands: zero-model synthetic receipt (never triggers an LLM turn)
          if (ctx.session && typeof ctx.session.synthetic === "function") {
            const firstLine = res.summary.split(/\r?\n/)[0] || res.summary;
            await ctx.session.synthetic({
              sessionID,
              text: res.summary,
              description: firstLine.slice(0, 140),
              resume: false,
              delivery,
              metadata: { source: PLUGIN_ID, action: res.action },
            });
            return;
          }
          await ctx.session.prompt({
            ...prompt,
            sessionID,
            text: res.summary,
            delivery,
          });
        };

        const commandDefs = [
          {
            name: baseName,
            sub: "",
            description: "查看 Effective Agents 状态与命令速查（支持 /ea help）",
          },
          {
            name: `${baseName}-prune`,
            sub: "prune",
            description: "无损剪枝历史过程 [all | N | off | status]（默认保留最近1轮）",
          },
          {
            name: `${baseName}-sprint`,
            sub: "sprint",
            description: "开启单 Agent 10 步冲刺模式 [可选任务，附任务立即执行]",
          },
          {
            name: `${baseName}-team`,
            sub: "team",
            description: "开启 8 轮主从并发冲刺模式 [可选任务，附任务立即执行]",
          },
          {
            name: `${baseName}-standard`,
            sub: "standard",
            description: "切回默认日常平衡模式",
          },
          {
            name: `${baseName}-flow`,
            sub: "flow",
            description: "启动/查看/关闭项目交付流 [<目标> | status | stop]",
          },
          {
            name: `${baseName}-next`,
            sub: "next",
            description: "推进 Flow 下一阶段 [--force]（TRIAGE 自动读盲评计数）",
          },
          {
            name: `${baseName}-audit`,
            sub: "audit",
            description: "记录本轮盲评计数 <p0> <p1> [p2]",
          },
          {
            name: `${baseName}-spike`,
            sub: "spike",
            description: "启动 6 步隔离范式实验 <假设> [| 指标]",
          },
          {
            name: `${baseName}-mode`,
            sub: "mode",
            description: "切换运行时守卫模式 <enforce | shadow | off | on | reset>",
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
