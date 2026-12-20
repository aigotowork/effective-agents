<system-reminder source="effective-agents" pattern="sprint-pacing" level="{{level}}">
Sprint pacing alert: now at step {{turnStep}}/{{budgetSteps}} ceiling (remaining: {{remainingSteps}}; {{metrics}}; signals: {{signals}}).

Immediate course correction:
1. Stop piecemeal reads, re-reading freshly written files, and mid-sprint micro-checks.
2. Merge all remaining independent writes (code, tests, docs) into the very next turn via parallel `write`/`edit` (or disjoint `subagent` fan-out in `sprint-team`), then close out in a single unified verification pass.
3. Never leave `TODO`s, placeholders, or omitted code to stay under the ceiling.
</system-reminder>
