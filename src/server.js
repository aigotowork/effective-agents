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
        const commandName = coordinator.config.commandPrefix.replace(/^\/+/, "") || "ea";
        const cmdReg = await ctx.command.transform((editor) => {
          editor.add({
            name: commandName,
            description:
              "Effective Agents: status | prune | help | sprint | team | standard | flow | next | audit | spike | shadow | off",
            execute: async ({ sessionID, prompt, delivery }) => {
              const rawArgs = typeof prompt?.text === "string" ? prompt.text.trim() : "";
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
              await ctx.session.prompt({
                ...prompt,
                sessionID,
                text: res.promptText,
                delivery,
              });
            },
          });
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
