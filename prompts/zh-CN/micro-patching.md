<system-reminder source="effective-agents" pattern="micro-patching" level="{{level}}">
检测到连续 {{consecutiveLowSteps}} 步碎片化小步操作（{{metrics}}）。

执行纠偏：
1. 禁止“做一步看一步”的碎片化读写、零散修改或逐条执行 shell 命令。
2. 立即以「批（Batch）」为单位先用 1~2 行明确本批目标与文件范围，再将剩余关联改动压成 1~2 个高密度批次：
   - 常规多文件代码改动：下一轮用并行 `edit`/`write` 一次性完成所有关联文件；独立且写入互斥的模块可派 `subagent` 并发。
   - 复杂多步骤联调/验证或机械批量转换：编写 Python / Node.js / bash 脚本先落盘再单次执行（出错直接原地修正重跑，用完清理）。
3. 若只剩最终验证或单行收口，直接一步做完结束；严禁为了凑长度写废话或低价值啰嗦代码。
</system-reminder>
