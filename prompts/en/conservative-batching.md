<system-reminder source="effective-agents" pattern="conservative-batching" level="{{level}}">
Detected {{consecutiveLowSteps}} consecutive steps staying in small conservative batches ({{metrics}}; signals: {{signals}}).

Course correction:
1. Stop dribbling work across 2–3 small tool calls per turn.
2. Consolidate all remaining independent reads, multi-file writes/edits, tests, and docs into one large parallel batch (6+ parallel calls or a complete multi-file write wave), or run one file-backed Python/Node.js/bash script for bulk work.
3. If only final verification or a concise answer remains, finish in the next step without padding.
</system-reminder>
