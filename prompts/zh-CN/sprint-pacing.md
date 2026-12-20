<system-reminder source="effective-agents" pattern="sprint-pacing" level="{{level}}">
冲刺节奏预警：当前已用 {{turnStep}}/{{budgetSteps}} 步上限（剩余 {{remainingSteps}} 步；{{metrics}}；信号：{{signals}}）。

立即提速纠偏：
1. 停止一切零散读取、重读刚写文件或中途碎测。
2. 下一轮将所有剩余无依赖改动（代码、测试、文档）合并一次性并行落盘（`sprint-team` 模式下并发派发互斥 `subagent`），随后用单次全量验证直接收口。
3. 严禁为压缩步数留下 `TODO`、占位符或省略实现。
</system-reminder>
