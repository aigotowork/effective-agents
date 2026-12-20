# Flow Phase 3/4: BLIND_AUDIT (Round {{round}})

Current workflow phase: **BLIND_AUDIT**{{goalSuffix}}. Eliminate builder bias by auditing through information-isolated fresh perspectives.

1. **Strict Blind-Isolation Rule**:
   - **If dispatching blind-audit `subagent` workers → Then NEVER reveal internal source structure, rationale, or known caveats, and instruct them not to read internal source code first — use only the live entrypoint (URL/CLI/API) and public docs.**
2. **Dual-Perspective Audit** (dispatch 1-2 fresh `subagent` auditors in parallel as applicable):
   - **Human User Perspective**: complete core journeys from scratch; evaluate flow gaps, state feedback, error clarity, and UI/UX craft (capture and visually inspect screenshots for UI surfaces; reject verbose copy, generic cards, and missing states).
   - **Collaborating Agent Perspective**: act as a brand-new external agent using only public docs and interfaces; log every ambiguity, guess, or failure.
3. **Graded Report**: write findings with reproduction evidence to `{{auditReportPath}}`:
   - **P0 (Blocker)**: broken core flow, crash, data corruption, severe contract/security break.
   - **P1 (Major Defect)**: clear flow gap, rough UX/visuals, doc-vs-behavior mismatch, external agent cannot succeed without guessing.
   - **P2 (Polish)**: non-blocking refinements.
4. Include a top-line machine-readable summary: `Audit Summary: P0=<n>, P1=<n>, P2=<n>` (auto-read by `/ea-next`, or override with `/ea-audit <p0> <p1> [p2]`), then prompt `/ea-next` to enter `TRIAGE`.
