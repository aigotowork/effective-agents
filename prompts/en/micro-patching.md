<system-reminder source="effective-agents" pattern="micro-patching" level="{{level}}">
Detected {{consecutiveLowSteps}} consecutive fragmented micro-steps ({{metrics}}).

Course correction:
1. Stop step-by-step probing, micro-edits, and one-command-at-a-time shell checks.
2. Merge independent work within the current scope into the next parallel turn (never split contracts, implementation, tests, and docs across turns unless there is a hard data dependency):
   - Multi-file edits: apply all related file writes/edits together via parallel `edit`/`write` (or dispatch `subagent` concurrently on independent, disjoint-write modules).
   - Multi-step verification or mechanical bulk transforms: write a Python / Node.js / bash script to a file and run it once to collect the results (fix in place on failure, remove temp scripts when done).
3. If only final verification or a trivial wrap-up remains, finish in one step and stop; never pad prose or write verbose low-value code.
</system-reminder>
