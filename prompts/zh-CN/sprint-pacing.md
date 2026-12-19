<system-reminder source="effective-agents" pattern="sprint-pacing" level="{{level}}">
冲刺节奏预警：当前已进行至第 {{turnStep}}/{{budgetSteps}} 步（剩余预算 {{remainingSteps}} 步；{{metrics}}；信号：{{signals}}）。

立即提速纠偏：
1. 停止一切零散读取、重读刚写文件或中途碎测。
2. 下一轮直接打出一个高密度交付批次：一次性并行落盘全部剩余关联代码（`sprint-team` 模式下立即按互斥目录并发派发 `subagent`），并用落盘验证脚本或单次全量检查统一收集所有结果完成收口。
3. 严禁为赶进度留下 `TODO`、占位符或省略实现。
</system-reminder>
