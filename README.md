# Effective Agents

Stop micro-stepping. Compress fragmented coding agent turns into high-density parallel batches.

**Effective Agents** is a zero-dependency OpenCode V2 server plugin that helps reduce fragmented tool probing and patch-retry loops. It keeps runtime reminders out of the static system prefix and persisted history.

[Website](https://effective-agents.aigotowork.work/) · [Usage Guide (中文)](docs/USAGE.md) · [Methodology](docs/METHODOLOGY.md) · [Brand Kit](https://effective-agents.aigotowork.work/brand/) · [Design System](DESIGN.md) · [简体中文](README.zh-CN.md)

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

Coding agents rarely waste turns because they lack intelligence; they waste turns because they fall into two execution pathologies:

1. **Fragmented micro-stepping**: reading one file, editing two lines, running one check, repeating ten times.
2. **Patch-retry thrashing**: repeatedly editing around a failing test or error instead of auditing the broken domain model or contract.

A naive `< 2k tokens` alarm fails in production — on 25 real OpenCode sessions it fires on **84.87%** of tool steps, can reduce prefix reuse when appended to `system`, and encourages prose padding.

## Execution profiles, delivery flow and runtime guards

The plugin implements these controls through three steps:

1. **Static Execution Baseline & Orthogonal Profiles (`prompts/<lang>/`)** — Only the baseline is pinned in `event.system`. The outgoing message tail carries mutually exclusive execution profiles (`standard` / `sprint` / `sprint-team`) and an optional project-persistent delivery flow (`DESIGN → BUILD → BLIND_AUDIT → TRIAGE → SHIP`).
2. **Runtime Anti-Pattern Classifier (`src/domain/`)** — Tracks `output`, `input_delta`, parallel/compound/file-backed script batching (`>= 3` tools, `compoundBatchTools`, or failure-free batch scripts exempted), implicit non-zero shell exit codes & tracebacks in `session.tool.success`, read/write-scoped target tracking with full-command SHA-1 hashing, and cooldown with strict L1→L2 escalation across five patterns: `serial-exploration`, `micro-patching`, `retry-loop`, `stalled-drift`, and `sprint-pacing`.
3. **KV-Cache-Friendly Tail Circuit Breakers (`prompts/<lang>/<pattern>.md`)** — Appends a concise 80–150 token `<system-reminder>` to `event.messages` tail (`messages-tail`), never mutating the static system prefix or persisted session history.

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
effective-agents uninstall
```

Inside any OpenCode session:

- `/ea [#target ...]` — inspect current or targeted subagent mode, profile, counters, and active flow
- `/ea-agents` — list direct child subagents with stable `#index` and `#alias`
- `/ea-send #1 [#2|#all|#running] <guidance>` — steer running or idle subagents directly (zero lead-model turn)
- `/ea-sprint [#target] [task]` — 10-step single-agent high-density sprint
- `/ea-team` — 8-turn concurrent sprint (contracts + disjoint `subagent` fan-out)
- `/ea-standard [#target]` — switch back to the default balanced profile
- `/ea-flow [--auto|--manual] <goal>` — start delivery workflow and run `DESIGN` immediately (`gates` default: human gates at `DESIGN`/`TRIAGE`, auto-advances `BUILD → BLIND_AUDIT → TRIAGE` via `ea_flow_advance`)
- `/ea-flow attach` — transfer the active workflow to this session without advancing. Only its owner receives phase prompts. `/ea-next` also takes ownership.
- `/ea-dashboard [status|stop|--port 4174]` — start the LAN dashboard, inspect token output and input changes by step or turn and export HTML reports.
- `/ea-next [note]` / `/ea-flow mode <gates|auto|manual>` / `/ea-audit <p0> <p1>` / `/ea-spike <hypothesis> | <winMetric>` / `/ea-flow stop`
- `/ea-mode [#target] shadow` / `enforce` / `off` / `on` / `reset` — session- or subagent-scoped controls

SPIKE is optional. The agent sets up the worktree; `flow next` after SPIKE returns to DESIGN in the next round.

## License

[MIT](LICENSE) © 2026 aigotowork
