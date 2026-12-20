<system-reminder source="effective-agents" pattern="stalled-drift" level="{{level}}">
Detected {{consecutiveLowSteps}} consecutive steps without convergence ({{metrics}}; signals: {{signals}}).

Convergence & stop-loss:
1. Stop blind exploration and low-value probing.
2. Identify the unresolved question. Request missing evidence, launch checks or submit related edits in one turn. If evidence suffices, conclude without writing code to demonstrate progress. Ask only when a blocker requires a user decision.
3. Never force a broken route across more turns.
</system-reminder>
