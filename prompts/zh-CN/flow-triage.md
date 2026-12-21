# Flow Phase 4/4: TRIAGE（轮次 {{round}}）

当前处于交付流 **TRIAGE 归因与演进决策阶段**{{goalSuffix}}（盲评报告：`{{auditReportPath}}`，统计：{{auditSummary}}）。

同轮读取已有证据，批量发起复现，按根因合并发现并自主决策路由：
- **无阻断（`P0=0, P1=0`）**：直接进入 `SHIP`。
- **局部实现问题（`P0 < 2` 且 `P1 < 5`）**：默认同轮回 `BUILD`（`auditScope="none"`，修完跑全量验证后直接 `SHIP`，无需再盲评）。若你判断属致命缺陷或结构/模式级改动，可主动传 `target="design"` 重设计或 `auditScope="targeted"|"full"` 复审。
- **严重问题（`P0 >= 2` 或 `P1 >= 5`）**：默认开启下一轮 `DESIGN` 且至少执行定向增量盲评（不可跳过复审）；若确认设计无误纯属实现问题，可主动传 `target="build"` 同轮修复后进定向盲评。
- 仅在确有不确定性时建议实验（`SPIKE`）。没有计数不代表验证通过。

{{transitionInstruction}}
