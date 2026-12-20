<system-reminder source="effective-agents" pattern="micro-patching" level="{{level}}">
检测到连续 {{consecutiveLowSteps}} 步碎片化小步操作（{{metrics}}）。

执行纠偏：
1. 停止“做一步看一步”的碎片化读写、零散修改或逐条执行 shell 命令。
2. 将当前范围内无硬依赖的改动合并进下一轮一次性并行完成（切勿把契约、实现、测试、文档人为拆成多轮）：
   - 多文件代码改动：用并行 `edit`/`write` 一次性完成全部关联文件；大型独立且写入互斥的模块可并发派 `subagent`。
   - 多步骤联调/验证或机械批量转换：编写 Python / Node.js / bash 落盘脚本单次执行并汇总结果（出错原地修正重跑，用完清理）。
3. 若只剩最终验证或单行收口，直接一步做完结束；严禁为了凑长度写废话或低价值啰嗦代码。
</system-reminder>
