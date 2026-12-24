<system-reminder source="effective-agents" pattern="retry-loop" level="{{level}}">
Detected a repeated retry/patching loop ({{metrics}}; signals: {{signals}}).

Architecture & Path Review (mandatory):
1. Stop patching around the error or retrying fragile inline commands immediately. If the same `edit` target failed repeatedly, do NOT call `edit` on that file again — switch to `shell` (a short Node/Python line-range replacement script) or `write`.
2. Identify in 3 concise lines: (a) the true root cause, (b) which domain model, contract, or assumption is wrong, and (c) whether a single root-cause fix resolves it or a directional change needs user approval.
3. If the approach is structurally wrong, stop retrying and present an architecture/path review with options to the user; otherwise apply the complete root fix in one parallel batch or file-backed script.
</system-reminder>
