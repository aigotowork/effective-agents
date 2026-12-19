# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary users**: Software engineers and technical founders running OpenCode V2 for multi-file refactors, 0-to-1 prototypes, and iterative product delivery.
- **Situation**: Their coding agent burns turns and latency on serial single-file reads, tiny edits followed by immediate test runs, and repetitive patch-retry loops when an underlying contract or model is wrong.
- **Job**: Install a zero-dependency OpenCode V2 plugin in one command, understand how its three orthogonal layers work (`Profiles` × `Flow` × `Runtime Guard`), pick the right command for their task scale, and inspect real benchmark & telemetry evidence.

## Product Purpose

Effective Agents is a zero-dependency OpenCode V2 server plugin (`v1.0.0`, MIT) that replaces fragmented micro-stepping and patch-retry thrashing with high-density parallel batches, disciplined delivery flows, and KV-cache-friendly runtime circuit breakers—without polluting persisted session history or imposing hardcoded project toolchains.

Success on the website means a developer immediately grasps the three-layer orthogonal model, tests the interactive execution mechanics, copies the one-line install command, and knows which slash command (`/effective-agents sprint`, `team`, `flow <goal>`) fits their task.

## Positioning

- **Three strictly orthogonal layers with zero overlap**:
  1. **Execution Profiles** (`standard` / `sprint` 10-step / `sprint-team` 8-turn concurrent with automatic subagent downgrade to `standard`).
  2. **Soft Delivery Flow** (`DESIGN → BUILD → BLIND_AUDIT → TRIAGE → SHIP`) persisted in `.ea/flow.json`, user-advanced via `/effective-agents flow next`, with prompt-level subagent isolation for blind audits and isolated `git worktree` paradigm spikes (6-step budget).
  3. **Runtime Anti-Pattern Guard** classifying `serial-exploration`, `micro-patching`, `retry-loop`, `stalled-drift`, and `sprint-pacing`, appending concise 80–150 token `<system-reminder>` directives to `event.messages` tail only.
- **KV-Cache-friendly & history-clean**: Static baseline, active profile, and active Flow phase stay pinned in `event.system`; dynamic tail reminders never mutate `event.system` or persisted chat history.
- **Project-local discipline**: Never enforces project-specific build/test commands; external skills discovered in `DESIGN` are restricted to project-local installation (e.g. `.opencode/skills/`), never global.

## Operating Context

- Runtime: Node.js 20+, OpenCode V2 plugin directory (`~/.config/opencode/plugins/effective-agents` or `./.opencode/plugins/effective-agents`).
- Surfaces: Static marketing landing page (`site/index.html`), documentation & reference (`site/docs/index.html`), brand kit (`site/brand/index.html`), and shell installer (`site/install.sh`).
- Primary language: Simplified Chinese (`zh-CN`) with exact English technical terms, commands, and identifiers preserved verbatim.

## Capabilities and Constraints

- Pure static HTML, CSS, and vanilla JS in `site/` (no build step, self-hosted fonts in `site/fonts/`, deployable directly to static hosting).
- Must preserve existing install URLs (`https://effective-agents.aigotowork.work/install.sh`, `npx github:aigotowork/effective-agents install`), GitHub repo link (`https://github.com/aigotowork/effective-agents`), and routes (`site/index.html`, `site/docs/index.html`, `site/brand/index.html`).
- Honest technical boundaries: static system prefix is KV-cache-friendly (never claim guaranteed 100% cache hit); `BLIND_AUDIT` uses prompt & context-injection isolation (not an OS/filesystem sandbox); Flow transitions are user-triggered via slash commands (not autonomous background orchestration).

## Brand Commitments

- Product name: **Effective Agents** (`v1.0.0`, MIT License, `aigotowork/effective-agents`).
- Loom × Trace Monograph: a woven E, linen editorial panels, indigo consoles, and parallel thread rules. Session traces illustrate the workflow; they are not a telemetry feed.

## Evidence on Hand

- **25-session offline replay** (357 real tool steps): default calibrated policy cuts trigger rate from `84.87%` (naive) to `19.61%` (63 batched steps exempted, 51 cooldown-suppressed); strict 3-step mode reaches `13.17%`.
- **Historical session observations**: parallel batch density rose from `1.50` to `6.25 tools/step` (`+316.7%`); a real `micro-patching` tail intervention shifted the next turn to `9` parallel `write` calls at `88.5%` KV cache hit rate.
- **Isolated A/B benchmark (`evals/ab-bench.mjs`)**: `T1:multi-file-refactor` + `T4:tiny-control` across `control` / `baseline-only` / `full` — all `2/2` pass, no guard interventions in any arm; `full` vs `control` cut total steps `18 → 9`, duration `107.5s → 70.6s`, output tokens `1100 → 648` (single run; the separate T2/T3 runs timed out in every arm and provide no comparative evidence).
- **Test suite**: `npm test` covers plugin behavior, OpenCode V2 integration, public asset reachability and installer examples.

## Product Principles

1. **Batch over micro-step**: Plan in coherent batches, execute in parallel, verify holistically.
2. **Orthogonal layers, zero overlap**: Execution pace, delivery lifecycle, and runtime safety stay strictly separated.
3. **Evidence over dogma**: Calibrate every threshold against real session replays and honest A/B runs; never overclaim.
4. **Zero-dependency portability**: Pure Node.js standard library and static web assets—instant install, instant uninstall.
