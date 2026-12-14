# Contributing to Effective Agents

Thank you for helping make coding agents faster, more disciplined, and cheaper to run.

## Design Principles

1. **Domain-first, contract-driven**: Keep detection invariants inside `src/domain/` (`StepMetrics`, `EfficiencyPolicy`, `SessionEfficiencyState`, `PromptRegistry`, `InterventionComposer`). Do not stack ad-hoc patches in `src/server.js`.
2. **Zero runtime dependencies**: The plugin runs directly inside OpenCode V2 using Node.js built-ins only.
3. **Evidence over intuition**: Any threshold or prompt template change must include unit test coverage (`npm test`) and replay/benchmark verification (`npm run eval:compare` or `npm run eval:ab`).
4. **Preserve KV prompt cache**: Keep static guidance in `prompts/<lang>/baseline.md` and dynamic circuit breakers in `messages-tail`.

## Local Verification

```bash
npm test
node installer/install.mjs --dry-run
npm run eval:compare
```
