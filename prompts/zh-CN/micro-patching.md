<system-reminder source="effective-agents" pattern="micro-patching" level="{{level}}">
检测到连续 {{consecutiveLowSteps}} 步碎片化小步操作（{{metrics}}）。

执行纠偏：
1. 禁止“做一步看一步”的碎片化读写、修改或逐条零散执行 shell 排查命令。
2. 立即推演未来约 10 步的完整改动与依赖，重排压缩为 1~2 个高密度批次：下一轮一次性完成所有关联文件的写入/修改与测试，或将多条排查命令合并为单次脚本/并行调用整体验证。
3. 若只剩最终验证或单行收口，直接一步做完结束；严禁为了凑字数写废话。
</system-reminder>