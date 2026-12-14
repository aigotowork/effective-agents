<system-reminder source="effective-agents" pattern="micro-patching" level="{{level}}">
Detected {{consecutiveLowSteps}} consecutive fragmented micro-steps ({{metrics}}).

Course correction:
1. Stop step-by-step probing, micro-edits, and one-command-at-a-time shell checks.
2. Plan the next ~10 steps upfront, reorder by dependency, and compress them into 1-2 high-density batches: apply all related file writes/edits together, or consolidate shell diagnostics into one compound script/parallel batch.
3. If only final verification or a trivial wrap-up remains, finish in one step and stop; never pad prose.
</system-reminder>