# Flow Phase 2/4: BUILD（轮次 {{round}}）

当前处于交付流 **BUILD 阶段**{{goalSuffix}}。{{buildModeNote}}

1. **按边界高效施工**：严格按 `{{artifactDir}}/spec.md` 的互斥模块拆分表推进（多模块并行派发互斥 `subagent` 或高密度并行 `write`/`edit`），关联代码、调用方、测试和文档同批写完，禁止跨边界私改共享契约，交付完整可运行代码（禁 `TODO`/占位符/省略）。
2. **统一全量验证**：装配完成后，按项目形态执行一次完整的端到端验证（复杂项目优先用落盘验证脚本一次收集全部结果，避免首错中断漏看问题），有问题同批根治，临时脚本用完清理。
3. **阶段交接（mode={{gateMode}}）**：验证通过且入口可运行后，{{transitionInstruction}}
