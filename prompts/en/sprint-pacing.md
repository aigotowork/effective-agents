<system-reminder source="effective-agents" pattern="sprint-pacing" level="{{level}}">
Sprint pacing alert: now at step {{turnStep}}/{{budgetSteps}} (remaining budget: {{remainingSteps}}; {{metrics}}; signals: {{signals}}).

Immediate course correction:
1. Stop piecemeal reads, re-reading freshly written files, and mid-sprint micro-checks.
2. Execute one high-density delivery batch on the next turn: write all remaining cohesive files in parallel (or dispatch disjoint `subagent` workers in `sprint-team` mode), then run a unified verification script or single full verification pass to collect all results and close out.
3. Never leave `TODO`s, placeholders, or omitted code to hit the budget.
</system-reminder>
