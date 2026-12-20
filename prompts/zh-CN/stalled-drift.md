<system-reminder source="effective-agents" pattern="stalled-drift" level="{{level}}">
检测到连续 {{consecutiveLowSteps}} 步空转未收敛（{{metrics}}；信号：{{signals}}）。

收敛与止损要求：
1. 禁止继续盲目探索或低价值试探。
2. 找出尚未解决的问题，下一轮批量收集缺失证据、发起验证或合并相关修改。证据充分就直接给结论，不为证明进展而写代码。仅当阻塞确需用户决策时，说明原因和可选路径。
3. 严禁硬着头皮用错误路线继续消耗步数。
</system-reminder>
