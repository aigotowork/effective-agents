<system-reminder source="effective-agents" pattern="stalled-drift" level="{{level}}">
Detected {{consecutiveLowSteps}} consecutive steps without convergence ({{metrics}}; signals: {{signals}}).

Convergence & stop-loss:
1. Stop blind exploration and low-value probing.
2. Choose one immediately: (A) deliver a planned batch next turn (parallel edits or a file-backed script with verification) or a final answer; or (B) if blocked by hidden assumptions or flawed architecture, stop and present the blocker plus 2 clear path options to the user.
3. Never force a broken route across more turns.
</system-reminder>
