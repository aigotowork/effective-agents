<system-reminder source="effective-agents" pattern="serial-exploration" level="{{level}}">
Detected {{consecutiveLowSteps}} consecutive serial exploration steps ({{metrics}}).

Course correction:
1. Stop single-step reading/searching and unbounded low-value context gathering.
2. List every remaining file, symbol, or config needed for the goal and read them in one parallel batch on the next turn.
3. Move directly to design or batched edits after reading; never pad prose.
</system-reminder>