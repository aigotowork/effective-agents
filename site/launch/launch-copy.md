# Effective Agents — Launch Copy Pack

## One-Liner

- **EN**: Stop micro-stepping. Effective Agents is a zero-dependency OpenCode V2 plugin that compresses fragmented coding agent turns into high-density parallel batches without breaking KV Prompt Cache.
- **ZH**: 停止挤牙膏式单步试探。Effective Agents 是一款零依赖的 OpenCode V2 插件，通过静态执行基线、4 类运行时反模式分类器与尾部无损熔断，把碎片化微步压缩为高密度并行批次交付。

## One-Line Install

```sh
curl -fsSL [https://effective-agents.aigotowork.work/install.sh](https://effective-agents.aigotowork.work/install.sh) | sh
```

## X / Twitter Thread (EN)

1. Coding agents rarely waste turns because they lack intelligence. They waste turns because they fall into two loops: reading one file at a time, and patching around the same failing error.
2. We built **Effective Agents** for OpenCode V2 — a zero-dependency 3-layer execution governor:
   - Static baseline pinned in `event.system` (100% KV-cached)
   - Runtime classifier for 4 anti-patterns (`serial-exploration`, `micro-patching`, `retry-loop`, `stalled-drift`)
   - Ephemeral `messages-tail` circuit breakers (never mutates system prefix or session history)
3. Real numbers:
   - Parallel batch density: `1.50 → 6.25 tools/step` (**+316%**)
   - 25-session replay trigger rate: `84.87% → 19.61%`
   - KV Prompt Cache hit rate after tail intervention: **88.5%**
4. Install in one command:
   `curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh`
   Site: https://effective-agents.aigotowork.work/
   Repo: https://github.com/aigotowork/effective-agents

## 中文社区宣发（掘金 / V2EX / 即刻）

**标题**：做了个 OpenCode V2 效率守卫插件 Effective Agents：把编码 Agent 并行批密度从 1.50 拉到 6.25 tools/step（+316%），KV Cache 命中率保持 88.5%

用编码 Agent 做中大型改动时，最烧 Token 和时间的往往不是模型笨，而是两种病态习惯：
1. **挤牙膏式微步**：读一个文件、改两行、跑一次检查、循环十轮；
2. **反复打补丁死循环**：测试一直挂，Agent 围着报错表象连打补丁，不退一步审视领域模型。

直接按 `< 2k Token` 报警在 25 条真实历史会话回放里误报率高达 **84.87%**，还会击穿 KV Prompt Cache。

所以我们做了 **Effective Agents**（MIT 开源，零外部依赖）：
- **静态执行基线**：固定在 `event.system` 吃满前缀缓存；
- **运行时分类器**：豁免 `>= 3` 并行批处理、识别隐式 shell 非零退出码，把误报率压到 **19.61%**；
- **尾部无损熔断**：只在命中 4 类反模式时在 `messages` 尾部追加 80–150 token 的 `<system-reminder>`，实测触发后下一轮直接拉起 **9 个并行 write**，KV Cache 命中率 **88.5%**。

一行安装：
```sh
curl -fsSL [https://effective-agents.aigotowork.work/install.sh](https://effective-agents.aigotowork.work/install.sh) | sh
```

官网与交互演示：https://effective-agents.aigotowork.work/
GitHub：https://github.com/aigotowork/effective-agents
