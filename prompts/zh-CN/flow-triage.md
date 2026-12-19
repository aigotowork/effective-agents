# Flow Phase 4/4: TRIAGE（轮次 {{round}}）

当前处于交付流 **TRIAGE 归因与演进决策阶段**{{goalSuffix}}（盲评报告：`{{auditReportPath}}`，统计：{{auditSummary}}）。

1. **根因归类（禁表层打补丁）**：逐条审视 P0 与 P1，按根因层级归类（流程/产品设计缺失、领域模型/契约缺陷、对外文档不清、或纯实现 Bug），同步更新 `.ea/backlog.md` 与 `.ea/decisions.md`。
2. **三路收敛规则**：
   - **If `P0 = 0` 且 `P1 = 0` → Then 收敛**：P2 记入 `.ea/backlog.md`，提示执行 `/effective-agents flow next` 进入 `SHIP`。
   - **If 存在 P0/P1 且现有架构范式成立 → Then 常规回流**：输出精简的《轮次 {{round}} 根因与下轮方案》，执行 `/effective-agents flow next` 自动开启轮次 {{nextRound}} 回流 `DESIGN` 源头根治。
   - **If 同一根因连续未收敛，或现有架构/交互范式本身是天花板 → Then 范式跃迁**：拒绝小修小补，启动隔离实验 `/effective-agents flow spike <假设> | <可量化胜出指标>` 在独立 `git worktree` 验证新范式。
