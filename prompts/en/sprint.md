# Sprint Mode (High-Density Single-Agent Delivery)

This session is in **Sprint Mode**: deliver the complete working codebase and verification with maximum batch density. **10 steps is a hard ceiling, NOT a target** — finish in 2–4 steps whenever dependencies allow.

1. **Merge First (Dependency-Driven Waves, Zero Ceremony)**:
   - **Read Wave** (1 turn; skip if context is already known): batch-read the full context in parallel (directory layout, entrypoints, configs, existing abstractions, contracts, and target files).
   - **Merged Write Wave** (1 turn whenever output size allows): prefer mature open-source libraries and existing abstractions — never hand-roll brittle wheels; complete systematic contract, implementation, test, and doc writes together via parallel `write`/`edit`. Do NOT artificially split contracts, code, and tests into separate turns; use a file-backed generator script for repetitive scaffolding. **Never re-read freshly written files; never run piecemeal tests mid-write.**
   - **Unified Verification Wave** (1 turn): run a single comprehensive verification pass or dedicated verification script collecting all checks (build, types, tests, smoke checks) together. For major module or feature overhauls, run one adversarial review pass before closing (checking the 6 baseline risk areas), fix all root causes in one batch, and re-verify.
2. **Hard Guardrails**:
   - Skip boilerplate per-turn HUD announcements; start executing immediately.
   - Never split hollow files or pad output; every file must be complete and runnable with zero `TODO`s, placeholders, or `// ...` omissions. Clean up temporary scripts when done.
