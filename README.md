# Effective Agents

Stop micro-stepping. Compress fragmented coding agent turns into high-density parallel batches, epoch-safe lossless pruning, and real-time telemetry observability.

**Effective Agents (v1.6.0)** is a zero-dependency OpenCode V2 server plugin that keeps coding agents fast, focused, and KV-cache friendly across long sessions—without mutating the static system prefix or persisted database history.

[Website (EN)](https://effective-agents.aigotowork.work/) · [中文官网](https://effective-agents.aigotowork.work/zh/) · [Docs](https://effective-agents.aigotowork.work/docs/) · [Usage Guide (中文)](docs/USAGE.md) · [Methodology](docs/METHODOLOGY.md) · [Brand Kit](https://effective-agents.aigotowork.work/brand/) · [简体中文](README.zh-CN.md)

## One-Line Install

Requires Node.js 20+ and OpenCode V2.

```sh
curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh
```

Or via `npx` without cloning:

```sh
npx github:aigotowork/effective-agents install
```

Install into a single project instead of globally:

```sh
curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh -s -- --project
```

## Why This Exists

Coding agents rarely waste turns because they lack intelligence; they waste turns because they fall into three execution pathologies:

1. **Fragmented micro-stepping**: reading one file, editing two lines, running one check, repeating ten times.
2. **Patch-retry thrashing**: repeatedly editing around a failing test or error instead of auditing the broken domain model or contract.
3. **Unbounded long-session bloat**: replaying hundreds of stale tool outputs until lossy auto-compaction wipes out critical details.

A naive `< 2k tokens` alarm fails in production — on 25 real OpenCode sessions it fires on **84.87%** of tool steps, breaks prefix reuse when appended to `system`, and encourages prose padding.

## Four Orthogonal Planes

1. **Execution Profiles (`standard` / `sprint` / `sprint-team`)** — Keep the static baseline in `event.system`. Session-scoped profiles inject into the outgoing message tail without polluting system prefixes. Coordinate concurrent workers with `/ea-agents` and `/ea-send`.
2. **Soft Delivery Flow (`Flow + SPIKE`)** — `DESIGN → BUILD → BLIND_AUDIT → TRIAGE → SHIP` with optional isolated `SPIKE` worktrees. The agent advances autonomously via `ea_flow_advance` with automatic cross-phase pruning; use `--gates` or `--manual` for explicit checkpoints.
3. **Runtime Guards & Epoch-Safe Lossless Pruning (`Guard + Prune`)** — Tracks 5 anti-patterns (`serial-exploration`, `micro-patching`, `retry-loop`, `stalled-drift`, `sprint-pacing`) plus the `flat-input` context-integrity sentinel via `messages-tail` reminders. `/ea-prune` performs deterministic view-level pruning bound to `EpochAnchor` with `verifyPruneInvariants` fail-open protection and zero DB mutation.
4. **Telemetry Observatory & TUI HUD (`Observatory + HUD`)** — Live terminal footer synced via monotonic `rev` reconciliation. `/ea-dashboard` launches a zero-dependency web observatory with North Star KPIs (`Steps/Turn`, `Tools/Step`, 1-Tool Micro-Step %, Write-Step Avg/P90, `RawIn/1kOut`, Cache %), 5-archetype step morphology, daily/6h dual-granularity trends, live session radar strips, and single-file HTML report export.

## Measured Results

- **Historical sessions**: parallel batch density rose from `1.50 → 6.25 tools/step` (**+316.7%**); the turn following one `micro-patching` reminder used **9 parallel `write` calls** at **88.5% KV cache hit rate**.
- **25-session offline replay** (357 real tool steps):

| Profile | Tool Steps | Batched Exempt | L1 | L2 | Cooldown Suppressed | Trigger Rate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `naive_either_no_batch` | 357 | 0 | 72 | 231 | 0 | 84.87% |
| `default_calibrated` | 357 | 63 | 47 | 23 | 51 | **19.61%** |
| `strict_3_steps` | 357 | 63 | 31 | 16 | 28 | 13.17% |

## CLI & Inline Controls

The installer copies the plugin only. If the CLI is not on your PATH, replace `effective-agents` below with `npx github:aigotowork/effective-agents` or run `node bin/effective-agents.mjs` from the repository root.

```sh
effective-agents status     # Installed version + live telemetry summary
effective-agents doctor     # Verify Node 20+, plugin files, OpenCode CLI, log permissions
effective-agents observe    # Analyze ~/.local/share/opencode/effective-agents.jsonl
effective-agents replay --compare
effective-agents dashboard  # Launch the local Telemetry Observatory (default :4174)
effective-agents uninstall
```

Inside any OpenCode session:

- `/ea [#target ...]` — inspect current or targeted subagent mode, profile, counters, and active flow
- `/ea-agents` — list direct child subagents with stable `#index` and `#alias`
- `/ea-send #1 [#2|#all|#running] <guidance>` — steer running or idle subagents directly (zero lead-model turn)
- `/ea-prune [all | N | off]` — epoch-safe lossless pruning of historical tool outputs (default keeps latest 1 turn; `off` restores full view)
- `/ea-sprint [#target] [task]` — 10-step single-agent high-density sprint
- `/ea-team` — 8-turn concurrent sprint (lead-owned contracts + scoped `sprint` workers)
- `/ea-standard [#target]` — switch back to the default balanced profile
- `/ea-flow <goal>` — autonomous delivery flow in this session (`--gates` or `--manual` for explicit checkpoints; see [methodology](docs/METHODOLOGY.md))
- `/ea-hud [on|off|status]` — live tool/token stats in the terminal footer with monotonic `rev` reconciliation; click or run `/ea-trace` (`Ctrl+Shift+E`) for step/turn details
- `/ea-dashboard [status|stop|--port 4174]` — launch the Telemetry Observatory web panel and export offline HTML reports
- `/ea-next [note]` / `/ea-flow mode <gates|auto|manual>` / `/ea-audit <p0> <p1>` / `/ea-spike <hypothesis> | <winMetric>` / `/ea-flow stop`
- `/ea-mode [#target] shadow` / `enforce` / `off` / `on` / `reset` — session- or subagent-scoped controls

## License

[MIT](LICENSE) © 2026 aigotowork
