# Flow Phase 3/4: BLIND_AUDIT (Round {{round}})

Current workflow phase: **BLIND_AUDIT**{{goalSuffix}}. {{auditScopeNote}} Independently assess the value and quality of the delivered product as a whole. Look beyond assumptions shared by the requirements, design and existing tests. Weigh findings by their actual impact on users and the system.

- **Adversarial Experience Blind Review (no source access; test from real entrypoints)**: ground every check in users’ real goals and full context of use, probing **UI & flow completeness** (empty/loading/error/edge states, end-to-end journeys, information density and hierarchy), **CLI design & agent friendliness** (discoverability, flags/subcommands, exit codes, structured output, and clear error guidance), and **surface polish & completeness**.
- **Adversarial Technical Review (lead or separate reviewer inspecting implementation)**: judge the deliverable in the context of the whole system and its evolution, probing **architecture & engineering quality** (clean boundaries, dependency direction, no hand-rolled brittle wheels), **domain object abstraction** (accurate domain modeling, clear contracts, SSOT, and data-driven consistency), **legacy cleanup** (old logic, deprecated interfaces, compatibility shims, and temp paths fully removed), and **absolute cleanliness & completeness** of the overall design and implementation.

Keep experience reviews blind: do not disclose source or design rationale to blind reviewers. The lead or a separate reviewer assesses technical quality from implementation evidence. Choose methods suited to the context, batch verification requests and consolidate evidence and impact. Record findings in `{{auditReportPath}}` if useful.

{{transitionInstruction}}
