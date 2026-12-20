# Effective Agents 使用指南（v1.1.0）

Effective Agents 采用**三层正交设计**，层与层之间零重叠、零冲突：
- **执行节奏（Profile，三选一）**：`standard` / `sprint` / `sprint-team` — 管“单阶段内怎么发力”
- **软性交付流（Flow，可选叠加）**：`DESIGN → BUILD → BLIND_AUDIT → TRIAGE → SHIP` — 管“跨阶段怎么设计、盲评、演进与收口”
- **运行时守卫（Guard，自动旁路）**：实时拦截碎步、死循环与冲刺偏航，不干涉具体项目工具链

---

## 一、在什么场景下怎么用

| 你的场景 | 用什么命令 | 说明 |
| --- | --- | --- |
| **日常开发 / Bug 修复 / 1~2 文件微调** | 无需操作（默认 `standard`） | 小改动 1~2 步直达；中大型任务自动批量读写、防死循环 |
| **中小型 0→1 原型 / 单模块集中开发**（4~12 文件） | `/ea-sprint` | 单 Agent 10 步高密度冲刺，自动追踪节奏预算 |
| **中大型 0→1 / 多模块并发开发**（10+ 文件） | `/ea-team` | 8 轮主从并发：先锁契约，再按互斥目录并发派 `subagent` |
| **严肃产品交付 / 需独立盲评与迭代演进** | `/ea-flow <目标>` | 启动软性交付流：设计 → 实现 → 禁源码盲评 → 归因收敛/范式实验 → 收口 |
| **只观测不干预** | `/ea-mode shadow` | 不注入任何提示词，仅写本地 JSONL 遥测 |
| **切回默认 / 临时关闭** | `/ea-standard` 或 `off` | 仅作用于当前会话，不影响其他并行会话 |

> **最强组合**：做新产品时，直接输入 `/ea-flow <产品目标>` 立即进入 `DESIGN` 锁死契约；确认契约后输入 `/ea-next`（可叠加 `/ea-team`），默认 `gates` 模式下主控 Agent 会自动完成 `BUILD → BLIND_AUDIT → TRIAGE` 全链路并停在 `TRIAGE` 汇报 P0/P1 根因；你只需拍板 `/ea-next`（清零进 `SHIP` 或回流下一轮 `DESIGN`）或 `/ea-spike <假设> | <指标>`。如需全自动跑完一整轮，可用 `/ea-flow --auto <目标>`。

---

## 二、使用这些东西意味着什么

1. **KV Prompt Cache 友好，不污染系统提示与聊天历史**
   - 仅静态基线挂在出站 `event.system`，方便复用静态系统前缀。
   - 当前 Profile（`<ea-profile>`）、当前 Flow 阶段模板（`<ea-flow>`）与默认配置下的运行时反模式纠偏（`<system-reminder>`）均按需注入出站 `event.messages` 尾部，**不进入 `system prompt`，也不写入持久化会话历史**。
2. **作用域清晰隔离**
   - **会话级控制**：`sprint` / `team` / `standard` / `shadow` / `off` 仅对当前会话生效，多会话并发互不串台。
   - **Flow 会话绑定 + 项目级产物**：Flow 状态保存在项目目录 `.ea/flow.json`（含 `ownerSessionID`），产物统一放在 `.ea/`（`spec.md`、`decisions.md`、`backlog.md`、`rounds/r{n}/audit.md`、`spikes/s{n}.md`）。`<ea-flow>` 仅注入发起该工作流的主会话，**绝不泄露到同项目的其他无关会话**；如需在新会话接管已有工作流，执行 `/ea-flow attach`（或直接 `/ea-next`）。
   - **外部技能隔离硬红线**：在 `DESIGN` 按需引入外部技能（如 `npx skills`）时，**仅允许安装到当前项目本地目录（如 `.opencode/skills/`），严禁全局安装**。
3. **子 Agent 提示词隔离**
   - `sprint-team` 下派发出的子 Agent 自动降级为 `standard`，专注写完分配的模块，防止递归拆任务。
   - Flow 阶段指令仅注入主会话、**不注入子会话**，配合 `BLIND_AUDIT` 提示词要求禁读源码，减少主会话上下文泄露（属提示词与上下文层隔离，非底层文件系统沙箱）。
4. **只盯行为模式，不越界干涉项目**
   - 插件不做硬编码的项目文件检查或单步类型检查，保持跨项目通用性与批次系统性；同时内置批处理放行（`>=3` 并行工具、复合批处理工具、`subagent`、落盘脚本）、健康 `edit → 通过测试` 豁免、分页读隔离、只读 shell 降噪与新回合自动清零。

---

## 三、极简命令速查

### 对话内命令（常用就这几条）

```text
/ea-agents                    列出子 Agent 编号与状态
/ea-send #1 <指导>             向指定子 Agent 发送指导
/ea-sprint                    单 Agent 10 步冲刺
/ea-team                      8 轮主从并发冲刺
/ea-standard                  切回默认日常模式
/ea-prune [all | N | off]     无损剪枝历史过程（默认留近1轮 / all全压 / off撤销）

/ea-flow [--auto|--manual] <目标>  启动交付流并立即执行 DESIGN（默认 gates 策略）
/ea-flow mode <gates|auto|manual>  切换门禁策略（决策设闸 / 全自动 / 全手动）
/ea-flow attach                    在当前会话接管同项目已有交付流
/ea-next [--force] [补充指令]       推进下一阶段并立即执行（自动跨阶段无损剪枝）
/ea-audit <p0> <p1> [p2]           记录本轮盲评 P0/P1 计数
/ea-spike <假设> | <指标>          启动 6 步隔离 worktree 实验并立即执行
/ea-flow stop                      关闭当前项目的工作流

/ea                    查看当前状态与活跃 Flow
/ea-mode shadow | enforce | off    观测 / 拦截 / 关闭（仅当前会话）
/ea-dashboard [stop | status]      启动/查看/停止面板（默认 4174），按步或按轮查看 Token 输入输出
```

### 终端 CLI

安装脚本只安装插件。若没有独立 CLI，可将下列命令中的 `effective-agents` 替换为 `npx github:aigotowork/effective-agents`，或在仓库根目录使用 `node bin/effective-agents.mjs`。

```sh
effective-agents status           # 查看已安装版本与本地遥测摘要
effective-agents doctor           # 一键检查环境与模板
effective-agents observe          # 分析干预改善率
effective-agents replay --compare # 历史会话离线回放
effective-agents uninstall        # 卸载插件
```

---

## 四、Agent 实际会收到什么样的提示词

以下以中文模板为例（英文版在 `prompts/en/` 完全对应）：

### 1. 常驻静态基线（默认英文 `prompts/en/baseline.md`，可选 `zh-CN`，注入 `event.system`）
- 核心原则为 **Merge First（最大批密度）**：只因硬数据依赖或输出上限拆批，常规任务 2~3 轮收口（并行全读 → 合并全写 → 统一验证），同步覆盖**可执行契约/SSOT**、**并发扇出/落盘脚本**、**单/双向门自主决策**、**根因止损与干净最终态**。

### 2. 可选冲刺 Profile（出站 `messages[tail]` 注入，不污染 System Prompt）
- **`sprint`**（`prompts/en/sprint.md`）：单 Agent 高密度冲刺，**10 步为硬上限而非目标**（依赖允许时 2~4 步直接收口），合并全写、禁重读与中途碎测。
- **`sprint-team`**（`prompts/en/sprint-team.md`，仅主会话）：主从并发冲刺，**8 轮主控为硬上限**（探查+锁契约 → 互斥目录并发派 `subagent` → 合并集成与统一验证）。

### 3. 软性交付流阶段提示词（Flow 激活时，仅绑定主会话 `messages-tail`，按阶段切换）

| 阶段 | 模板 | 核心视角与硬红线 |
| --- | --- | --- |
| `DESIGN` | `prompts/zh-CN/flow-design.md` | 3 层溯源自主决策记 `.ea/decisions.md`；按需装配技能（**If 引入外部技能 → Then 仅装当前项目本地，严禁全局**）；冻结 `.ea/spec.md` 与互斥模块拆分。 |
| `BUILD` | `prompts/zh-CN/flow-build.md` | 按互斥模块表并发施工与集成，最后统一全量验证（复杂项目优先用落盘验证脚本汇总结果）。 |
| `BLIND_AUDIT` | `prompts/zh-CN/flow-blind-audit.md` | **If 派盲评子 Agent → Then 禁透内部源码与理由**；从人类用户 + 协作 Agent 双视角盲测，按 P0/P1/P2 落盘 `.ea/rounds/r{n}/audit.md`。 |
| `TRIAGE` | `prompts/zh-CN/flow-triage.md` | 禁表层打补丁，按根因归类；三路收敛：P0/P1 清零进 `SHIP`，常规回流下一轮 `DESIGN`，结构性天花板进 `SPIKE`。 |
| `SPIKE` | `prompts/zh-CN/flow-spike.md` | **If 启动实验 → Then 必须在独立 `git worktree`**；6 步预算 + 胜出指标，赢则整块替换、输则删分支零残留。 |
| `SHIP` | `prompts/zh-CN/flow-ship.md` | 清理临时脚本/死代码/TODO，同步对外文档，最终验证交付。 |

### 4. 运行时动态纠偏（异常触发时，以 `<system-reminder>` 追加至 `event.messages` 尾部）

| 反模式 | 触发条件 | 模板 |
| --- | --- | --- |
| `serial-exploration` | 连续 `>=2` 步纯只读低效/大文件串行读，或重复读同一未分页文件 `>=3` 次 | `prompts/zh-CN/serial-exploration.md` |
| `micro-patching` | 连续 `>=2` 步（或 `>=4` 步无错升级）碎片化小改/零散执行 | `prompts/zh-CN/micro-patching.md` |
| `retry-loop` | 连续失败 `>=2` 步、4 步内交替失败 `>=2` 次、或重复写同一文件/跑同一命令 `>=3` 次（穿透冷却） | `prompts/zh-CN/retry-loop.md` |
| `stalled-drift` | 连续 `>=4` 步低效且窗口内零写入（空转未收敛） | `prompts/zh-CN/stalled-drift.md` |
| `sprint-pacing` | `sprint`(10 步)/`sprint-team`(8 轮)/`SPIKE`(6 步) 过半无写入或触达步数预算未收口 | `prompts/zh-CN/sprint-pacing.md` |
