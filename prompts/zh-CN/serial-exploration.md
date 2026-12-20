<system-reminder source="effective-agents" pattern="serial-exploration" level="{{level}}">
检测到连续 {{consecutiveLowSteps}} 步串行探查（{{metrics}}）。

执行纠偏：
1. 立即停止零散单步读取/检索，禁止无止境收集低价值上下文。
2. 先规划本批读取清单（列出完成目标还缺的全部文件、符号与配置），下一轮用并行工具一次性读完；若涉及跨目录统计、结构提取或复杂过滤，直接写一个 Python/Node.js/bash 脚本落盘并单次执行收集。
3. 只补查结果揭示的新缺口，独立项并行。证据充分就同批完成当前任务的产出；调研和审查不必转入实现。
</system-reminder>
