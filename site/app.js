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
    window.dispatchEvent(new CustomEvent("ea-theme-change", { detail: next }));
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

  // ── Spotlight Pointer Glow on Cards ─────────────────────────────────
  if (!reducedMotion) {
    document.querySelectorAll(".spotlight-card").forEach((card) => {
      card.addEventListener("pointermove", (e) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
        card.style.setProperty("--my", `${e.clientY - rect.top}px`);
      });
    });
  }

  // ── Scroll Lift (never hides content; subtle lift on enter) ─────────
  const revealEls = Array.from(document.querySelectorAll(".reveal"));
  if (!reducedMotion && "IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.remove("is-lift");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.05 },
    );
    revealEls.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.95) {
        el.classList.add("is-lift");
        io.observe(el);
      }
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
      btn.textContent = "已复制 ✓";
      btn.classList.add("copied");
      setTimeout(() => {
        btn.textContent = defaultLabel;
        btn.classList.remove("copied");
      }, 1600);
    } catch {
      btn.textContent = "请手动复制";
    }
  }

  if (installCopy) {
    installCopy.addEventListener("click", () => copyCommand(installCopy, "复制命令"));
  }
  if (ctaCopy) {
    ctaCopy.addEventListener("click", () => copyCommand(ctaCopy, "复制一键安装命令"));
  }

  // ── Live Execution Replay Theater ───────────────────────────────────
  const SCENARIOS = {
    refactor: {
      governed: {
        densityText: "6.25 工具/步 · 75% 批处理",
        densityWarn: false,
        metaText: "4 步完成 · 峰值 23.6k out",
        kv: "88.5%",
        breaker: "一次收敛",
        verdict: "<strong>结果：</strong>0 次中途打断，Agent 自发合并为「批量读 → 批量写 → 单条脚本验证」，比对照组少跑一半轮次。",
        rows: [
          { step: "S01", reads: 7, writes: 0, breaks: 0, tag: "并行读 7 文件" },
          { step: "S02", reads: 7, writes: 0, breaks: 0, tag: "补齐 7 份依赖" },
          { step: "S03", reads: 1, writes: 13, breaks: 0, tag: "批量写 13 处" },
          { step: "S04", reads: 0, writes: 15, breaks: 1, tag: "收尾 + 一次验过" },
        ],
        curveA: [14, 34, 72, 92, 98],
        curveB: [82, 85, 87, 88, 88.5],
      },
      unfiltered: {
        densityText: "1.50 工具/步 · 10.2% 批处理",
        densityWarn: true,
        metaText: "10+ 轮挤牙膏 · 上下文反复重传",
        kv: "77.1%",
        breaker: "无人拦截",
        verdict: "<strong>问题：</strong>每次只读 1 个文件、改 1 处代码，每轮重传完整上下文，耗时翻倍且容易改漏关联文件。",
        rows: [
          { step: "S01", reads: 1, writes: 0, breaks: 0, tag: "只读 1 个文件" },
          { step: "S02", reads: 1, writes: 0, breaks: 0, tag: "再读 1 个文件" },
          { step: "S03", reads: 0, writes: 1, breaks: 1, tag: "改两行就试跑" },
          { step: "S04", reads: 1, writes: 1, breaks: 1, tag: "漏改依赖报错" },
          { step: "S05", reads: 0, writes: 1, breaks: 1, tag: "继续打小补丁" },
        ],
        curveA: [12, 16, 18, 15, 21],
        curveB: [80, 78, 76, 77, 77.1],
      },
    },
    loop: {
      governed: {
        densityText: "第 2 次失败即触发 L2 熔断",
        densityWarn: false,
        metaText: "跳出死循环 · 下一轮 9 处并行重写",
        kv: "88.5%",
        breaker: "L2 熔断收敛",
        verdict: "<strong>结果：</strong>连续两次同类报错立即踩刹车，强制审视接口契约而非继续打补丁，下一轮一次性修复通过。",
        rows: [
          { step: "S01", reads: 2, writes: 1, breaks: 1, tag: "首次测试失败" },
          { step: "S02", reads: 0, writes: 1, breaks: 2, tag: "二次失败 · 熔断" },
          { step: "S03", reads: 5, writes: 9, breaks: 0, tag: "重审契约 · 9 写" },
          { step: "S04", reads: 1, writes: 0, breaks: 1, tag: "全套单测绿灯" },
        ],
        curveA: [18, 22, 86, 95, 96],
        curveB: [86, 87, 88, 88.5, 88.5],
      },
      unfiltered: {
        densityText: "连续 5 轮死磕同一处报错",
        densityWarn: true,
        metaText: "反复打补丁 · 额度持续空转",
        kv: "74.2%",
        breaker: "深陷死循环",
        verdict: "<strong>问题：</strong>即使每轮写了超过 2000 字，Agent 仍在错误假设上反复修补，直到你手动按 Ctrl+C 打断。",
        rows: [
          { step: "S01", reads: 1, writes: 1, breaks: 1, tag: "改 42 行 · 报错" },
          { step: "S02", reads: 0, writes: 1, breaks: 2, tag: "加补丁 · 再报错" },
          { step: "S03", reads: 0, writes: 1, breaks: 2, tag: "换写法 · 仍报错" },
          { step: "S04", reads: 1, writes: 1, breaks: 2, tag: "回滚重试 · 失败" },
          { step: "S05", reads: 0, writes: 1, breaks: 3, tag: "彻底卡死空转" },
        ],
        curveA: [20, 18, 16, 14, 12],
        curveB: [82, 79, 77, 75, 74.2],
      },
    },
  };

  const ledMatrix = document.getElementById("led-matrix");
  const wbDensity = document.getElementById("wb-density");
  const wbMeta = document.getElementById("wb-throughput-meta");
  const meterKv = document.getElementById("meter-kv");
  const meterBreaker = document.getElementById("meter-breaker");
  const verdictEl = document.getElementById("theater-verdict");
  const scenarioBtns = Array.from(document.querySelectorAll(".scenario-btn"));
  const modeBtns = Array.from(document.querySelectorAll(".mode-btn"));
  const replayBtn = document.getElementById("replay-btn");
  const chartCanvas = document.getElementById("throughput-canvas");

  let activeScenario = "refactor";
  let activeMode = "governed";
  let replayTimer = null;
  let activeStepIndex = -1;

  function currentData() {
    return SCENARIOS[activeScenario][activeMode];
  }

  function renderMatrix(revealCount = Infinity) {
    const data = currentData();
    if (!ledMatrix || !data) return;
    if (wbDensity) {
      wbDensity.textContent = data.densityText;
      wbDensity.classList.toggle("is-warn", data.densityWarn);
    }
    if (wbMeta) wbMeta.textContent = data.metaText;
    if (meterKv) meterKv.textContent = data.kv;
    if (meterBreaker) meterBreaker.textContent = data.breaker;
    if (verdictEl) {
      verdictEl.innerHTML = data.verdict;
      verdictEl.classList.toggle("is-warn", data.densityWarn);
    }

    ledMatrix.innerHTML = data.rows
      .map((row, idx) => {
        const visible = idx < revealCount;
        const isCurrent = idx === revealCount - 1 && revealCount <= data.rows.length;
        const cells = [];
        for (let i = 0; i < 16; i += 1) {
          let cls = "led-cell";
          if (visible) {
            if (i < row.reads) cls += " is-read";
            else if (i < row.reads + row.writes) cls += " is-write";
            else if (i < row.reads + row.writes + row.breaks) cls += " is-break";
          }
          cells.push(`<span class="${cls}"></span>`);
        }
        const rowCls = `led-row${isCurrent ? " is-active-step" : ""}${!visible ? " is-pending" : ""}`;
        return `<div class="${rowCls}"><span class="led-step">${row.step}</span><div class="led-cells">${cells.join("")}</div><span class="led-tag">${row.tag}</span></div>`;
      })
      .join("");
  }

  function drawChart(progress = 1) {
    if (!chartCanvas) return;
    const ctx = chartCanvas.getContext("2d");
    const rect = chartCanvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    chartCanvas.width = Math.max(1, Math.floor(rect.width * dpr));
    chartCanvas.height = Math.max(1, Math.floor(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const w = rect.width;
    const h = rect.height;
    const cs = getComputedStyle(root);
    const border = cs.getPropertyValue("--ea-border").trim() || "rgba(255,255,255,0.08)";
    const subtle = cs.getPropertyValue("--ea-ink-subtle").trim() || "#808b9b";
    const emerald = cs.getPropertyValue("--ea-emerald").trim() || "#22d399";
    const cyan = cs.getPropertyValue("--ea-cyan").trim() || "#6cb4ff";
    const amber = cs.getPropertyValue("--ea-amber").trim() || "#ff7a4d";

    ctx.clearRect(0, 0, w, h);
    const padL = 32;
    const padR = 12;
    const padT = 12;
    const padB = 20;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.font = "11px 'JetBrains Mono', monospace";
    ctx.fillStyle = subtle;
    for (let i = 0; i <= 2; i += 1) {
      const y = Math.round(padT + (plotH * i) / 2) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillText(`${100 - i * 50}%`, 0, y + 4);
    }

    const data = currentData();
    const primaryColor = activeMode === "governed" ? cyan : amber;
    const cacheColor = emerald;

    function plotCurve(vals, stroke, fillAlpha, dashed) {
      const pts = vals.map((v, i) => [
        padL + (plotW * i) / (vals.length - 1),
        padT + plotH * (1 - v / 100),
      ]);
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, 0, plotW * progress + 6, h);
      ctx.clip();

      ctx.beginPath();
      pts.forEach(([x, y], i) => {
        if (i === 0) ctx.moveTo(x, y);
        else {
          const [px, py] = pts[i - 1];
          const cx = (px + x) / 2;
          ctx.bezierCurveTo(cx, py, cx, y, x, y);
        }
      });
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.2;
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      if (fillAlpha > 0) {
        ctx.lineTo(pts[pts.length - 1][0], padT + plotH);
        ctx.lineTo(pts[0][0], padT + plotH);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        grad.addColorStop(0, stroke);
        grad.addColorStop(1, "transparent");
        ctx.globalAlpha = fillAlpha;
        ctx.fillStyle = grad;
        ctx.fill();
      }
      ctx.restore();
    }

    plotCurve(data.curveB, cacheColor, 0.08, true);
    plotCurve(data.curveA, primaryColor, 0.22, false);
  }

  function playTheater() {
    if (replayTimer) clearInterval(replayTimer);
    const total = currentData().rows.length;
    if (reducedMotion) {
      renderMatrix(Infinity);
      drawChart(1);
      return;
    }
    activeStepIndex = 1;
    renderMatrix(activeStepIndex);
    drawChart(activeStepIndex / total);
    replayTimer = setInterval(() => {
      activeStepIndex += 1;
      if (activeStepIndex > total) {
        clearInterval(replayTimer);
        replayTimer = null;
        renderMatrix(Infinity);
        drawChart(1);
        return;
      }
      renderMatrix(activeStepIndex);
      drawChart(activeStepIndex / total);
    }, 420);
  }

  scenarioBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeScenario = btn.dataset.scenario === "loop" ? "loop" : "refactor";
      scenarioBtns.forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      playTheater();
    });
  });

  modeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeMode = btn.dataset.mode === "unfiltered" ? "unfiltered" : "governed";
      modeBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      playTheater();
    });
  });

  if (replayBtn) {
    replayBtn.addEventListener("click", () => playTheater());
  }

  if (ledMatrix) {
    renderMatrix(Infinity);
    drawChart(1);
    window.addEventListener("resize", () => drawChart(1));
    window.addEventListener("ea-theme-change", () => drawChart(1));
  }

  // ── Three-Layer Pipeline Tabs ───────────────────────────────────────
  const PIPELINE_STAGES = {
    baseline: {
      kvs: [
        ["挂载时机", "ctx.session.hook('context') → event.system"],
        ["缓存影响", "100% 静态不变，KV Prompt Cache 零击穿"],
        ["模板位置", "prompts/zh-CN/baseline.md · prompts/en/baseline.md"],
        ["实测效果", "架构重构会话 0 干预即自发达到 6.25 工具/步"],
      ],
      code: `# 静态执行基线（固定在 event.system 前缀）
1. 按任务规模决策：小改动、简单问答或收尾验证，1–2 步直接搞定，绝不过度设计。
2. 中大型任务采用三段式批处理：
   - 先一次性并行读取全部相关文件
   - 推演未来约 10 步的依赖，压缩为 1–2 个批次并行写入
   - 用单条脚本完成构建与测试验证
3. 面向领域模型与接口契约解决问题，同一报错修 2 次未果立即停手查根因。`,
    },
    classifier: {
      kvs: [
        ["监听事件", "session.step.ended / session.tool.success / failed"],
        ["批量豁免", "单步并行调用 >= 3 个工具直接放行，绝不误伤高效率步"],
        ["隐式报错", "自动识别 shell 输出中的非零退出码，防止假成功"],
        ["防碰撞哈希", "对完整 shell 命令做 SHA-1 哈希，不同脚本绝不误判"],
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
        ["字数预算", "80–150 token 精炼短指令，内置反注水护栏"],
        ["历史洁净", "不写入磁盘，不污染 OpenCode 会话历史"],
        ["防唠叨冷却", "L1 触发后自动冷却 2 步，只有升级到 L2 才穿透"],
      ],
      code: `// src/domain/InterventionComposer.js
// 绝不改写 event.system 前缀，保住 88.5% KV Cache 命中率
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
      id: "病灶 01 · serial-exploration",
      level: "L1 · 批量重规划",
      rule: "触发条件：连续 2 步产出很低（output < 2000 且 input 增量 < 2000），并且每步只做了零散的只读搜索或单文件读取。",
      payload: `<system-reminder>
[Effective Agents · L1 serial-exploration]
检测到连续低密度只读探查。下一轮请一次性并行读取所有相关上下文文件，
完成推演后直接进入批量实现阶段，禁止逐文件单步试探或凑字数解释。
</system-reminder>`,
    },
    "micro-patching": {
      id: "病灶 02 · micro-patching",
      level: "L1 · 批量重规划",
      rule: "触发条件：连续 2 步低产出且零散交替调用 edit / write / shell。实测触发后，下一轮立刻转为 9 个并行写入。",
      payload: `<system-reminder>
[Effective Agents · L1 micro-patching]
检测到碎片化读写微调。请暂停零散补丁，推演未来 ~10 步的完整改动与依赖，
压缩为 1–2 个高密度并行写入批次，最后用单条脚本统一验证。
</system-reminder>`,
    },
    "retry-loop": {
      id: "病灶 03 · retry-loop",
      level: "L2 · 架构止损审查",
      rule: "触发条件：同一命令哈希或同一目标连续失败 >= 2 次，或反复改动同一文件 >= 3 次仍未通过（哪怕单步输出超过 2000 字也会果断拦截）。",
      payload: `<system-reminder>
[Effective Agents · L2 retry-loop]
检测到重复打补丁死循环。立即停止继续局部修补，重新审视领域模型、
接口契约与前置假设；若架构级排查仍冲突，直接向用户汇报方案权衡。
</system-reminder>`,
    },
    "stalled-drift": {
      id: "病灶 04 · stalled-drift",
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

EFFECTIVE AGENTS DOCTOR v0.5.0
  [PASS] Node.js runtime       v24.21.0 (requires >=20)
  [PASS] Plugin entrypoint     ~/.config/opencode/plugins/effective-agents/src/server.js
  [PASS] Prompt templates      zh-CN + en present
  [PASS] OpenCode CLI          /usr/local/bin/opencode
  [PASS] Telemetry directory   ~/.local/share/opencode

全部检查通过。可在 OpenCode 对话里输入 /effective-agents status 查看实时状态。`,
    slash: `> /effective-agents status
[effective-agents] mode=enforce | baseline=on | guard=on | target=messages-tail
thresholds: out<2000 & inDelta<2000 | batchExempt>=3 | cooldown=2
session: streak=0 | cooldownRemaining=0 | patterns={serial:0, micro:1, retry:0, drift:0}

> /effective-agents shadow   # 只记录遥测数据，不向模型注入任何指令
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
