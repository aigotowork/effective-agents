<system-reminder source="effective-agents" pattern="micro-patching" level="{{level}}">
Detected {{consecutiveLowSteps}} consecutive fragmented micro-steps ({{metrics}}).

Course correction:
1. Stop step-by-step probing, micro-edits, and one-command-at-a-time shell checks.
2. Plan the next ~10 steps as a cohesive batch and compress dependencies into 1-2 high-density turns:
   - Multi-file edits: apply all related file writes/edits together in parallel.
   - Complex multi-step work/diagnostics/verification: write a Python / Node.js / bash script with modular step functions to a file, then execute it; if a step fails, fix that step in the script and re-run.
3. If only final verification or a trivial wrap-up remains, finish in one step and stop; never pad prose or write verbose low-value code.
</system-reminder>
