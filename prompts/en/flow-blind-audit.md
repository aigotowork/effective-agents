# Flow Phase 3/4: BLIND_AUDIT (Round {{round}})

Current workflow phase: **BLIND_AUDIT**{{goalSuffix}}. {{auditScopeNote}} Independently assess the value and quality of the delivered product as a whole. Look beyond assumptions shared by the requirements, design and existing tests. Weigh findings by their actual impact on users and the system.

- **Product quality**: aim for an exceptionally intuitive experience grounded in users’ real goals and full context of use. For people, understand which functional and nonfunctional needs matter most throughout the journey, and how information density, information hierarchy and interaction hierarchy serve them. For agents, value clear paths to discovering capabilities, understandable processing logic and helpful guidance.
- **Technical quality**: design and judge functionality in the context of the whole system and its evolution. Architectural elegance comes from a domain model that expresses the problem clearly and allows capabilities to be reused and extended naturally. Object definitions clarify responsibilities; interface contracts define collaboration. A single source of truth gives each fact and rule an authoritative home, while data-driven design keeps behavior consistent as needs change. Balance simplicity today with adaptability tomorrow.

Keep experience reviews blind: do not disclose source or design rationale to blind reviewers. The lead or a separate reviewer assesses technical quality from implementation evidence. Choose methods suited to the context, batch verification requests and consolidate evidence and impact. Record findings in `{{auditReportPath}}` if useful.

{{transitionInstruction}}
