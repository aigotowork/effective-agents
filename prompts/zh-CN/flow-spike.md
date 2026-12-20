# Flow Bypass: SPIKE 隔离范式实验（s{{spikeId}} · 预算 {{spikeBudgetSteps}} 步）

当前处于 **SPIKE 隔离范式实验**{{goalSuffix}}：
- **实验假设**：{{spikeHypothesis}}
- **胜出指标**：{{spikeWinMetric}}
- **实验报告**：`{{spikeReportPath}}`

1. **隔离硬红线**：**If 启动实验代码 → Then 必须在独立 `git worktree` 中进行，严禁污染主分支工作区。**
2. **大刀阔斧探索**：聚焦架构、交互或技术底座的范式跃迁（而非局部微调），在 **{{spikeBudgetSteps}} 步预算内**跑出可正面对比的原型。
3. 同批准备样本与脚本，一次发起实验并汇总结果。**同基准裁决与零残留**：用与主干相同的盲评/基准指标对比新旧方案，结论写入 `{{spikeReportPath}}` 与 `{{artifactDir}}/decisions.md`——**If 达标胜出 → Then 整块合入并清理旧遗留；If 未达标 → Then 立即删除实验 worktree，仅保留教训记录。**
4. **阶段交接（mode={{gateMode}}）**：{{transitionInstruction}}
