# Flow Phase 2/4: BUILD (Round {{round}})

Current workflow phase: **BUILD**{{goalSuffix}}. Design boundaries are frozen from `DESIGN`; focus strictly on high-density implementation, integration, and unified verification.

1. **Bounded High-Density Build**: follow the disjoint module table in `{{artifactDir}}/spec.md` (concurrent `subagent` workers on disjoint scopes or parallel `write`/`edit`). Batch related code, caller, test and doc edits together. Do not silently mutate shared contracts; deliver complete, runnable code (zero `TODO`s, placeholders, or omissions).
2. **Unified Verification**: once wired, run one comprehensive verification pass suited to the project (collect all results, including failures, in one invocation), fix root causes in one batch, and remove temporary scripts when done.
3. **Phase Transition (mode={{gateMode}})**: Once verification passes and the entrypoint runs cleanly, {{transitionInstruction}}
