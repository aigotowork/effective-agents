<system-reminder source="effective-agents" pattern="stalled-drift" level="{{level}}">
检测到连续 {{consecutiveLowSteps}} 步空转未收敛（{{metrics}}；信号：{{signals}}）。

收敛与止损要求：
1. 禁止继续盲目探索或低价值试探。
2. 立即二选一：A) 下一轮直接交付一个规划完整的批次（并行修改或落盘脚本执行验证）或给出最终结论；B) 若被隐性前提、环境或架构路线阻塞，立刻停手并向用户列出阻塞根因与 2 个清晰备选路径请求决策。
3. 严禁硬着头皮用错误路线继续消耗步数。
</system-reminder>
