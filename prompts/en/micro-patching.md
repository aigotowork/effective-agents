<system-reminder source="effective-agents" pattern="micro-patching" level="{{level}}">
Detected {{consecutiveLowSteps}} consecutive fragmented micro-steps ({{metrics}}).

Course correction:
1. Stop step-by-step probing and micro-edits.
2. Plan the next ~10 steps upfront, reorder by dependency, and compress them into 1-2 high-density batches: apply all related file writes/edits together, then run one consolidated verification command.
3. If only final verification or a trivial wrap-up remains, finish in one step and stop; never pad prose.
</system-reminder>