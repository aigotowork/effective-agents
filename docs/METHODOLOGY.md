# effective-agents 方法论与架构设计

## 1. 核心问题定义

编码 Agent 在实际工程中消耗大量轮次与成本，根源通常不是模型智力不足，而是两类执行病灶：

1. **碎片化执行（Micro-stepping）**：读一个文件 → 想一下 → 改两行 → 跑一次命令 → 再读下一个文件。每次往返都要重传完整上下文，既拉长端到端耗时，又稀释全局视角。
2. **局部打补丁循环（Patch-retry thrashing）**：底层领域模型、接口契约或前置假设已经错了，但 Agent 仍围着报错行反复微调、重复失败，始终不跳出来审视架构与路径。

单纯统计“输出/输入 < 2k token”只是症状代理指标；如果粗暴在每轮都塞一段通用说教，会带来三个副作用：
- **严重误伤**（实测在 25 条真实历史会话上，朴素 `either` 规则误报率高达 **87.7%~92.86%**，尤其配合 `caveman` 极简输出时几乎步步报警）。
- **击穿 KV Prompt Cache**（实测向 `event.system` 动态追加临时文案会使缓存命中率下跌 **~8pt**）。
- **诱发注水与过度工程**（模型为了躲避低 token 判定开始写长篇废话，或在 1 行小修任务上强行拆 10 步）。

---

## 2. 三层治理架构

`effective-agents` 采用 **事前静态基线 + 事中反模式分类 + 尾部靶向熔断** 的三层闭环设计：

### 第一层：静态执行基线（Static Baseline）
- 模板位于 `prompts/<lang>/baseline.md`，通过 `event.system` 固定挂载。
- 因为内容跨轮次完全静态，**完整命中 KV Prompt Cache**，从第 1 步建立纪律：
  - 小改动/简单问答/收尾验证：1~2 步直达，不画蛇添足。
  - 批次规划与并行执行：以「批（Batch）」为基本执行单元，每批先明确目标、步骤清单与依赖，做到批量读、批量写、批量执行。
  - 落盘脚本编排：复杂多步骤操作、跨文件批量提取/转换或组合验证，优先写 Python / Node.js / bash 脚本落盘后执行；若某步报错，直接修正对应方法并重跑。
  - 代码质量与设计原则：面向对象与面向领域（清晰概念模型与边界，同一问题修 2 次未收敛即停手审查根因）、优先复用与开源成熟方案不造轮子、优雅高信息封装拒绝啰嗦与低价值代码。

### 第二层：运行时反模式分类器（Runtime Classifier）
- 由 `StepMetrics`（值对象）、`EfficiencyPolicy`（策略契约）、`SessionEfficiencyState`（单会话聚合根）构成，面向契约解耦。
- **低吞吐判定（防误伤校准）**：
  - 默认 `tokenMatchMode: "both"`：严格要求具备上一轮 `input` 基线（冷启动首步不误伤小任务），且同时满足 `output < 2000` 与 `input_delta < 2000`。
  - **并行、复合与脚本批量豁免**：单步并行发起 `>= 3` 个工具调用（`batchToolThreshold`），或无报错调用复合批处理工具（`browser_batch` / `execute` / `multiedit` / `apply_patch`），或无报错执行落盘批处理脚本/多步串联命令（`script_batch`），直接判定为高密度批量步并重置连续低效计数。
  - **异步事件总线竞态保护**：当 `context` 钩子早于上一步 `session.step.ended` 到达时，若在途步已完成批处理则直接取消过时干预；否则标记该在途步为 `preIntervention`，避免误扣冷却步数或污染干预前后效果配对。
  - **正常收尾豁免**：无工具调用的 `finish === "stop"` 直接豁免并清零计数。
  - **冷却与严格升级**：触发后进入 `cooldownSteps: 2` 冷却；同级别干预必须遵守冷却，只有从 L1 严格升级至 L2 时才允许穿透冷却。
- **高 Token 死循环兜底**：即便单步输出超过 2000 token，只要出现连续工具失败（覆盖 `session.tool.failed` 以及 `shell`/`execute` 在 `session.tool.success` 中的非零退出、Python Traceback/AssertionError、JS/TS 报错，`repeatedFailureThreshold: 2`）或在窗口内按读写意图隔离后仍反复触碰同一目标（`read:<path>` / `write:<path>` / 完整命令 SHA-1 哈希，`repeatedTargetThreshold: 3`），直接触发 L2。
- **四类反模式归类**：
  1. `serial-exploration`：连续纯只读工具低吞吐探查。
  2. `micro-patching`：碎片化读写/小改交替。
  3. `retry-loop`：连续报错或同目标反复打补丁。
  4. `stalled-drift`：长链路（`>= 4` 步）无实质写入收敛。

### 第三层：靶向尾部熔断（Targeted Tail Intervention）
- 每种反模式对应独立的版本化短模板（`prompts/<lang>/<pattern>.md`，约 80~150 token），仅针对当前病灶下药。
- 默认采用 `injectionTarget: "messages-tail"`，以 `<system-reminder>` 追加到出站 `event.messages` 末尾：
  - **不改动静态 `system` 前缀**，保住整段 KV Cache。
  - **仅影响出站模型请求**，不污染持久化会话历史。
- 每条模板强制包含三条防副作用护栏：**反注水**、**反过度工程**、**可退出止损线**。

---

## 3. 观测、回放与 A/B 验证闭环

插件质量不靠主观臆断，由四套自动化工具共同保证：

| 层级 | 工具 | 作用 |
| --- | --- | --- |
| 契约单测 | `npm test` (`tests/efficiency.test.mjs`) | 覆盖基线注入、4 类反模式分类、冷却/严格升级、命令哈希防碰撞、Shadow 落盘、V2 生命周期 |
| 历史回放 | `npm run eval:compare` / `eval:replay` (`evals/replay.mjs`) | 拉取本机真实历史会话离线重放，量化不同策略的触发率、批量豁免与冷却抑制 |
| 隔离 A/B 基准 | `npm run eval:ab` (`evals/ab-bench.mjs`) | 在 T1~T4 四类任务上跑 `control` / `baseline-only` / `runtime-only` / `full` 四臂真实 LLM 对比 |
| 真实会话观察者 | `npm run eval:observe` (`evals/observe.mjs`) | 解析实时 JSONL 遥测并计算干预前后改善率；支持 `--fork <sessionID>` 在隔离归档分支上实时观察运行效果 |
