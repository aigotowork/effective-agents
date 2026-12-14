# Effective Agents — Launch & Promotional Kit

- **Website**: https://effective-agents.aigotowork.work/
- **Repository**: https://github.com/aigotowork/effective-agents
- **Brand Kit**: https://effective-agents.aigotowork.work/brand/
- **Docs**: https://effective-agents.aigotowork.work/docs/

## One-Liner

- **ZH**: Effective Agents：OpenCode V2 效率守卫插件——用静态基线 + 4 类反模式分类 + KV Cache 友好的尾部熔断，让编码 Agent 停止挤牙膏、告别重复打补丁。
- **EN**: Effective Agents: an OpenCode V2 efficiency guard plugin that eliminates fragmented micro-stepping and patch-retry loops with a static execution baseline, 4 anti-pattern classifiers, and KV-cache-safe tail circuit breakers.

## X / Twitter Thread Draft

1/ Coding agents waste half their turns reading 1 file at a time, tweaking 3 lines, and patching the same failing error in circles.

We built **Effective Agents** — a zero-dependency OpenCode V2 plugin that stops micro-stepping without breaking your KV prompt cache.

https://effective-agents.aigotowork.work/

2/ Naive "< 2k tokens = nag the model" rules fail badly in practice (87.7% false-positive rate on real sessions, especially with terse/caveman styles).

Effective Agents uses a 3-layer loop:
• Static system baseline (100% KV-cached)
• Runtime classifier for 4 anti-patterns (`serial-exploration`, `micro-patching`, `retry-loop`, `stalled-drift`)
• Targeted `<system-reminder>` injected at `messages-tail` (preserving 88.5% KV cache hit rate)

3/ Real numbers from local OpenCode sessions & 4-arm A/B benchmarks:
• Batching density: 1.50 → 6.25 tools/step (+316%)
• False-positive rate on 25 real sessions: 84.87% → 19.61%
• Multi-file refactor steps: -25% (8 → 6)

MIT licensed, zero runtime deps, includes offline replay + live telemetry observer:
https://github.com/aigotowork/effective-agents

## Chinese Community Post (掘金 / V2EX / 即刻 / 公众号)

**标题**：做了一个 OpenCode V2 插件 Effective Agents：实测把 Agent 并行批密度提升 316%，且不击穿 KV Cache

**正文要点**：
- 痛点：AI 编程助手经常陷入“读一个文件 → 改两行 → 跑一次测试 → 报错继续打补丁”的低效循环。
- 避坑实测：回放 25 条真实会话发现，单纯按 `< 2k token` 报警误报率高达 84.87%，且向 `system` 动态塞提示会击穿 KV 缓存。
- 解决方案：三层闭环（静态基线 + 4 类反模式分类器 + `messages-tail` 尾部靶向熔断），覆盖 `shell` 隐性非零退出、命令哈希防碰撞、多项目 location 隔离。
- 真实数据：真实开发会话批密度从 `1.50` 升至 `6.25 tools/step`，单次 `micro-patching` 干预后下一轮直接转为 9 个并行 `write`（Cache 命中 88.5%）。
- 开源地址：https://github.com/aigotowork/effective-agents ｜ 官网：https://effective-agents.aigotowork.work/
