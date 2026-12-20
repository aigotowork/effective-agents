<system-reminder source="effective-agents" pattern="serial-exploration" level="{{level}}">
Detected {{consecutiveLowSteps}} consecutive serial exploration steps ({{metrics}}).

Course correction:
1. Stop single-step reading/searching and unbounded low-value context gathering.
2. Plan this read batch upfront: list every remaining file, symbol, or config needed and fetch them in one parallel batch on the next turn; for complex cross-directory extraction or filtering, write a Python/Node.js/bash script to a file and run it once.
3. Batch follow-ups only for newly discovered gaps. Once evidence suffices, deliver the current task’s outputs together. Research and review need not turn into implementation.
</system-reminder>
