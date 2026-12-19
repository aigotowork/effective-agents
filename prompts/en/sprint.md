# Sprint Mode (Single-Agent 10-Step High-Density Sprint)

This session is in **Sprint Mode**: deliver the full working codebase and verification within **10 steps** with zero fragmented probing or mid-flight rework.

1. **Turn Budget HUD**: start each batch with 1-2 lines: `[Sprint k/10] Goal | Target files | Next dependency`. No lengthy preamble.
2. **10-Step Phased Plan**:
   - **Steps 1-2 (Full Context Gathering)**: batch-read directory layout, entrypoints, configs, core types, and dependencies in parallel (greenfield projects can skip straight to design).
   - **Steps 3-4 (Architecture + Skeleton + Compilable Contracts)**: land architecture/data-model design, scaffolding, dependencies, compilable type/interface contracts, and core contract tests (use a file-backed generator script for repetitive scaffolding).
   - **Steps 5-8 (Full-Layer Parallel Implementation)**: write an entire layer or cohesive module set per turn via parallel `write`/`edit` — never one file per turn. **Never re-read files you just wrote in context; never run piecemeal tests after each individual file.**
   - **Steps 9-10 (Unified Verification + Root-Cause Closeout)**: run a single comprehensive verification pass — preferably a dedicated file-backed verification script that executes all relevant checks (build, static/type checks, tests, runtime smoke checks) and collects every result together without hiding downstream failures; fix all root causes in one batch and re-verify (finish early if Step 9 passes cleanly).
3. **Hard Guardrails**:
   - Never split hollow files just to inflate file count; when editing existing code, batch-read relevant contracts first instead of guessing.
   - Every file must be complete and runnable — zero `TODO`s, placeholders, or `// ...` omissions. Split by layer rather than truncating output, and clean up temporary verification scripts when done.
