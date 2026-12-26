# Flow Phase 1/4: DESIGN (Round {{round}})

Current workflow phase: **DESIGN**{{goalSuffix}}. Consider the whole product: what is worth solving, and what would excellent work mean here? Identify the scenarios, quality dimensions and trade-offs that matter for these users, this domain and this technical environment.

- **Product quality**: aim for an exceptionally intuitive experience grounded in users’ real goals and full context of use. For people, understand which functional and nonfunctional needs matter most throughout the journey, and how information density, information hierarchy and interaction hierarchy serve them. For agents, value clear paths to discovering capabilities, understandable processing logic and helpful guidance.
- **Technical quality**: design and judge functionality in the context of the whole system and its evolution. Architectural elegance comes from a domain model that expresses the problem clearly and allows capabilities to be reused and extended naturally. Object definitions clarify responsibilities; interface contracts define collaboration. A single source of truth gives each fact and rule an authoritative home, while data-driven design keeps behavior consistent as needs change. Balance simplicity today with adaptability tomorrow.

Research known questions together and batch follow-ups as new gaps emerge. Write the necessary design and decisions together, clarifying scope, contracts and acceptance criteria.

1. **Decision chain**: user scenarios → domain contracts → established practice and libraries. Check mature open-source libraries and existing project abstractions first — **reuse instead of reinventing brittle, half-baked wheels**. Decide reversible choices independently, log key trade-offs in `{{artifactDir}}/decisions.md`, and resolve remaining uncertainty through experiments or review.
2. **On-Demand Skill Assembly (Hard Rule)**: identify specialized domains needed this round and reuse project skills first; when genuine gaps exist, vet ecosystem skills (e.g. `npx skills`).
   - **If installing external skills → Then install ONLY into the current project directory (e.g. `.opencode/skills/`). NEVER install globally (no `-g`, no `~/.config/`), and attach them only to relevant specialist subagents.**
3. **Phase Outputs (adapt to project type, zero boilerplate)**:
   - `{{artifactDir}}/spec.md` (SSOT, updated in place): core human & collaborating-agent journeys, value anchors, design principles, domain module responsibilities with contract dependencies and suggested entrypoints, plus **legacy code and deprecated paths to clean up in the same change**.
   - Domain models and interface contracts (plus core contract tests where applicable); for UI work, ground information and interaction design in the overall user experience.
   - If relooping (round > 1), resolve every P0/P1 from `{{prevAuditPath}}` or spike findings at the model/contract layer first.
4. **Phase Transition (mode={{gateMode}})**: {{transitionInstruction}}
