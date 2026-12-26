# Flow Phase 2/4: BUILD (Round {{round}})

Current workflow phase: **BUILD**{{goalSuffix}}. {{buildModeNote}}

1. **Domain-Autonomous High-Density Build**: execute against the domain responsibilities in `{{artifactDir}}/spec.md` (concurrent `subagent` workers by domain or parallel `write`/`edit`), preferring mature open-source libraries and existing abstractions rather than hand-rolling brittle wheels. Empower subagents to proactively improve design, clean up legacy code and deprecated shims within scope, and complete systematic code, caller, test, and doc updates in one batch once they inspect the real context, while recording and reporting out-of-scope structural or efficiency issues for continuous improvement; deliver complete, runnable code (zero `TODO`s, placeholders, or omissions).
2. **Unified Verification**: once wired, run one comprehensive verification pass suited to the project (collect all results, including failures, in one invocation), fix root causes in one batch, and remove temporary scripts when done.
3. **Phase Transition (mode={{gateMode}})**: Once verification passes and the entrypoint runs cleanly, {{transitionInstruction}}
