import { DEFAULT_TELEMETRY_LOG_PATH, PLUGIN_ID } from "./contracts.js";
import {
  DEFAULT_DASHBOARD_PORT,
  getSharedDashboardStatus,
  startSharedDashboard,
  stopSharedDashboard,
} from "./dashboard/DashboardServer.js";
import { TelemetryAggregator } from "./dashboard/TelemetryAggregator.js";
import { loadEaRpc } from "./rpc.js";
import { getCommandDefinitions } from "./runtime/CommandRouter.js";
import { EfficiencyCoordinator } from "./runtime/EfficiencyCoordinator.js";
import { createNativeCommandDispatcher } from "./runtime/NativeCommandDispatcher.js";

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
 * OpenCode V2 server plugin composition root.
 * Wires host RPC, storage, event bus, hooks, Flow advance tool, and native `/ea*` commands.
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
      // 1. Real-time HUD & guard-alert RPC channel for the ./tui part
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

      // 2. Hydrate persisted per-session prune watermarks from ctx.storage
      if (ctx?.storage && typeof ctx.storage.scan === "function") {
        try {
          const page = await ctx.storage.scan({ prefix: "prune:", limit: 200 });
          for (const entry of page?.entries || []) {
            if (typeof entry?.key === "string" && entry.key.startsWith("prune:")) {
              // An unresolved command belongs to the original request, never a future turn.
              if (entry.value?.pendingKeepRecent != null) {
                await ctx.storage.remove?.(entry.key);
              } else {
                coordinator.setSessionPruneState(entry.key.slice(6), entry.value);
              }
            }
          }
        } catch {
          // Storage scan is best-effort
        }
      }

      // 3. Subscribe to location-scoped session/tool lifecycle events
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

      // 4. Context and prompt hooks
      const contextReg = await ctx.session.hook("context", async (event) => {
        const prior = coordinator.sessions.get(event.sessionID)?.pruneState;
        coordinator.handleContextHook(event);
        const next = coordinator.sessions.get(event.sessionID)?.pruneState;
        if (!prior || prior === next || !ctx.storage) return;
        const key = `prune:${event.sessionID}`;
        try {
          const stored = await ctx.storage.get?.(key);
          if (stored?.updatedAt != null && stored.updatedAt !== prior.updatedAt) return;
          if (coordinator.sessions.get(event.sessionID)?.pruneState !== next) return;
          if (next) await ctx.storage.set?.(key, next);
          else await ctx.storage.remove?.(key);
        } catch {
          // A failed storage write cannot bypass checkpoint validation on reload.
        }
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
          return identifyLead(event.sessionID).then(() => {
            coordinator.handlePromptHook(event);
          });
        }
        coordinator.handlePromptHook(event);
      });
      if (promptReg) registrations.push(promptReg);

      // Progress receipts must never start another model turn or prevent a phase handoff.
      const notifyFlow = async (sessionID, text, action, delivery = "steer") => {
        if (!text || !ctx.session.synthetic) return;
        try {
          await ctx.session.synthetic({
            sessionID,
            text,
            description: text,
            delivery,
            resume: false,
            metadata: { source: PLUGIN_ID, action },
          });
        } catch {
          // Phase has already changed; retain the original prompt/tool result.
        }
      };

      // Persist enforced guard reminders into real session message history (zero extra model turn)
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

      // 5. Lead-agent Flow transition tool (`ea_flow_advance`)
      if (ctx.tool && typeof ctx.tool.transform === "function") {
        const toolReg = await ctx.tool.transform((editor) => {
          editor.add({
            name: "ea_flow_advance",
            description: "Use only when explicitly requested by the current session directive.",
            input: {
              type: "object",
              properties: {
                summary: {
                  type: "string",
                  description: "Concise 1-line completion summary.",
                },
                p0: { type: "integer", minimum: 0, description: "Optional P0 count." },
                p1: { type: "integer", minimum: 0, description: "Optional P1 count." },
                p2: { type: "integer", minimum: 0, description: "Optional P2 count." },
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

      // 6. Native `/ea*` slash commands
      if (ctx.command && typeof ctx.command.transform === "function") {
        const baseName = coordinator.config.commandPrefix.replace(/^\/+/, "") || "ea";
        const dispatchCommand = createNativeCommandDispatcher({
          ctx,
          coordinator,
          baseName,
          identifyLead,
          notifyFlow,
          dashboardControl: {
            defaultPort: DEFAULT_DASHBOARD_PORT,
            start: startSharedDashboard,
            stop: stopSharedDashboard,
            status: getSharedDashboardStatus,
          },
        });
        const cmdReg = await ctx.command.transform((editor) => {
          for (const def of getCommandDefinitions(baseName)) {
            editor.add({
              name: def.name,
              description: def.description,
              execute: (invocation) => dispatchCommand(def.sub, invocation),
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
