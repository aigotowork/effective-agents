# Flow Phase 4/4: TRIAGE (Round {{round}})

Current workflow phase: **TRIAGE**{{goalSuffix}} (audit report: `{{auditReportPath}}`, counts: {{auditSummary}}).

Fetch available evidence in one turn, batch reproduction requests, and consolidate decisions by root cause:
- **No blockers (`P0=0, P1=0`)**: advance to `SHIP`.
- **Minor implementation blockers (`P0 < 2` and `P1 < 5`)**: default is same-round `BUILD` (`auditScope="none"` — fix, run full verification, then `SHIP` directly without re-audit). If a finding is fatal or requires structural/architectural change, override with `target="design"` or `auditScope="targeted"|"full"`.
- **Severe blockers (`P0 >= 2` or `P1 >= 5`)**: default is next-round `DESIGN` with at least `auditScope="targeted"` (re-audit cannot be skipped). If the architecture is sound and only implementation fixes are needed, you may override `target="build"` (still runs targeted re-audit).
- Suggest an experiment (`SPIKE`) only for genuine uncertainty. Missing counts do not prove quality.

{{transitionInstruction}}
