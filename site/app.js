(() => {
  const root = document.documentElement;
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ── Theme Toggle ────────────────────────────────────────────────────
  const themeToggle = document.getElementById("theme-toggle");
  function setTheme(next) {
    root.setAttribute("data-theme", next);
    try {
      localStorage.setItem("ea-site-theme", next);
    } catch {}
  }
  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      const curr = root.getAttribute("data-theme") === "light" ? "light" : "dark";
      setTheme(curr === "dark" ? "light" : "dark");
    });
  }

  // ── Scroll Progress Beam ────────────────────────────────────────────
  const scrollBeam = document.getElementById("scroll-beam");
  if (scrollBeam) {
    let ticking = false;
    const updateBeam = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      scrollBeam.style.transform = `scaleX(${ratio})`;
      ticking = false;
    };
    window.addEventListener(
      "scroll",
      () => {
        if (!ticking) {
          ticking = true;
          requestAnimationFrame(updateBeam);
        }
      },
      { passive: true },
    );
    updateBeam();
  }

  // ── Subtle Spotlight on Interactive Panels ──────────────────────────
  if (!reducedMotion) {
    document.querySelectorAll(".has-spotlight").forEach((panel) => {
      panel.addEventListener("pointermove", (e) => {
        const rect = panel.getBoundingClientRect();
        panel.style.setProperty("--mx", `${e.clientX - rect.left}px`);
        panel.style.setProperty("--my", `${e.clientY - rect.top}px`);
      });
    });
  }

  // ── Install Switcher & Copy ─────────────────────────────────────────
  const INSTALL_CMDS = {
    curl: "curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh",
    npx: "npx github:aigotowork/effective-agents install",
    project: "curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh -s -- --project",
  };

  const installCode = document.getElementById("install-code");
  const installCopy = document.getElementById("install-copy");
  const ctaCopy = document.getElementById("cta-copy");
  const installTabs = Array.from(document.querySelectorAll(".install-tab"));
  let activeInstall = "curl";

  installTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      activeInstall = tab.dataset.install || "curl";
      installTabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
      if (installCode) installCode.textContent = INSTALL_CMDS[activeInstall];
      if (installCopy) {
        installCopy.textContent = "复制命令";
        installCopy.classList.remove("copied");
      }
    });
  });

  async function copyCommand(btn, defaultLabel) {
    try {
      await navigator.clipboard.writeText(INSTALL_CMDS[activeInstall]);
      btn.textContent = "已复制";
      btn.classList.add("copied");
      setTimeout(() => {
        btn.textContent = defaultLabel;
        btn.classList.remove("copied");
      }, 1500);
    } catch {
      btn.textContent = "请手动复制";
    }
  }

  if (installCopy) installCopy.addEventListener("click", () => copyCommand(installCopy, "复制命令"));
  if (ctaCopy) ctaCopy.addEventListener("click", () => copyCommand(ctaCopy, "复制安装命令"));

  // ── Side-by-Side Before / After Execution Comparison ────────────────
  const SCENARIOS = {
    refactor: {
      beforeBadge: "8–10 轮零散往返",
      beforeSummary: "上下文反复重传，改漏关联依赖",
      beforeKv: "KV 77.1%",
      beforeSteps: [
        { idx: "R01", desc: "单独读取 routes.ts", pill: "1 read", tone: "" },
        { idx: "R02", desc: "单独读取 controller.ts", pill: "1 read", tone: "" },
        { idx: "R03", desc: "修改 2 行后立即跑测试", pill: "1 edit + fail", tone: "is-amber", warn: true },
        { idx: "R04", desc: "发现漏改 schema，再读 1 个文件", pill: "1 read", tone: "" },
        { idx: "R05", desc: "继续逐个文件修补，拉长到 10 轮", pill: "micro-stepping", tone: "is-amber", warn: true },
      ],
      afterBadge: "4 轮并行收敛",
      afterSummary: "0 次中途打断，一次验证通过",
      afterKv: "KV 88.5%",
      afterSteps: [
        { idx: "S01", desc: "一次性并行读取 7 个关联源码", pill: "7 parallel reads", tone: "is-emerald", hl: true },
        { idx: "S02", desc: "补齐 7 份类型与测试上下文", pill: "7 parallel reads", tone: "is-emerald" },
        { idx: "S03", desc: "推演依赖后批量改写 13 处文件", pill: "13 parallel writes", tone: "is-cyan", hl: true },
        { idx: "S04", desc: "补齐收尾改动并单条脚本全量验证", pill: "verify pass", tone: "is-emerald", hl: true },
      ],
    },
    loop: {
      beforeBadge: "连续 5 轮报错空转",
      beforeSummary: "在错误假设上反复打补丁，耗干额度",
      beforeKv: "KV 74.2%",
      beforeSteps: [
        { idx: "R01", desc: "修改第 42 行逻辑并运行测试", pill: "exit 1", tone: "is-amber", warn: true },
        { idx: "R02", desc: "加条件特判再次尝试", pill: "exit 1", tone: "is-amber", warn: true },
        { idx: "R03", desc: "调整局部写法仍触发同一错误", pill: "exit 1", tone: "is-amber", warn: true },
        { idx: "R04", desc: "回滚部分代码继续试错", pill: "retry loop", tone: "is-amber", warn: true },
      ],
      afterBadge: "第 2 次失败即止损",
      afterSummary: "L2 熔断切回契约审查，下一轮修复通过",
      afterKv: "KV 88.5%",
      afterSteps: [
        { idx: "S01", desc: "修改实现并运行测试失败", pill: "exit 1", tone: "" },
        { idx: "S02", desc: "同类命令二次报错 → 触发 L2 熔断", pill: "L2 breaker", tone: "is-amber", warn: true },
        { idx: "S03", desc: "停止打补丁，重审接口契约并 9 处并行重写", pill: "9 parallel writes", tone: "is-cyan", hl: true },
        { idx: "S04", desc: "单条验证脚本全部通过", pill: "verify pass", tone: "is-emerald", hl: true },
      ],
    },
  };

  const beforeBadge = document.getElementById("before-badge");
  const beforeSummary = document.getElementById("before-summary");
  const beforeKv = document.getElementById("before-kv");
  const beforeStepsEl = document.getElementById("before-steps");
  const afterBadge = document.getElementById("after-badge");
  const afterSummary = document.getElementById("after-summary");
  const afterKv = document.getElementById("after-kv");
  const afterStepsEl = document.getElementById("after-steps");
  const scenarioBtns = Array.from(document.querySelectorAll(".scenario-btn"));
  const replayBtn = document.getElementById("replay-btn");

  let activeScenario = "refactor";
  let replayTimer = null;

  function renderStepList(el, steps, revealCount) {
    if (!el) return;
    el.innerHTML = steps
      .map((s, idx) => {
        const pending = idx >= revealCount ? " is-pending" : "";
        const extra = idx < revealCount ? (s.warn ? " is-warn-step" : s.hl ? " is-highlight" : "") : "";
        return `<div class="trace-step${pending}${extra}"><span class="trace-idx">${s.idx}</span><span class="trace-desc">${s.desc}</span><span class="trace-pill ${s.tone}">${s.pill}</span></div>`;
      })
      .join("");
  }

  function renderComparison(revealCount = Infinity) {
    const data = SCENARIOS[activeScenario];
    if (!data) return;
    if (beforeBadge) beforeBadge.textContent = data.beforeBadge;
    if (beforeSummary) beforeSummary.textContent = data.beforeSummary;
    if (beforeKv) beforeKv.textContent = data.beforeKv;
    if (afterBadge) afterBadge.textContent = data.afterBadge;
    if (afterSummary) afterSummary.textContent = data.afterSummary;
    if (afterKv) afterKv.textContent = data.afterKv;
    renderStepList(beforeStepsEl, data.beforeSteps, revealCount);
    renderStepList(afterStepsEl, data.afterSteps, revealCount);
  }

  function playComparison() {
    if (replayTimer) clearInterval(replayTimer);
    const data = SCENARIOS[activeScenario];
    const maxLen = Math.max(data.beforeSteps.length, data.afterSteps.length);
    if (reducedMotion) {
      renderComparison(Infinity);
      return;
    }
    let step = 1;
    renderComparison(step);
    replayTimer = setInterval(() => {
      step += 1;
      if (step > maxLen) {
        clearInterval(replayTimer);
        replayTimer = null;
        renderComparison(Infinity);
        return;
      }
      renderComparison(step);
    }, 360);
  }

  scenarioBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeScenario = btn.dataset.scenario === "loop" ? "loop" : "refactor";
      scenarioBtns.forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      playComparison();
    });
  });

  if (replayBtn) replayBtn.addEventListener("click", () => playComparison());
  if (beforeStepsEl) renderComparison(Infinity);

  // ── Three-Layer Contract Tabs ───────────────────────────────────────
  const PIPELINE_STAGES = {
    baseline: {
      kvs: [
        ["挂载点", "ctx.session.hook('context') → event.system"],
        ["缓存特性", "跨轮次完全静态，KV Prompt Cache 零击穿"],
        ["模板路径", "prompts/zh-CN/baseline.md · prompts/en/baseline.md"],
        ["实测表现", "架构重构会话 0 干预即达到 6.25 工具/步"],
      ],
      code: `# Effective Execution Baseline (event.system)
1. 小改动、简单问答或收尾验证：1–2 步直接完成，不过度设计。
2. 以「批（Batch）」为单位规划并执行（批量读、批量写、批量执行）：
   - 一次性并行读取全部相关上下文
   - 推演未来约 10 步依赖，压缩为 1–2 批并行写入
3. 复杂批次用落盘脚本编排（Python / Node.js / bash）：
   - 按步骤封装方法并串联，先写入脚本文件再执行，出错定点修正重跑
4. 代码质量原则：面向对象与领域边界清晰；高复用优先成熟开源库不造轮子；优雅封装、拒绝啰嗦与低价值代码；同一报错修 2 次未收敛即停手审查根因。`,
    },
    classifier: {
      kvs: [
        ["监听事件", "session.step.ended / session.tool.success / failed"],
        ["并行豁免", "单步并行调用 >= 3 个工具直接放行"],
        ["隐式失败", "解析 shell 输出中的非零退出码与测试失败"],
        ["防碰撞哈希", "对完整 shell 命令做 SHA-1 哈希，避免误判"],
      ],
      code: `// src/domain/EfficiencyPolicy.js
if (metrics.toolCount >= config.batchToolThreshold) {
  return { level: 0, pattern: "none", batched: true };
}
if (state.repeatedFailureStreak >= config.repeatedFailureThreshold) {
  return { level: 2, pattern: "retry-loop" };
}
if (lowEfficiency && streak >= config.consecutiveThreshold) {
  return { level: 1, pattern: metrics.readOnly ? "serial-exploration" : "micro-patching" };
}`,
    },
    breaker: {
      kvs: [
        ["注入位置", "event.messages[tail]（仅当次出站请求末尾）"],
        ["指令预算", "80–150 token 短指令，内置反注水护栏"],
        ["历史洁净", "不写入磁盘，不污染 OpenCode 会话记录"],
        ["冷却机制", "L1 触发后冷却 2 步，仅 L2 升级允许穿透"],
      ],
      code: `// src/domain/InterventionComposer.js
// 不改写 event.system 前缀，完整保住 KV Prompt Cache
event.messages.push({
  role: "user",
  content: "<system-reminder>\n" + directive + "\n</system-reminder>",
});`,
    },
  };

  const pipeBtns = Array.from(document.querySelectorAll(".pipe-stage"));
  const pipeKvList = document.getElementById("pipe-kv-list");
  const pipeCode = document.getElementById("pipe-code");

  function renderPipe(key) {
    const stage = PIPELINE_STAGES[key];
    if (!stage || !pipeKvList || !pipeCode) return;
    pipeKvList.innerHTML = stage.kvs
      .map(([k, v]) => `<div class="pipe-kv"><span>${k}</span><strong>${v}</strong></div>`)
      .join("");
    pipeCode.textContent = stage.code;
  }

  pipeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      pipeBtns.forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      renderPipe(btn.dataset.stage);
    });
  });
  if (pipeBtns.length) renderPipe("baseline");

  // ── Anti-Pattern Inspector ──────────────────────────────────────────
  const PATTERNS = {
    "serial-exploration": {
      id: "serial-exploration",
      level: "L1 · 批量重规划",
      rule: "触发条件：连续 2 步低吞吐（output < 2000 且 input 增量 < 2000），且仅执行了零散的只读搜索或单文件读取。",
      payload: `<system-reminder>
[Effective Agents · L1 serial-exploration]
检测到连续低密度只读探查。下一轮请一次性并行读取所有相关上下文文件，
完成推演后直接进入批量实现阶段，禁止逐文件单步试探或凑字数解释。
</system-reminder>`,
    },
    "micro-patching": {
      id: "micro-patching",
      level: "L1 · 批量重规划",
      rule: "触发条件：连续 2 步低吞吐且零散交替调用 edit / write / shell。实测触发后，下一轮直接收敛为 9 处并行写入。",
      payload: `<system-reminder>
[Effective Agents · L1 micro-patching]
检测到碎片化读写微调。请暂停零散补丁，推演未来 ~10 步的完整改动与依赖，
压缩为 1–2 个高密度并行写入批次，最后用单条脚本统一验证。
</system-reminder>`,
    },
    "retry-loop": {
      id: "retry-loop",
      level: "L2 · 架构止损审查",
      rule: "触发条件：同一命令哈希或同一目标连续失败 >= 2 次，或反复改动同一文件 >= 3 次仍未通过（不受 2k Token 豁免）。",
      payload: `<system-reminder>
[Effective Agents · L2 retry-loop]
检测到重复打补丁死循环。立即停止继续局部修补，重新审视领域模型、
接口契约与前置假设；若架构级排查仍冲突，直接向用户汇报方案权衡。
</system-reminder>`,
    },
    "stalled-drift": {
      id: "stalled-drift",
      level: "L2 · 架构止损审查",
      rule: "触发条件：连续 4 步以上低效漂移，且冷却窗口内未出现并行批处理或收敛信号，强制升级为 L2 止损。",
      payload: `<system-reminder>
[Effective Agents · L2 stalled-drift]
会话已连续多轮未能收敛。请立即停止发散探索，列出当前阻塞假设与最小可验证
收敛路径，在下一轮直接完成核心交付或向用户确认范围边界。
</system-reminder>`,
    },
  };

  const patternRows = Array.from(document.querySelectorAll(".pattern-row"));
  const consoleId = document.getElementById("console-id");
  const consoleLevel = document.getElementById("console-level");
  const consoleRule = document.getElementById("console-rule");
  const consolePayload = document.getElementById("console-payload");

  function renderPattern(key) {
    const data = PATTERNS[key];
    if (!data || !consoleId) return;
    consoleId.textContent = data.id;
    consoleLevel.textContent = data.level;
    consoleRule.textContent = data.rule;
    consolePayload.textContent = data.payload;
  }

  patternRows.forEach((row) => {
    row.addEventListener("click", () => {
      patternRows.forEach((r) => r.setAttribute("aria-selected", String(r === row)));
      renderPattern(row.dataset.pattern);
    });
  });
  if (patternRows.length) renderPattern("serial-exploration");

  // ── CLI Showcase Tabs ───────────────────────────────────────────────
  const CLI_SNIPPETS = {
    install: `$ curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh

  EFFECTIVE AGENTS · OPENCODE V2 INSTALLER
  ────────────────────────────────────────
  Fetching aigotowork/effective-agents (main)...
  [effective-agents] Installed to ~/.config/opencode/plugins/effective-agents
  OpenCode 会自动监测插件目录并热加载，无需重启。`,
    doctor: `$ npx github:aigotowork/effective-agents doctor

EFFECTIVE AGENTS DOCTOR v0.6.0
  [PASS] Node.js runtime       v24.21.0 (requires >=20)
  [PASS] Plugin entrypoint     ~/.config/opencode/plugins/effective-agents/src/server.js
  [PASS] Prompt templates      zh-CN + en present
  [PASS] OpenCode CLI          /usr/local/bin/opencode
  [PASS] Telemetry directory   ~/.local/share/opencode

All checks passed. Use /effective-agents status inside OpenCode.`,
    slash: `> /effective-agents status
[effective-agents] mode=enforce | baseline=on | guard=on | target=messages-tail
thresholds: out<2000 & inDelta<2000 | batchExempt>=3 | cooldown=2
session: streak=0 | cooldownRemaining=0 | patterns={serial:0, micro:1, retry:0, drift:0}

> /effective-agents shadow   # 仅记录遥测数据，不注入任何指令
> /effective-agents enforce  # 开启完整三层治理`,
  };

  const cliTabs = Array.from(document.querySelectorAll(".cli-tab"));
  const cliOutput = document.getElementById("cli-output");

  cliTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      cliTabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
      if (cliOutput) cliOutput.textContent = CLI_SNIPPETS[tab.dataset.cli] || "";
    });
  });
  if (cliOutput) cliOutput.textContent = CLI_SNIPPETS.install;
})();
