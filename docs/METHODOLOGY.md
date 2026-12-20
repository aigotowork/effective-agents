# effective-agents 方法论与架构设计

## 1. 核心问题定义

编码 Agent 在实际工程中消耗大量轮次与成本，根源通常不是模型智力不足，而是两类执行病灶：

1. **碎片化执行（Micro-stepping）**：读一个文件 → 想一下 → 改两行 → 跑一次命令 → 再读下一个文件。每次往返都要重传完整上下文，既拉长端到端耗时，又稀释全局视角。
2. **局部打补丁循环（Patch-retry thrashing）**：底层领域模型、接口契约或前置假设已经错了，但 Agent 仍围着报错行反复微调、重复失败，始终不跳出来审视架构与路径。

单纯统计“输出/输入 < 2k token”只是症状代理指标；如果粗暴在每轮都塞一段通用说教，会带来三个副作用：
- **频繁提醒**：25 条历史会话、357 个工具步骤的回放中，`naive_either_no_batch` 触发率为 **84.87%**，`default_calibrated` 为 **19.61%**。回放未逐步标注误报，不能推算误报率。
- **降低前缀复用机会**：向 `event.system` 动态追加临时文案会改变系统前缀，实际缓存命中率还取决于模型与运行环境。
- **诱发注水与过度工程**（模型为了躲避低 token 判定开始写长篇废话，或在 1 行小修任务上强行拆 10 步）。

---

## 2. 三层治理架构

`effective-agents` 采用 **事前静态基线 + 事中反模式分类 + 尾部靶向熔断** 的三层闭环设计：

### 第一层：静态执行基线（Static Baseline）
- 模板位于 `prompts/<lang>/baseline.md`，通过 `event.system` 固定挂载。
- 因为内容跨轮次完全静态，**保持系统前缀稳定、对 KV Prompt Cache 友好**，从第 1 步建立系统性高效工程纪律：
  - **规模分级（Triage）**：1~2 文件微调、简单问答或收尾验证，1~2 步直达，不走重流程、不派子 Agent。
  - **批次声明与四阶段流（Batch Charter）**：中大型任务按「骨架探查 → 契约与架构设计 → 并行/并发实现 → 自动化验证收口」推进；每批先用 1~3 行明确目标、范围与验证方式再并发执行；读代码先读目录、入口与类型契约，再批量读实现。
  - **契约即代码、SSOT 与数据驱动**：设计批直接落盘可编译的领域模型、模块边界与接口契约（types/interfaces/schemas），优先复用开源生态，规律性 SDK/Client/校验走单一事实源生成；Web 端先定义数据模型、ViewModel 与完整状态机（空/加载/错误/成功），支持先 Mock 后无缝接服务端 SDK。
  - **垂直切片与并发扇出（Thin Vertical Slice → Fan-out）**：复杂系统先打通 1 条端到端垂直切片验证地基，再并行扇出——常规多文件改动用原生并行 `edit`/`write`，独立且写入范围互斥的模块派 `subagent` 并发开发；机械批量变换与多步联调/验证用落盘脚本执行（出错原地修正重跑，用完清理），验收标准前置为可执行测试。
  - **单/双向门自主决策**：可逆或有客观标准的工程决策按「用户/场景锚点 → 契约 → 行业最佳实践」自主拍板推进；仅不可逆单向门停下并附 2 方案 + 推荐项请用户拍板。
  - **根因止损、最终态与零注水**：面向对象与面向领域建模，同一问题修 2 次未收敛即停手审查根因并必要时向用户汇报架构路径；契约变更在同一次改动中同步所有实现、调用方、测试与文档，严禁遗留兼容层、过渡代码、死代码、过时文档或 TODO。
- **三档正交执行节奏 Profile（动态指令仅在 `messages-tail` 注入，默认 `standard` 零负担）**：
  - `standard`：日常平衡态，小改动 1~2 步直达。
  - `sprint`（`/ea-sprint`）：单 Agent 10 步高密度冲刺（1~2 步全量上下文收集 → 3~4 步架构契约 → 5~8 步按层全量并行写入且禁重读/中途碎测 → 9~10 步落盘验证脚本统一收集全量结果并根因收口），配套运行时 `sprint-pacing` 动态步数追踪。
  - `sprint-team`（`/ea-team`）：8 轮主从并发冲刺（1~2 轮上下文 → 3~4 轮可编译契约 → 5~6 轮互斥目录并发派发 `subagent` → 7~8 轮集成与全量验证脚本收口），子会话自动降级为 `standard` 防递归拆任务。
- **五阶段交付流与决策设闸机制（Phase-Aware Flow + Gate Policy + SPIKE，`/ea-flow ...`）**：
  - 状态持久化在项目目录 `.ea/flow.json`，阶段指令仅挂载于 `ownerSessionID` 绑定的主会话出站 `messages-tail`（不改写静态 `system` 前缀，对 KV Cache 友好；子会话不注入 Flow 指令以保持盲评隔离）。
  - **命令直通**：`/ea-flow <目标>`、`/ea-next [补充指令]`、`/ea-spike <假设> | <指标>` 直接触发执行，不再空转回显；跨阶段切换默认预约无损上下文剪枝（`flowAutoPrune: true`）。
  - **三档门禁策略（`gateMode`）**：主控 Agent 可通过受控工具 `ea_flow_advance` 推进确定性阶段，仅在高杠杆单向门留人拍板：
    - `gates`（默认）：`DESIGN`（锁契约）、`TRIAGE`（决策去向）、`SPIKE` 人工设闸停下；`BUILD → BLIND_AUDIT → TRIAGE` 与 `SHIP` 收口由主控 Agent 自动流转。
    - `auto`（`/ea-flow --auto <目标>`）：允许主控 Agent 自驱跑完闭环，直至收敛或触及自动回流上限（默认 `flowMaxAutoRounds: 3`）。
    - `manual`（`/ea-flow --manual <目标>`）：全手动推进，每阶段均需 `/ea-next`。
  - 主线：`DESIGN → BUILD → BLIND_AUDIT → TRIAGE → SHIP`。设计期记录决策、冻结契约，外部技能仅可安装到当前项目。主 Agent 在构建后安排独立盲评，报告写入 `.ea/rounds/r{n}/audit.md`。
  - 归因：`Audit Summary: P0=X, P1=Y` 自动读取（或 `/ea-audit` 覆盖）；在 `TRIAGE` 推进时，两者清零进入 `SHIP`，否则回到下一轮 `DESIGN`。
  - 可选分支：`/ea-spike` 记录假设与胜出指标并立即在独立 `git worktree` 实验（默认预算 6 步），结束后 `/ea-next` 返回下一轮 `DESIGN`。

### 第二层：运行时反模式分类器（Runtime Classifier）
- 由 `StepMetrics`（值对象）、`EfficiencyPolicy`（策略契约）、`SessionEfficiencyState`（单会话聚合根）构成，面向契约解耦。
- **低吞吐与行为拓扑判定（防误伤 + 防漏报校准）**：
  - 默认 `tokenMatchMode: "both"`：要求具备上一轮 `input` 基线（冷启动首步不误伤小任务），满足 `output < 2000` 且（`input_delta < 2000` 或为单工具纯只读串行探查 `serial_single_read`，防止读大文件漏检）。
  - **健康 `edit -> 通过测试` 闭环豁免**：紧接在写操作之后的单步无报错执行验证（`healthy_edit_verify`）视为中性步，既不误伤单文件修复，也不重置前序连击。
  - **并行、复合与脚本批量豁免**：单步并行发起 `>= 3` 个工具调用（`batchToolThreshold`），或无报错调用复合批处理工具（`browser_batch` / `execute` / `multiedit` / `apply_patch` / `subagent`），或无报错执行落盘批处理脚本/多步串联命令（`script_batch`），直接判定为高密度批量步并重置连续低效计数。
  - **回合边界与会话级隔离**：普通用户新 prompt 自动清理上一轮遗留的 `pendingIntervention` 与连击计数；`/ea-mode off|on|shadow|enforce` 仅作用于当前会话，不串台。
  - **异步事件总线竞态保护**：当 `context` 钩子早于上一步 `session.step.ended` 到达时，若在途步已完成批处理则直接取消过时干预；否则标记该在途步为 `preIntervention`，避免误扣冷却步数或污染干预前后效果配对。
  - **正常收尾豁免**：无工具调用的 `finish === "stop"` 直接豁免并清零计数。
  - **冷却与严格升级**：触发后进入 `cooldownSteps: 2` 冷却；同级别干预必须遵守冷却，只有从 L1 严格升级至 L2 时才允许穿透冷却。
- **高 Token 死循环与交替失败兜底**：
  - 覆盖连续工具失败（`consecutive_tool_failures`）与滑动窗口内交替失败（`windowed_tool_failures`，默认 4 步内 `>= 2` 次失败且当前步失败，精准捕获 `edit -> test fail -> edit -> test fail`）；识别 `session.tool.failed` 及执行工具的非零退出/常见构建测试报错，并自动跳过 `git diff`/`rg`/`cat` 等只读检查命令的 stdout 文本误判。
  - 重复目标按意图与分页切片隔离（`read:<path>@<offset>:<limit>` / `write:<path>` / 完整命令 SHA-1 哈希），且仅在当前步命中该目标时触发；重复写/命令归类为 L2 `retry-loop`，重复相同读取归类为 L1 `serial-exploration`（不再误扣 `retry-loop`）。
- **四类行为反模式与一类节奏提醒**：
  1. `serial-exploration`：连续纯只读低吞吐/大文件串行探查，或重复读取同一未分页目标。
  2. `micro-patching`：碎片化读写/多文件小改（包括无报错但持续 4+ 步未批处理的 L2 升级）。
  3. `retry-loop`：仅在存在真实失败或重复写/命令证据时触发的 L2 架构审查。
  4. `stalled-drift`：连续低效升级到 L2 且窗口中没有写入。
  5. `sprint-pacing`：由 `SessionEfficiencyState` 跟踪冲刺或实验预算，过半无写入或到达预算时提示收口。

### 第三层：靶向尾部熔断（Targeted Tail Intervention）
- 每种反模式对应独立的版本化短模板（`prompts/<lang>/<pattern>.md`，约 80~150 token），仅针对当前病灶下药。
- 默认采用 `injectionTarget: "messages-tail"`，以 `<system-reminder>` 追加到出站 `event.messages` 末尾：
  - **不改动静态 `system` 前缀**，有利于前缀缓存复用。
  - **仅影响出站模型请求**，不污染持久化会话历史。
- 每条模板强制包含三条防副作用护栏：**反注水**、**反过度工程**、**可退出止损线**。

---

## 3. 观测、回放与 A/B 验证闭环

插件质量不靠主观臆断，由四套自动化工具共同保证：

| 层级 | 工具 | 作用 |
| --- | --- | --- |
| 契约单测 | `npm test` (`tests/efficiency.test.mjs`) | 覆盖基线注入、4 类行为反模式与节奏提醒、冷却/严格升级、命令哈希防碰撞、Shadow 落盘、V2 生命周期 |
| 历史回放 | `npm run eval:compare` / `eval:replay` (`evals/replay.mjs`) | 拉取本机真实历史会话离线重放，量化不同策略的触发率、批量豁免与冷却抑制 |
| 隔离 A/B 基准 | `npm run eval:ab` (`evals/ab-bench.mjs`) | 在 T1~T4 四类任务上跑 `control` / `baseline-only` / `runtime-only` / `full` / `sprint`，按需选择对比组 |
| 真实会话观察者 | `npm run eval:observe` (`evals/observe.mjs`) | 解析实时 JSONL 遥测并计算干预前后改善率；支持 `--fork <sessionID>` 在隔离归档分支上实时观察运行效果 |
