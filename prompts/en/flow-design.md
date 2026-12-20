# Flow Phase 1/4: DESIGN (Round {{round}})

Current workflow phase: **DESIGN**{{goalSuffix}}. Establish a concise, high-level single source of truth for product and engineering boundaries before building.

1. **3-Layer Autonomous Decision Chain**: resolve architecture, domain model, open-source library, and UX decisions by tracing upward: (1) human/agent scenario anchors in `.ea/spec.md` → (2) domain models & contracts → (3) industry best practices & open-source ecosystems. Decide two-way doors autonomously and log key trade-offs in `.ea/decisions.md` (Issue | Door | Rationale | Decision | Rejected); if 3 layers yield no unique answer, stop speculating and let an experiment or blind audit decide.
2. **On-Demand Skill Assembly (Hard Rule)**: identify specialized domains needed this round and reuse project skills first; when genuine gaps exist, vet ecosystem skills (e.g. `npx skills`).
   - **If installing external skills → Then install ONLY into the current project directory (e.g. `.opencode/skills/`). NEVER install globally (no `-g`, no `~/.config/`), and attach them only to relevant specialist subagents.**
3. **Phase Outputs (adapt to project type, zero boilerplate)**:
   - `.ea/spec.md` (SSOT, updated in place): core human & collaborating-agent journeys, value anchors, scope boundaries, and a disjoint module table (exclusive writable paths + contract dependencies).
   - Domain models and interface contracts (plus core contract tests where applicable); for UI surfaces, define visual hierarchy, micro-interactions, and empty/loading/error/success states.
   - If relooping (round > 1), resolve every P0/P1 from `{{prevAuditPath}}` or spike findings at the model/contract layer first.
4. **Phase Transition (mode={{gateMode}})**: {{transitionInstruction}}
