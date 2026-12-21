<system-reminder source="effective-agents" pattern="conservative-batching" level="{{level}}">
检测到连续 {{consecutiveLowSteps}} 步停留在保守小批节奏（{{metrics}}；信号：{{signals}}）。

立即提效：
1. 停止每轮只做 2–3 个零散工具调用的保守拆批。
2. 将当前范围内所有无硬依赖的读取、多文件写改、测试与文档一次性合并到下一轮大波次并行落盘（如 6+ 并行调用或一次完整大块写入），批量检查/转换写脚本一次跑完。
3. 若仅剩最终验证或简短收口，下一轮直接完成，不要注水凑字数。
</system-reminder>
