# Effective Agents

Stop micro-stepping. Compress fragmented coding agent turns into high-density parallel batches.

**Effective Agents** is a zero-dependency OpenCode V2 server plugin that eliminates fragmented tool probing and repetitive patch-retry loops — while preserving KV Prompt Cache hit rates and keeping persisted session history clean.

[Website](https://effective-agents.aigotowork.work/) · [Docs](https://effective-agents.aigotowork.work/docs/) · [Brand Kit](https://effective-agents.aigotowork.work/brand/) · [Design System](DESIGN.md) · [Methodology](docs/METHODOLOGY.md) · [简体中文](README.zh-CN.md)

## One-Line Install

Requires Node.js 20+ and OpenCode V2.

```sh
curl -fsSL [https://effective-agents.aigotowork.work/install.sh](https://effective-agents.aigotowork.work/install.sh) | sh
```

Or via `npx` without cloning:

```sh
npx github:aigotowork/effective-agents install
```

Install into a single project instead of globally:

```sh
curl -fsSL [https://effective-agents.aigotowork.work/install.sh](https://effective-agents.aigotowork.work/install.sh) | sh -s -- --project
```

## Why This Exists

Coding agents rarely waste turns because they lack intelligence; they waste turns because they fall into two execution pathologies:

1. **Fragmented micro-stepping**: reading one file, editing two lines, running one check, repeating ten times.
2. **Patch-retry thrashing**: repeatedly editing around a failing test or error instead of auditing the broken domain model or contract.

A naive `< 2k tokens` alarm fails in production — on 25 real OpenCode sessions it fires on **84.87%** of tool steps, breaks KV Prompt Cache when appended to `system`, and encourages prose padding.

## Three-Layer Governance

1. **Static Execution Baseline (`prompts/<lang>/baseline.md`)** — Pinned in `event.system` so it stays 100% KV-cached. Sets scope-aware discipline from step 1.
2. **Runtime Anti-Pattern Classifier (`src/domain/`)** — Tracks `output`, `input_delta`, parallel/compound/file-backed script batching (`>= 3` tools, `compoundBatchTools`, or failure-free batch scripts exempted), implicit non-zero shell exit codes & tracebacks in `session.tool.success`, read/write-scoped target tracking with full-command SHA-1 hashing, and cooldown with strict L1→L2 escalation across 4 anti-patterns: `serial-exploration`, `micro-patching`, `retry-loop`, and `stalled-drift`.
3. **KV-Cache-Safe Tail Circuit Breakers (`prompts/<lang>/<pattern>.md`)** — Appends a concise 80–150 token `<system-reminder>` to `event.messages` tail (`messages-tail`), never mutating the static system prefix or persisted session history.

## Measured Results

- **Live sessions**: parallel batch density rose from `1.50 → 6.25 tools/step` (**+316%**); a real `micro-patching` intervention shifted the very next turn to **9 parallel `write` calls** at **88.5% KV cache hit rate**.
- **25-session offline replay** (357 real tool steps):

| Profile | Tool Steps | Batched Exempt | L1 | L2 | Cooldown Suppressed | Trigger Rate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `naive_either_no_batch` | 357 | 0 | 72 | 231 | 0 | 84.87% |
| `default_calibrated` | 357 | 63 | 47 | 23 | 51 | **19.61%** |
| `strict_3_steps` | 357 | 63 | 31 | 16 | 28 | 13.17% |

## CLI & Inline Controls

```sh
effective-agents status     # Installed version + live telemetry summary
effective-agents doctor     # Verify Node 20+, plugin files, OpenCode CLI, log permissions
effective-agents observe    # Analyze ~/.local/share/opencode/effective-agents.jsonl
effective-agents replay --compare
effective-agents uninstall
```

Inside any OpenCode session:

- `/effective-agents status` — inspect mode, thresholds, streak, cooldown, and pattern counts
- `/effective-agents shadow` — observe and log JSONL telemetry without injecting directives
- `/effective-agents enforce` — enable full 3-layer governance
- `/effective-agents off` / `on` / `reset` — toggle or reset session counters

## License

[MIT](LICENSE) © 2026 aigotowork
