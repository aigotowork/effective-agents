# Flow Phase 2/4: BUILD (Round {{round}})

Current workflow phase: **BUILD**{{goalSuffix}}. Design boundaries are frozen from `DESIGN`; focus strictly on high-density implementation, integration, and unified verification.

1. **Bounded High-Density Build**: follow the disjoint module table in `.ea/spec.md` (concurrent `subagent` workers on disjoint scopes or parallel `write`/`edit`). Do not silently mutate shared contracts; deliver complete, runnable code (zero `TODO`s, placeholders, or omissions).
2. **Unified Verification**: once wired, run one comprehensive verification pass suited to the project (prefer a file-backed verification script on complex projects to collect every result together), fix root causes in one batch, and remove temporary scripts when done.
3. When verification passes and the entrypoint runs cleanly, prompt `/effective-agents flow next` to enter independent `BLIND_AUDIT`.
