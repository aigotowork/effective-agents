# Effective Agents

让编码 Agent 停止挤牙膏，以高密度批次交付。

**Effective Agents** 是一个零外部依赖的 OpenCode V2 服务端插件：通过 **事前静态基线 + 事中 4 类反模式分类 + KV Cache 友好的尾部熔断** 三层闭环，消除碎片化短步试探与重复打补丁循环，并内置 Shadow 观测、历史会话回放与四臂 LLM 评测体系。

[官网](https://effective-agents.aigotowork.work/) · [安装文档](https://effective-agents.aigotowork.work/docs/) · [品牌套件](https://effective-agents.aigotowork.work/brand/) · [方法论与架构](docs/METHODOLOGY.md) · [English](README.md)

## 三层闭环架构

1. **静态执行基线（`prompts/<lang>/baseline.md`）** — 固定挂载在 `event.system` 前缀，100% 吃满 KV Cache。从第 1 步建立执行纪律：小改动 1~2 步直达；中大型任务采用三段式批处理（并行读全上下文 → 规划未来 10 步并压缩为 1~2 批次写入 → 单条脚本验证）；面向领域模型与契约设计，禁止打补丁。
2. **运行时反模式分类器（`src/domain/`）** — 综合 `output`、`input_delta`、并行工具数（`>= 3` 直接豁免）、`session.tool.success` 隐性非零退出、完整 shell 命令 SHA-1 哈希与同级冷却（仅 L1→L2 严格升级穿透冷却），将低效精准归类为 4 种反模式：`serial-exploration`、`micro-patching`、`retry-loop`、`stalled-drift`。
3. **靶向尾部熔断（`prompts/<lang>/<pattern>.md`）** — 默认以 `<system-reminder>` 追加到出站 `event.messages` 末尾（`messages-tail`），不击穿系统前缀缓存，不污染持久化历史；每条模板自带反注水、反过度工程与可退出止损护栏。

## 实测数据

- **真实日常会话**：安装前基线批密度 **1.50 tools/step**（批量步占比 10.2%）；安装后重构会话批密度升至 **6.25 tools/step（+316%）**；一次 `micro-patching` 干预后，下一轮直接从 1 次 `shell`（36 tok）跃升为 **9 个并行 `write`（23,586 tok，KV Cache 命中 88.5%）**，干预改善率 100%。
- **25 条真实历史会话回放**（`npm run eval:compare`）：误报率从初版朴素规则 **84.87%** 压降至当前默认 **19.61%**。
- **T1~T4 四臂 LLM 基准**（`npm run eval:ab`）：多文件重构任务 `full` 组步数减少 **25%**（8→6）、批密度提升 **77%**（1.13→2.00）、Cache 命中率 **86.8%**。

## 快速安装

```bash
git clone [https://github.com/aigotowork/effective-agents.git](https://github.com/aigotowork/effective-agents.git)
cd effective-agents
npm run install:opencode
```

对话内支持 `/effective-agents [status|shadow|enforce|on|off|reset]` 实时控制；运行 `npm run eval:observe` 查看实时 JSONL 遥测与干预改善率。

## 开源协议

[MIT](LICENSE) © 2026 aigotowork
