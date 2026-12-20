# Flow Bypass: SPIKE Isolated Paradigm Experiment (s{{spikeId}} · Budget {{spikeBudgetSteps}} steps)

Current workflow phase: **SPIKE**{{goalSuffix}}:
- **Hypothesis**: {{spikeHypothesis}}
- **Win Metric**: {{spikeWinMetric}}
- **Report**: `{{spikeReportPath}}`

1. **Strict Isolation Rule**: **If writing spike code → Then run inside a dedicated `git worktree`; never pollute the main branch working tree.**
2. **Bold Exploration**: test a genuine architecture, UX, or stack paradigm shift — not minor tweaks — within **{{spikeBudgetSteps}} steps**.
3. Prepare fixtures and scripts together. Launch the trials as one batch and collect the results. **Evidence Verdict & Zero Leftovers**: compare new vs baseline on identical criteria and log the verdict in `{{spikeReportPath}}` and `{{artifactDir}}/decisions.md` — **If it wins → Then adopt cleanly and remove superseded code; If it loses → Then delete the worktree immediately and keep only the lesson.**
4. **Phase Transition (mode={{gateMode}})**: {{transitionInstruction}}
