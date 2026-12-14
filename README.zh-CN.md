# Effective Agents

停止挤牙膏式单步试探，让编码 Agent 以高密度并行批次交付。

**Effective Agents** 是一款零依赖的 OpenCode V2 服务端插件，通过静态执行基线、4 类运行时反模式分类器与 KV Cache 友好的尾部熔断，根治碎片化探查与重复打补丁死循环，且不污染持久化会话历史。

[官网](https://effective-agents.aigotowork.work/) · [安装文档](https://effective-agents.aigotowork.work/docs/) · [品牌规范](https://effective-agents.aigotowork.work/brand/) · [设计系统](DESIGN.md) · [方法论](docs/METHODOLOGY.md) · [English](README.md)

## 一行安装

要求 Node.js 20+ 与 OpenCode V2：

```sh
curl -fsSL [https://effective-agents.aigotowork.work/install.sh](https://effective-agents.aigotowork.work/install.sh) | sh
```

或通过 `npx` 直接安装（无需手动 `git clone`）：

```sh
npx github:aigotowork/effective-agents install
```

仅安装到当前项目：

```sh
curl -fsSL [https://effective-agents.aigotowork.work/install.sh](https://effective-agents.aigotowork.work/install.sh) | sh -s -- --project
```

## 实测数据

- **真实日常会话**：并行批密度由 `1.50` 提升至 `6.25 tools/step`（**+316%**）；平台重构会话触发一次 `micro-patching` 尾部熔断后，下一轮立即拉起 **9 个并行 `write`**，KV Prompt Cache 命中率 **88.5%**。
- **25 条真实会话离线回放（357 步）**：默认标定策略触发率由朴素阈值的 **84.87%** 压降至 **19.61%**。

## CLI 与对话内控制

```sh
effective-agents status     # 查看安装状态与本地遥测摘要
effective-agents doctor     # 环境与权限一键诊断
effective-agents observe    # 分析 ~/.local/share/opencode/effective-agents.jsonl
effective-agents replay --compare
effective-agents uninstall
```

在 OpenCode 对话中随时输入：

- `/effective-agents status` — 查看模式、阈值、连击、冷却与反模式分布
- `/effective-agents shadow` — 只记录 JSONL 遥测，不注入任何指令
- `/effective-agents enforce` — 开启完整三层治理
- `/effective-agents off` / `on` / `reset` — 临时开关或清零计数

## 开源协议

[MIT](LICENSE) © 2026 aigotowork
