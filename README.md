# Effective Agents

Stop micro-stepping. Make coding agents ship in high-density batches.

**Effective Agents** is a zero-dependency OpenCode V2 server plugin that prevents fragmented tool probing, unbounded low-value exploration, and repetitive patch-retry loops — while preserving KV prompt cache hit rates and keeping persisted session history clean.

[Website](https://effective-agents.aigotowork.work/) · [Docs](https://effective-agents.aigotowork.work/docs/) · [Brand Kit](https://effective-agents.aigotowork.work/brand/) · [Methodology](docs/METHODOLOGY.md) · [简体中文](README.zh-CN.md)

## Why this exists

Coding agents rarely waste turns because they lack intelligence; they waste turns because they fall into two execution pathologies:

1. **Fragmented micro-stepping**: reading one file, editing two lines, running one check, repeating ten times.
2. **Patch-retry thrashing**: repeatedly editing around a failing test or error instead of auditing the broken domain model or contract.

A naive `< 2k tokens` alarm fails in production — on 25 real OpenCode sessions it fires on **84.87%–92.86%** of tool steps, breaks KV prompt cache when appended to `system`, and encourages prose padding.

## Three-Layer Governance

1. **Static Execution Baseline (`prompts/<lang>/baseline.md`)** — Pinned in `event.system` so it stays 100% KV-cached. Sets scope-aware discipline from step 1: 1–2 steps for tiny fixes; 3-phase batching for complex work (parallel reads → 10-step lookahead compressed into 1–2 write batches → single verification script).
2. **Runtime Anti-Pattern Classifier (`src/domain/`)** — Tracks `output`, `input_delta`, parallel tool batching (`>= 3` tools exempted), implicit non-zero shell exit codes in `session.tool.success`, full-command SHA-1 hashing, and cooldown with strict L1→L2 escalation. Classifies 4 anti-patterns:
   - `serial-exploration` (L1): consecutive read-only low-throughput probing
   - `micro-patching` (L1): fragmented read/edit micro-steps
   - `retry-loop` (L2): repeated failures or same-target thrashing (even at >2k tokens)
   - `stalled-drift` (L2): 4+ steps without convergence
3. **KV-Cache-Safe Tail Circuit Breakers (`prompts/<lang>/<pattern>.md`)** — Appends a concise 80–150 token `<system-reminder>` to `event.messages` tail (`messages-tail`), never mutating the static system prefix or persisted session history. Includes anti-padding, anti-over-engineering, and stop-loss guardrails.

## Measured Results

### Live Daily Sessions (Before vs After)

- **Pre-plugin baseline** (137 real tool steps): **1.50 tools/step**, **10.2%** batched steps (`>= 3` tools/step).
- **With Effective Agents**:
  - Architecture refactor session (8 steps, 0 interventions): baseline drove `7 reads → 7 reads → 13 writes/edits → 17 writes/edits → 4 writes/edits → 1 verify` (**6.25 tools/step**, **+316%**).
  - Platform refactor session (10 steps, 1 `micro-patching` intervention): after 2 consecutive single-shell micro-steps, tail intervention shifted the very next turn to **9 parallel `write` calls** (23,586 output tokens, **88.5% KV cache hit rate**).

### 25-Session Offline Replay (`npm run eval:compare`)

| Profile | Tool Steps | Batched Exempt | L1 | L2 | Cooldown Suppressed | Trigger Rate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `naive_either_no_batch` | 357 | 0 | 72 | 231 | 0 | 84.87% |
| `default_calibrated` | 357 | 63 | 47 | 23 | 51 | **19.61%** |
| `strict_3_steps` | 357 | 63 | 31 | 16 | 28 | 13.17% |

### 4-Arm Real LLM Benchmark (`npm run eval:ab`)

On `T1:multi-file-refactor`, `full` reduced steps by **25%** (8 → 6), raised batch density by **77%** (1.13 → 2.00 tools/step), and achieved **86.8%** KV cache hit rate (vs 77.1% control).

## Quick Start

Requires Node.js 20+ and OpenCode V2.

```bash
git clone [https://github.com/aigotowork/effective-agents.git](https://github.com/aigotowork/effective-agents.git)
cd effective-agents
npm run install:opencode
```

This installs into `~/.config/opencode/plugins/effective-agents/` and hot-reloads automatically.

### Inline Slash Commands

- `/effective-agents status` — inspect mode, thresholds, streak, cooldown, and pattern counts
- `/effective-agents shadow` — observe and log JSONL telemetry without injecting directives
- `/effective-agents enforce` — enable full 3-layer governance
- `/effective-agents off` / `on` / `reset` — toggle or reset session counters

### Telemetry & Evaluation

```bash
npm test                # 10 unit & OpenCode V2 integration tests
npm run eval:observe    # Analyze ~/.local/share/opencode/effective-agents.jsonl
npm run eval:compare    # Replay 25 local sessions across 4 policy profiles
npm run eval:ab         # Run T1-T4 4-arm isolated LLM benchmarks
```

## License

[MIT](LICENSE) © 2026 aigotowork
