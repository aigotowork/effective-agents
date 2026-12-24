import { Plugin } from "@opencode/plugin/tui";
import { Rpc } from "@opencode/plugin/rpc";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { fmtCompactTokens, fmtSignedCompactTokens, formatHudLine } from "./domain/HudFormatter.js";
import { createEaRpc } from "./rpc.js";
import { watchHud } from "./HudSync.js";

const EaRpc = createEaRpc(Rpc);

function pickToneColor(theme, tone) {
  const t = theme || {};
  if (tone === "error") {
    return t.status?.error ?? t.error ?? t.accent?.error ?? "#f26444";
  }
  if (tone === "warning") {
    return t.status?.warning ?? t.warning ?? t.accent?.warning ?? "#e8b243";
  }
  if (tone === "success") {
    return t.status?.success ?? t.success ?? t.accent?.success ?? "#34d399";
  }
  return t.text?.muted ?? t.text?.subtle ?? t.text?.base ?? undefined;
}

function padRight(str, width) {
  const s = String(str ?? "");
  return s.length >= width ? s.slice(0, width) : s + " ".repeat(width - s.length);
}

function padLeft(str, width) {
  const s = String(str ?? "");
  return s.length >= width ? s.slice(0, width) : " ".repeat(width - s.length) + s;
}

export default Plugin.define({
  id: "effective-agents.tui",
  setup(context) {
    const ea = context.client.rpc(EaRpc);
    const [hudMap, setHudMap] = createSignal({});
    const [localHidden, setLocalHidden] = createSignal(false);
    const [traceData, setTraceData] = createSignal(null);
    const [traceError, setTraceError] = createSignal("");
    const [traceOpenSid, setTraceOpenSid] = createSignal("");
    const sessionLocations = new Map();

    const rememberLocation = (sessionID, loc) => {
      if (!sessionID || !loc || typeof loc.directory !== "string" || !loc.directory) return;
      sessionLocations.set(sessionID, {
        directory: loc.directory,
        ...(typeof loc.workspaceID === "string" && loc.workspaceID ? { workspaceID: loc.workspaceID } : {}),
      });
    };

    const resolveLocation = (sessionID) => {
      const fromStore = sessionID ? context.data?.session?.get?.(sessionID)?.location : null;
      if (fromStore && typeof fromStore.directory === "string" && fromStore.directory) {
        return {
          directory: fromStore.directory,
          ...(typeof fromStore.workspaceID === "string" && fromStore.workspaceID
            ? { workspaceID: fromStore.workspaceID }
            : {}),
        };
      }
      const remembered = sessionID ? sessionLocations.get(sessionID) : null;
      if (remembered) return remembered;
      const fallback = context.location ?? context.data?.location?.default?.() ?? null;
      if (fallback && typeof fallback.directory === "string" && fallback.directory) {
        return {
          directory: fallback.directory,
          ...(typeof fallback.workspaceID === "string" && fallback.workspaceID
            ? { workspaceID: fallback.workspaceID }
            : {}),
        };
      }
      return null;
    };

    const rpcOpts = (sessionID) => {
      const location = resolveLocation(sessionID);
      return location ? { location } : undefined;
    };

    const upsertHud = (snap) => {
      if (!snap || typeof snap.sessionID !== "string" || !snap.sessionID) return;
      setHudMap((prev) => {
        const existing = prev[snap.sessionID];
        if (typeof snap.rev === "number" && typeof existing?.rev === "number" && snap.rev < existing.rev) {
          return prev;
        }
        return { ...prev, [snap.sessionID]: snap };
      });
    };

    const activeSessionID = createMemo(() => {
      const route = context.ui.router.current();
      if (route && route.type === "session" && typeof route.sessionID === "string") {
        return route.sessionID;
      }
      return "";
    });

    const hudWatchers = new Set();

    const refreshTrace = async (sessionID) => {
      if (!sessionID) return;
      setTraceError("");
      const opts = rpcOpts(sessionID);
      try {
        const data = await ea.getSessionTrace({ sessionID }, opts);
        if (data) {
          setTraceData(data);
          return;
        }
      } catch (err) {
        // Fallback: retry once without explicit location if a location-scoped call failed
        if (opts) {
          try {
            const data = await ea.getSessionTrace({ sessionID });
            if (data) {
              setTraceData(data);
              return;
            }
          } catch {
            // Surface the primary error below
          }
        }
        setTraceError(err?.message || String(err));
      }
    };

    const openTraceDialog = (sessionID) => {
      const sid = sessionID || activeSessionID();
      if (!sid) {
        context.ui.toast.show({
          title: "Effective Agents",
          message: "请在会话内打开轨迹面板",
          variant: "info",
          duration: 2500,
        });
        return;
      }
      if (traceData()?.sessionID !== sid) {
        setTraceData(null);
      }
      setTraceError("");
      setTraceOpenSid(sid);
      void refreshTrace(sid);

      context.ui.dialog.show(
        () => {
          const [tab, setTab] = createSignal("steps");

          context.keymap.layer(() => ({
            priority: 20,
            commands: [
              {
                id: "effective-agents.trace.switch-tab",
                bind: "tab",
                run: () => setTab((cur) => (cur === "steps" ? "turns" : "steps")),
              },
              {
                id: "effective-agents.trace.refresh",
                bind: "r",
                run: () => void refreshTrace(sid),
              },
            ],
          }));

          const muted = () => context.theme?.text?.muted ?? context.theme?.text?.subtle ?? undefined;
          const base = () => context.theme?.text?.base ?? undefined;
          const okColor = () => pickToneColor(context.theme, "success");
          const warnColor = () => pickToneColor(context.theme, "warning");
          const errColor = () => pickToneColor(context.theme, "error");

          const stepRowColor = (st) => {
            if (st.guardLevel >= 2 || st.failedToolCount > 0) return errColor();
            if (st.guardLevel === 1 || st.lowEfficiency) return warnColor();
            if (st.batched) return okColor();
            return base();
          };

          return (
            <box flexDirection="column" gap={1} padding={1} width="100%" height="100%">
              <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
                <text fg={base()}>
                  {"EA 会话轨迹 · " + (traceData()?.profile || "standard") + " (" + (traceData()?.mode || "enforce") + ")"}
                </text>
                <box flexDirection="row" gap={2}>
                  <box onMouseDown={() => setTab("steps")}>
                    <text fg={tab() === "steps" ? okColor() : muted()}>
                      {tab() === "steps" ? "[按步 Steps]" : " 按步 Steps "}
                    </text>
                  </box>
                  <box onMouseDown={() => setTab("turns")}>
                    <text fg={tab() === "turns" ? okColor() : muted()}>
                      {tab() === "turns" ? "[按轮 Turns]" : " 按轮 Turns "}
                    </text>
                  </box>
                  <box onMouseDown={() => context.ui.dialog.clear()}>
                    <text fg={muted()}>[Esc 关闭]</text>
                  </box>
                </box>
              </box>

              <Show
                when={traceData()}
                fallback={
                  <Show
                    when={traceError()}
                    fallback={<text fg={muted()}>正在加载会话轨迹…</text>}
                  >
                    <text fg={errColor()}>{`加载会话轨迹失败：${traceError()}（按 R 重试）`}</text>
                  </Show>
                }
              >
                {(data) => (
                  <>
                    <box flexDirection="row" gap={2} flexShrink={0}>
                      <text fg={muted()}>
                        {`${data().totalTurns} 轮 · ${data().totalSteps} 步 · ${data().totalTools} 工具 (${data().avgToolsPerStep}/step) · 均出 ${fmtCompactTokens(data().avgOutputPerStep)} · 均+ΔIn ${fmtCompactTokens(data().avgDeltaInPerStep)} · Cache ${data().cacheHitRatePct}% · 守卫 ${data().interventions}`}
                      </text>
                    </box>

                    <Show
                      when={tab() === "steps"}
                      fallback={
                        <box flexDirection="column" flexGrow={1} minHeight={0}>
                          <text fg={muted()} flexShrink={0}>
                            {padRight("Turn", 8) +
                              padRight("Steps", 12) +
                              padLeft("Tools", 7) +
                              padLeft("Start→Peak In", 17) +
                              padLeft("总Out(Cache%)", 16) +
                              padLeft("→下轮ΔIn", 12)}
                          </text>
                          <scrollbox flexGrow={1} minHeight={0} height={18}>
                            <Show
                              when={data().turns.length > 0}
                              fallback={<text fg={muted()}>暂无已完成轮次。</text>}
                            >
                              <For each={[...data().turns].reverse()}>
                                {(t) => (
                                  <text fg={base()}>
                                    {padRight(`T${t.turnIndex}`, 8) +
                                      padRight(`#${t.stepStart}-#${t.stepEnd}(${t.stepCount})`, 12) +
                                      padLeft(`${t.toolCalls}t`, 7) +
                                      padLeft(`${fmtCompactTokens(t.startInputTokens)}→${fmtCompactTokens(t.peakInputTokens)}`, 17) +
                                      padLeft(`${fmtCompactTokens(t.outputTokens)}(${t.cacheHitRatePct}%)`, 16) +
                                      padLeft(fmtSignedCompactTokens(t.nextTurnDeltaIn), 12)}
                                  </text>
                                )}
                              </For>
                            </Show>
                          </scrollbox>
                        </box>
                      }
                    >
                      <box flexDirection="column" flexGrow={1} minHeight={0}>
                        <text fg={muted()} flexShrink={0}>
                          {padRight("Step", 7) +
                            padRight("Turn", 6) +
                            padLeft("Tools", 6) +
                            padLeft("本步ΔIn", 10) +
                            padLeft("本步Out(c%)", 14) +
                            padLeft("→下步ΔIn", 11) +
                            "  状态 / 工具"}
                        </text>
                        <scrollbox flexGrow={1} minHeight={0} height={18}>
                          <Show
                            when={data().steps.length > 0}
                            fallback={<text fg={muted()}>暂无已完成步骤，发送消息后自动刷新。</text>}
                          >
                            <For each={[...data().steps].reverse()}>
                              {(st) => {
                                const badge = st.guardLevel >= 2
                                  ? `⛔L2 ${st.guardPattern}`
                                  : st.guardLevel === 1
                                    ? `⚠L1 ${st.guardPattern}`
                                    : st.failedToolCount > 0
                                      ? `⚠${st.failedToolCount}fail`
                                      : st.batched
                                        ? "✓batch"
                                        : "";
                                const toolsBrief = (st.toolNames || []).slice(0, 4).join(",");
                                const tail = [badge, toolsBrief].filter(Boolean).join(" · ");
                                return (
                                  <text fg={stepRowColor(st)}>
                                    {padRight(`#${st.index}`, 7) +
                                      padRight(`T${st.turnIndex}`, 6) +
                                      padLeft(`${st.toolCount}t`, 6) +
                                      padLeft(fmtSignedCompactTokens(st.inputDeltaTokens ?? st.totalInputTokens), 10) +
                                      padLeft(`${fmtCompactTokens(st.outputTokens)}(${st.cacheHitRatePct}%)`, 14) +
                                      padLeft(fmtSignedCompactTokens(st.nextDeltaIn), 11) +
                                      (tail ? `  ${tail}` : "")}
                                  </text>
                                );
                              }}
                            </For>
                          </Show>
                        </scrollbox>
                      </box>
                    </Show>

                    <text fg={muted()} flexShrink={0}>
                      {"Tab 切换按步/按轮 · R 刷新 · Esc 关闭 · 完整图表执行 /ea-dashboard"}
                    </text>
                  </>
                )}
              </Show>
            </box>
          );
        },
        () => {
          setTraceOpenSid("");
        },
      );
      context.ui.dialog.set({ size: "xlarge", centered: true });
    };

    const unsubHud = ea.events.on("hud_updated", (event) => {
      if (event?.data) {
        rememberLocation(event.data.sessionID, event.location);
        for (const watcher of hudWatchers) watcher.pushed(event.data.sessionID, event.data.rev);
        upsertHud(event.data);
        if (traceOpenSid() && event.data.sessionID === traceOpenSid()) {
          void refreshTrace(traceOpenSid());
        }
      }
    });

    const unsubAlert = ea.events.on("guard_alert", (event) => {
      const alert = event?.data;
      if (!alert || !alert.message) return;
      rememberLocation(alert.sessionID, event.location);
      const currentSid = activeSessionID();
      if (currentSid && alert.sessionID && alert.sessionID !== currentSid) return;
      context.ui.toast.show({
        title: alert.title || "Effective Agents",
        message: alert.message,
        variant: alert.variant === "error" || alert.variant === "warning" || alert.variant === "success" ? alert.variant : "info",
        duration: Number(alert.duration) || 4000,
      });
    });

    context.keymap.layer(() => ({
      mode: "global",
      priority: 5,
      commands: [
        {
          id: "effective-agents.trace.open",
          title: "Open Effective Agents step/turn trace",
          group: "Effective Agents",
          bind: "ctrl+shift+e",
          palette: true,
          slash: { name: "ea-trace" },
          run: () => openTraceDialog(activeSessionID()),
        },
        {
          id: "effective-agents.hud.toggle",
          title: "Toggle Effective Agents status HUD",
          group: "Effective Agents",
          palette: true,
          run: async () => {
            const nextVisible = localHidden();
            setLocalHidden(!nextVisible);
            const sid = activeSessionID();
            if (sid) {
              try {
                await ea.setHudVisibility({ sessionID: sid, visible: nextVisible }, rpcOpts(sid));
              } catch {
                // Local toggle still takes effect immediately
              }
            }
            context.ui.toast.show({
              title: "Effective Agents",
              message: nextVisible ? "底部效能状态栏已显示" : "底部效能状态栏已隐藏",
              variant: "info",
              duration: 2000,
            });
          },
        },
      ],
    }));

    const disposeSlot = context.ui.slot({
      append: "prompt.footer.status",
      render: (slotProps) => {
        const sid = createMemo(() => {
          if (slotProps && typeof slotProps.sessionID === "string" && slotProps.sessionID) {
            return slotProps.sessionID;
          }
          return activeSessionID();
        });

        createEffect(() => {
          const id = sid();
          if (!id || localHidden()) return;
          const watcher = watchHud(id, () => ea.getSessionHud({ sessionID: id }, rpcOpts(id)), upsertHud);
          hudWatchers.add(watcher);
          onCleanup(() => {
            watcher.dispose();
            hudWatchers.delete(watcher);
          });
        });

        const formatted = createMemo(() => {
          if (localHidden()) return null;
          const id = sid();
          if (!id) return null;
          return formatHudLine(hudMap()[id]);
        });

        return (
          <Show when={formatted()}>
            {(hud) => (
              <box flexDirection="row" onMouseDown={() => openTraceDialog(sid())}>
                <text fg={context.theme?.text?.muted ?? undefined}>{" · "}</text>
                <Show when={hud().tag}>
                  <text fg={pickToneColor(context.theme, hud().tone)}>{hud().tag + " "}</text>
                </Show>
                <text fg={pickToneColor(context.theme, hud().tone)}>{hud().tools + " "}</text>
                <text fg={context.theme?.text?.muted ?? undefined}>{hud().queueText}</text>
                <Show when={hud().alert}>
                  <text fg={pickToneColor(context.theme, hud().tone)}>{" " + hud().alert}</text>
                </Show>
                <text fg={context.theme?.text?.muted ?? undefined}>{" · "}</text>
              </box>
            )}
          </Show>
        );
      },
    });

    const dispose = () => {
      for (const watcher of hudWatchers) watcher.dispose();
      hudWatchers.clear();
      unsubHud?.();
      unsubAlert?.();
      disposeSlot?.();
    };
    onCleanup(dispose);
    return dispose;
  },
});
