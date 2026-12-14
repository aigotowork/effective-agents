(() => {
  const root = document.documentElement;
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

  // ── Install Switcher ────────────────────────────────────────────────
  const INSTALL_CMDS = {
    curl: "curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh",
    npx: "npx github:aigotowork/effective-agents install",
    project: "curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh -s -- --project",
  };

  const installCode = document.getElementById("install-code");
  const installCopy = document.getElementById("install-copy");
  const installTabs = Array.from(document.querySelectorAll(".install-tab"));
  let activeInstall = "curl";

  installTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      activeInstall = tab.dataset.install || "curl";
      installTabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
      if (installCode) installCode.textContent = INSTALL_CMDS[activeInstall];
      if (installCopy) {
        installCopy.textContent = "COPY";
        installCopy.classList.remove("copied");
      }
    });
  });

  if (installCopy) {
    installCopy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(INSTALL_CMDS[activeInstall]);
        installCopy.textContent = "COPIED";
        installCopy.classList.add("copied");
        setTimeout(() => {
          installCopy.textContent = "COPY";
          installCopy.classList.remove("copied");
        }, 1500);
      } catch {
        installCopy.textContent = "SELECT";
      }
    });
  }

  // ── Hero Telemetry Workbench ────────────────────────────────────────
  const WORKBENCH_DATA = {
    governed: {
      densityText: "6.25 tools/step · 75% batched",
      densityWarn: false,
      metaText: "Batch ID: 0xAF24 · 23.6k out peak",
      kv: "88.5%",
      breaker: "CONVERGED",
      rows: [
        { step: "S01", reads: 7, writes: 0, breaks: 0, tag: "7 reads" },
        { step: "S02", reads: 7, writes: 0, breaks: 0, tag: "7 reads" },
        { step: "S03", reads: 2, writes: 13, breaks: 0, tag: "13 writes" },
        { step: "S04", reads: 1, writes: 16, breaks: 0, tag: "17 edits" },
        { step: "S05", reads: 4, writes: 4, breaks: 1, tag: "verify ✓" },
      ],
      curveA: [12, 24, 58, 86, 94, 98],
      curveB: [10, 18, 42, 68, 82, 89],
    },
    unfiltered: {
      densityText: "1.50 tools/step · 10.2% batched",
      densityWarn: true,
      metaText: "Serial probing · 3 retry loops",
      kv: "77.1%",
      breaker: "UNGUARDED",
      rows: [
        { step: "S01", reads: 1, writes: 0, breaks: 0, tag: "1 read" },
        { step: "S02", reads: 1, writes: 0, breaks: 1, tag: "1 read" },
        { step: "S03", reads: 0, writes: 1, breaks: 1, tag: "1 patch" },
        { step: "S04", reads: 0, writes: 1, breaks: 2, tag: "retry fail" },
        { step: "S05", reads: 1, writes: 1, breaks: 2, tag: "retry fail" },
      ],
      curveA: [10, 14, 17, 15, 19, 22],
      curveB: [8, 10, 12, 11, 13, 14],
    },
  };

  const ledMatrix = document.getElementById("led-matrix");
  const wbDensity = document.getElementById("wb-density");
  const wbMeta = document.getElementById("wb-throughput-meta");
  const meterKv = document.getElementById("meter-kv");
  const meterBreaker = document.getElementById("meter-breaker");
  const modeBtns = Array.from(document.querySelectorAll(".mode-btn"));
  const chartCanvas = document.getElementById("throughput-canvas");
  let activeMode = "governed";

  function renderMatrix(mode) {
    const data = WORKBENCH_DATA[mode];
    if (!ledMatrix || !data) return;
    if (wbDensity) {
      wbDensity.textContent = data.densityText;
      wbDensity.classList.toggle("is-warn", data.densityWarn);
    }
    if (wbMeta) wbMeta.textContent = data.metaText;
    if (meterKv) meterKv.textContent = data.kv;
    if (meterBreaker) meterBreaker.textContent = data.breaker;

    ledMatrix.innerHTML = data.rows
      .map((row) => {
        const cells = [];
        for (let i = 0; i < 18; i += 1) {
          let cls = "led-cell";
          if (i < row.reads) cls += " is-read";
          else if (i < row.reads + row.writes) cls += " is-write";
          else if (i < row.reads + row.writes + row.breaks) cls += " is-break";
          cells.push(`<span class="${cls}"></span>`);
        }
        return `<div class="led-row"><span class="led-step">${row.step}</span><div class="led-cells">${cells.join("")}</div><span class="led-tag">${row.tag}</span></div>`;
      })
      .join("");
  }

  function drawChart(mode) {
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
    const padL = 28;
    const padR = 10;
    const padT = 10;
    const padB = 18;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.font = "10px 'JetBrains Mono', monospace";
    ctx.fillStyle = subtle;
    for (let i = 0; i <= 3; i += 1) {
      const y = Math.round(padT + (plotH * i) / 3) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      const label = `${100 - i * 33}%`;
      ctx.fillText(label, 0, y + 3);
    }

    const data = WORKBENCH_DATA[mode];
    const primaryColor = mode === "governed" ? cyan : amber;
    const secondaryColor = mode === "governed" ? emerald : subtle;

    function plotCurve(vals, stroke, fillAlpha) {
      const pts = vals.map((v, i) => [
        padL + (plotW * i) / (vals.length - 1),
        padT + plotH * (1 - v / 100),
      ]);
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
      ctx.lineWidth = 2;
      ctx.stroke();

      if (fillAlpha > 0) {
        ctx.lineTo(pts[pts.length - 1][0], padT + plotH);
        ctx.lineTo(pts[0][0], padT + plotH);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        grad.addColorStop(0, stroke);
        grad.addColorStop(1, "transparent");
        ctx.save();
        ctx.globalAlpha = fillAlpha;
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
      }
    }

    plotCurve(data.curveB, secondaryColor, 0.12);
    plotCurve(data.curveA, primaryColor, 0.22);
  }

  modeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeMode = btn.dataset.mode === "unfiltered" ? "unfiltered" : "governed";
      modeBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      renderMatrix(activeMode);
      drawChart(activeMode);
    });
  });

  if (ledMatrix) {
    renderMatrix(activeMode);
    drawChart(activeMode);
    window.addEventListener("resize", () => drawChart(activeMode));
    window.addEventListener("ea-theme-change", () => drawChart(activeMode));
  }

  // ── Three-Layer Pipeline Tabs ───────────────────────────────────────
  const PIPELINE_STAGES = {
    baseline: {
      kvs: [
        ["Hook Point", "ctx.session.hook('context') → event.system"],
        ["Cache Property", "100% 静态不变前缀，KV Cache 零击穿"],
        ["Source Asset", "prompts/zh-CN/baseline.md · prompts/en/baseline.md"],
        ["Live Impact", "架构重构会话 0 干预即达 6.25 tools/step"],
      ],
      code: `# Effective Execution Baseline (Pinned in event.system)
1. 按任务规模决策：微小改动 1–2 步直接收敛，禁止过度设计。
2. 中大型任务强制三段式批处理：
   - Phase 1: 一次性并行读取全部相关上下文
   - Phase 2: 推演未来 ~10 步依赖，压缩为 1–2 批并行写入
   - Phase 3: 单条脚本完成构建与测试验证
3. 面向领域模型与接口契约解决问题，禁止局部打补丁。`,
    },
    classifier: {
      kvs: [
        ["Hook Point", "session.step.ended / session.tool.success / failed"],
        ["Batch Exemption", "toolCount >= 3 自动豁免，绝不误伤高密度并行步"],
        ["Implicit Failure", "解析 shell 输出中的 exit code != 0，防止假成功"],
        ["Command Hashing", "完整 shell 命令 SHA-1 哈希，消除前缀碰撞误判"],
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
        ["Hook Point", "event.messages[tail] (messages-tail)"],
        ["Payload Budget", "80–150 tokens 精炼指令，内含反注水护栏"],
        ["History Hygiene", "仅当次请求生效，不污染 OpenCode 持久化历史"],
        ["Cooldown Guard", "L1 触发后进入 2 步冷却，避免连续刷屏干扰"],
      ],
      code: `// src/domain/InterventionComposer.js
// Never mutates event.system prefix — preserves 88.5% KV Cache Hit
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
      id: "PATTERN · serial-exploration",
      level: "L1 · BATCH REPLAN",
      rule: "连续 2 步低吞吐（output < 2000 且 input_delta < 2000）且仅包含单次只读工具调用（read / glob / grep），未触发并行豁免。",
      payload: `<system-reminder>
[Effective Agents · L1 serial-exploration]
检测到连续低密度只读探查。下一轮请一次性并行读取所有相关上下文文件，
完成推演后直接进入批量实现阶段，禁止逐文件单步试探或凑字数解释。
</system-reminder>`,
    },
    "micro-patching": {
      id: "PATTERN · micro-patching",
      level: "L1 · BATCH REPLAN",
      rule: "连续 2 步低吞吐且混合零散 edit / write / shell 微调。实测触发后下一轮即转为 9 个并行 write（88.5% KV Cache 命中）。",
      payload: `<system-reminder>
[Effective Agents · L1 micro-patching]
检测到碎片化读写微调。请暂停零散补丁，推演未来 ~10 步的完整改动与依赖，
压缩为 1–2 个高密度并行写入批次，最后用单条脚本统一验证。
</system-reminder>`,
    },
    "retry-loop": {
      id: "PATTERN · retry-loop",
      level: "L2 · ARCHITECTURE REVIEW",
      rule: "同一命令哈希或同一目标连续失败 >= 2 次，或反复改动同一文件 >= 3 次仍未通过（含隐式 shell 非零退出码，不受 2k Token 豁免）。",
      payload: `<system-reminder>
[Effective Agents · L2 retry-loop]
检测到重复打补丁死循环。立即停止继续局部修补，重新审视领域模型、
接口契约与前置假设；若架构级排查仍冲突，直接向用户汇报方案权衡。
</system-reminder>`,
    },
    "stalled-drift": {
      id: "PATTERN · stalled-drift",
      level: "L2 · ARCHITECTURE REVIEW",
      rule: "连续 4 步以上低效漂移且冷却窗口内未出现并行批处理或收敛信号，强制升级为 L2 止损审查。",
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
  OpenCode watches plugin directories and reloads automatically.`,
    doctor: `$ npx github:aigotowork/effective-agents doctor

EFFECTIVE AGENTS DOCTOR v0.4.0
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

> /effective-agents shadow   # 只记录 JSONL 遥测，不注入指令
> /effective-agents enforce  # 开启三层完整治理`,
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
