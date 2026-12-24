# Effective Agents

停止挤牙膏式单步试探，集并行批处理、纪元级无损剪枝与北极星效能观测台于一体。

**Effective Agents (v1.6.0)** 是一款零依赖的 OpenCode V2 服务端插件，通过四平面架构（Profile、Flow、Guard & Prune、Observatory & HUD）减少碎片化探查、重复打补丁死循环与长会话上下文膨胀，不污染静态 System Prompt，也不改写原始会话数据库。

[English](README.md) · [中文官网](https://effective-agents.aigotowork.work/zh/) · [Website (EN)](https://effective-agents.aigotowork.work/) · [使用指南](docs/USAGE.md) · [方法论](docs/METHODOLOGY.md) · [品牌规范](https://effective-agents.aigotowork.work/zh/brand/) · [设计系统](DESIGN.md)

## 一行安装

要求 Node.js 20+ 与 OpenCode V2：

```sh
curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh
```

或通过 `npx` 直接安装（无需手动 `git clone`）：

```sh
npx github:aigotowork/effective-agents install
```

仅安装到当前项目：

```sh
curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh -s -- --project
```

## 四平面核心能力

1. **执行节奏（Profile）** — `standard` / `sprint`（10 步冲刺）/ `sprint-team`（8 轮主从并发），配合 `/ea-agents` 与 `/ea-send` 实时调度子 Agent。
2. **软性交付流（Flow + SPIKE）** — `DESIGN → BUILD → BLIND_AUDIT → TRIAGE → SHIP` 及独立 worktree 实验旁路 `SPIKE`，支持 `ea_flow_advance` 自主推进与跨阶段自动剪枝。
3. **守卫与无损剪枝（Guard + Prune）** — 5 类反模式守卫 + `flat-input` 上下文卡死哨兵；`/ea-prune` 基于 `EpochAnchor` 纪元契约与 `verifyPruneInvariants` 活跃尾硬不变量实现视图级无损剪枝，固定水位线保 KV-Cache 命中。
4. **效能观测台与 HUD（Observatory + HUD）** — 终端底部单调 `rev` 对账 HUD；`/ea-dashboard` 提供北极星 KPI（`Steps/Turn`、`Tools/Step`、单工具碎步率、写步均出/P90、`RawIn/1kOut`、Cache%）、5 类执行步态堆叠图、按天/6小时双粒度走势、运行态雷达色带与单文件 HTML 报告导出。

## 实测数据

- **真实日常会话**：并行批密度由 `1.50` 提升至 `6.25 tools/step`（**+316.7%**）；平台重构会话触发一次 `micro-patching` 尾部熔断后，下一轮立即拉起 **9 个并行 `write`**，KV Prompt Cache 命中率 **88.5%**。
- **25 条真实会话离线回放（357 步）**：默认标定策略触发率由朴素阈值的 **84.87%** 压降至 **19.61%**。

## CLI 与对话内控制

安装脚本只安装插件。若没有独立 CLI，可将下列命令中的 `effective-agents` 替换为 `npx github:aigotowork/effective-agents`，或在仓库根目录使用 `node bin/effective-agents.mjs`。

```sh
effective-agents status     # 查看安装状态与本地遥测摘要
effective-agents doctor     # 环境与权限一键诊断
effective-agents observe    # 分析 ~/.local/share/opencode/effective-agents.jsonl
effective-agents replay --compare
effective-agents dashboard  # 启动本地 Telemetry Observatory 面板（默认 4174）
effective-agents uninstall
```

在 OpenCode 对话中随时输入：

- `/ea [#目标 ...]` — 查看当前模式、节奏、计数与工作流状态（支持 `#1`、`#all` 查询子 Agent）
- `/ea-agents` — 查看当前会话下的子 Agent 列表与 `#编号` / `#别名`
- `/ea-send #1 [#2|#all|#running] <指导>` — 向运行中或空闲子 Agent 发送 `steer` 指导（不消耗主 Agent 推理轮次）
- `/ea-prune [all | N | off]` — 纪元级无损剪枝历史工具输出（默认保留近 1 轮，`off` 恢复全量视图）
- `/ea-sprint [#目标] [任务]` — 开启单 Agent 10 步高密度冲刺
- `/ea-team` — 开启 8 轮主从并发冲刺（主控锁定契约，直属子 Agent 在互斥范围内独立冲刺）
- `/ea-standard [#目标]` — 切回默认日常模式
- `/ea-flow <目标>` — 默认由 Agent 在本会话自主推进，按需选 `--manual` 或 `--gates`；见[设计原则](docs/METHODOLOGY.md)
- `/ea-hud [on|off|status]` — 终端底部实时统计（单调 `rev` 对账 + 15 秒断流恢复），点击或按 `Ctrl+Shift+E`（`/ea-trace`）查看明细
- `/ea-dashboard [status|stop|--port 4174]` — 启动局域网效能观测台并导出离线 HTML 报告
- `/ea-next [补充指令]` / `/ea-flow mode <gates|auto|manual>` / `/ea-audit <p0> <p1>` / `/ea-spike <假设> | <胜出指标>` / `/ea-flow stop`
- `/ea-mode [#目标] shadow` / `enforce` / `off` / `on` / `reset` — 当前或指定子会话开关与观测

## 开源协议

[MIT](LICENSE) © 2026 aigotowork
