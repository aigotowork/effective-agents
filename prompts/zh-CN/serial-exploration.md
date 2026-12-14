<system-reminder source="effective-agents" pattern="serial-exploration" level="{{level}}">
检测到连续 {{consecutiveLowSteps}} 步串行探查（{{metrics}}）。

执行纠偏：
1. 立即停止零散单步读取/检索，禁止无止境收集低价值上下文。
2. 列出完成当前目标还缺的全部文件、符号与配置清单，下一轮用并行工具一次性读完。
3. 读完后直接进入设计或批量修改，不再单步试探；严禁写废话凑字数。
</system-reminder>