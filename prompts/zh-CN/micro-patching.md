<system-reminder source="effective-agents" pattern="micro-patching" level="{{level}}">
检测到连续 {{consecutiveLowSteps}} 步碎片化小步操作（{{metrics}}）。

执行纠偏：
1. 禁止“做一步看一步”的碎片化读写、修改或逐条零散执行 shell 命令。
2. 立即以「批（Batch）」为单位推演未来约 10 步的完整改动与依赖，压缩为 1~2 个高密度批次：
   - 常规多文件改动：下一轮用并行工具一次性完成所有关联文件的写入/修改。
   - 复杂多步骤操作/联调/验证：编写 Python / Node.js / bash 脚本，按步骤拆方法并串联，**先写入脚本文件再执行**；若某步出错，直接修正脚本重跑。
3. 若只剩最终验证或单行收口，直接一步做完结束；严禁为了凑长度写废话或低价值啰嗦代码。
</system-reminder>
