# Effective Agents v1.0.0 — Launch Copy Pack

## One-Liner

- **EN**: Stop micro-stepping. Effective Agents v1.0.0 is a zero-dependency OpenCode V2 plugin combining orthogonal execution profiles (`standard` / `sprint` / `sprint-team`), a project-persistent soft delivery flow (`DESIGN → BUILD → BLIND_AUDIT → TRIAGE → [SPIKE] → SHIP`), and KV-cache-friendly runtime circuit breakers.
- **ZH**: 停止挤牙膏式单步试探。Effective Agents v1.0.0 是一款零依赖 OpenCode V2 插件，通过正交三层设计（执行节奏 × 软性交付流 × 运行时尾部熔断），把碎片微步收敛为高密度并行批次交付。

## One-Line Install

```sh
curl -fsSL [https://effective-agents.aigotowork.work/install.sh](https://effective-agents.aigotowork.work/install.sh) | sh
```

## X / Twitter Thread (EN)

1. Coding agents rarely waste turns because they lack intelligence. They waste turns because they fall into two loops: reading one file at a time, and patching around the same failing error.
2. We shipped **Effective Agents v1.0.0** for OpenCode V2 — zero dependencies, three strictly orthogonal layers:
   - **Execution Profiles**: `standard`, `sprint` (10-step single agent), `sprint-team` (8-turn concurrent with subagent downgrade to `standard`)
   - **Soft Delivery Flow**: `DESIGN → BUILD → BLIND_AUDIT → TRIAGE → [SPIKE] → SHIP` persisted in `.ea/flow.json`, user-advanced via `/effective-agents flow next`, external skills restricted to project-local install only
   - **Runtime Guard**: 5 anti-patterns (`serial-exploration`, `micro-patching`, `retry-loop`, `stalled-drift`, `sprint-pacing`) appended as 80–150 token `<system-reminder>` to `event.messages` tail — never mutating static `event.system` or persisted history
3. Measured numbers:
   - Live sessions: parallel batch density `1.50 → 6.25 tools/step` (**+316%**), `88.5%` KV cache hit rate
   - 25-session offline replay (357 steps): trigger rate cut from `84.87%` (naive) to `19.61%`
   - Isolated `T1 + T4` A/B run: `full` vs `control` cut total steps `18 → 9` and duration `107.5s → 70.6s`, with `0` false-positive interventions on `T4`
4. Install in one command:
   `curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh`
   Site: https://effective-agents.aigotowork.work/
   Repo: https://github.com/aigotowork/effective-agents

## 中文社区宣发（掘金 / V2EX / 即刻）

**标题**：开源了 OpenCode V2 执行引擎插件 Effective Agents v1.0.0：正交三层治理，把编码 Agent 批密度从 1.50 拉到 6.25 tools/step

用编码 Agent 做中大型改动时，最烧轮次和时间的往往不是模型能力不够，而是两类执行习惯：
1. **碎片化微步**：读一个文件、改两行、跑一次检查、循环十轮；
2. **反复打补丁死循环**：测试一直挂，Agent 围着报错表象连打补丁，不退一步审视领域模型。

直接按 `< 2k Token` 报警在 25 条真实历史会话回放里触发率高达 **84.87%**，还会破坏 `system` 前缀的 KV 缓存友好性。

所以我们把 **Effective Agents v1.0.0**（MIT 开源，零外部依赖）重构为三层正交架构：
- **执行节奏（Profile，会话级）**：默认 `standard` 小改动直达；`/effective-agents sprint`（10 步冲刺）；`/effective-agents team`（8 轮主从并发，子 Agent 自动降级防递归）。
- **软性交付流（Flow + SPIKE，项目级 `.ea/flow.json`）**：`/effective-agents flow <目标>` 启动 `DESIGN → BUILD → BLIND_AUDIT → TRIAGE → [SPIKE] → SHIP`，设计期引入外部技能严格限制在当前项目本地安装（严禁全局），Flow 指令不注入子会话以减少盲评上下文污染。
- **运行时守卫（Runtime Guard）**：豁免 `>=3` 并行工具、复合批处理、落盘脚本与健康 `edit → 通过测试` 闭环，只在连续低效、窗口交替报错或冲刺偏航时于出站 `event.messages` 末尾追加 80–150 token 提醒，不污染持久化历史。

实测数据：
- 25 条真实会话离线回放（357 步）：触发率由 `84.87%` 压降至 `19.61%`；
- 真实会话批密度由 `1.50` 升至 `6.25 tools/step`（+316%）；
- 隔离 A/B 单次跑分（`T1 + T4`）：`full` 对比 `control` 总步数 `18 → 9`、耗时 `107.5s → 70.6s`，`T4` 单行微调 0 误报。

一行安装：
```sh
curl -fsSL [https://effective-agents.aigotowork.work/install.sh](https://effective-agents.aigotowork.work/install.sh) | sh
```

官网与交互模拟器：https://effective-agents.aigotowork.work/
GitHub：https://github.com/aigotowork/effective-agents
