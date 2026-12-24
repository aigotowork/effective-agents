<system-reminder source="effective-agents" pattern="retry-loop" level="{{level}}">
检测到重复试错/打补丁循环（{{metrics}}；信号：{{signals}}）。

架构与路径审查（必须执行）：
1. 立即停止对报错位置继续打补丁或反复重试脆弱的 inline 命令；若同一文件连续 `edit` 失败，禁止再次调用 `edit`，直接改用 `shell`（Node/Python 按行号替换脚本）或 `write` 一次性写回。
2. 先用 3 行明确定位：① 真正根因是什么；② 是哪个领域模型、接口契约或前置假设错了；③ 能否一次从根源重构，还是属于方向性/结构性错误需要用户拍板。
3. 若属于结构性或方向性错误，立刻停止试错并向用户汇报架构审查与备选路径；若可一次根治，下一轮用批量修改或落盘脚本一次性完成并验证，禁止再次微调重试。
</system-reminder>
