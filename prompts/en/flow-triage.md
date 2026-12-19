# Flow Phase 4/4: TRIAGE (Round {{round}})

Current workflow phase: **TRIAGE**{{goalSuffix}} (audit report: `{{auditReportPath}}`, counts: {{auditSummary}}).

1. **Root-Cause Classification (No Surface Patching)**: classify every P0 and P1 by layer (product/flow gap, domain model/contract flaw, doc ambiguity, or isolated implementation bug) and update `.ea/backlog.md` and `.ea/decisions.md`.
2. **Three-Way Convergence Rules**:
   - **If `P0 = 0` and `P1 = 0` → Then converge**: record P2 items in `.ea/backlog.md` and prompt `/effective-agents flow next` to enter `SHIP`.
   - **If P0/P1 > 0 and current paradigm holds → Then reloop**: present a concise Round {{round}} Root-Cause Plan and run `/effective-agents flow next` to start Round {{nextRound}} in `DESIGN`.
   - **If the same root cause recurs or the current paradigm caps quality → Then leap**: stop incremental tweaking and launch `/effective-agents flow spike <hypothesis> | <quantifiable win metric>` in a dedicated `git worktree`.
