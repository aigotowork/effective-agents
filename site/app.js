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
      const curr = root.getAttribute("data-theme") === "dark" ? "dark" : "light";
      setTheme(curr === "dark" ? "light" : "dark");
    });
  }

  // ── Install Command Switcher & Copy ──────────────────────────────────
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
      const text = INSTALL_CMDS[activeInstall];
      try {
        await navigator.clipboard.writeText(text);
        installCopy.textContent = "COPIED";
        installCopy.classList.add("copied");
        setTimeout(() => {
          installCopy.textContent = "COPY";
          installCopy.classList.remove("copied");
        }, 1600);
      } catch {
        installCopy.textContent = "SELECT";
      }
    });
  }

  // Generic copy buttons on docs/brand pages
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy") || "";
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = "COPIED";
        setTimeout(() => {
          btn.textContent = orig;
        }, 1400);
      } catch {}
    });
  });

  // ── Anti-Pattern Inspector ───────────────────────────────────────────
  const PATTERNS = {
    "serial-exploration": {
      id: "PATTERN · serial-exploration",
      level: "LEVEL 1 · BATCH REPLAN",
      rule: "触发条件：连续 2 步低吞吐（output < 2000 且 input_delta < 2000）且仅包含单次只读工具调用（read / glob / grep），未触发并行豁免（>= 3 tools）。",
      payload: `<system-reminder>
[Effective Agents · L1 serial-exploration]
检测到连续低密度只读探查。下一轮请一次性并行读取所有相关上下文文件，
完成推演后直接进入批量实现阶段，禁止逐文件单步试探或凑字数解释。
</system-reminder>`,
    },
    "micro-patching": {
      id: "PATTERN · micro-patching",
      level: "LEVEL 1 · BATCH REPLAN",
      rule: "触发条件：连续 2 步低吞吐且混合了零散 edit / write / shell 微调；真实平台重构会话中触发后，下一轮立即拉起 9 个并行 write（88.5% KV 命中）。",
      payload: `<system-reminder>
[Effective Agents · L1 micro-patching]
检测到碎片化读写微调。请暂停零散补丁，推演未来 ~10 步的完整改动与依赖，
压缩为 1–2 个高密度并行写入批次，最后用单条脚本统一验证。
</system-reminder>`,
    },
    "retry-loop": {
      id: "PATTERN · retry-loop",
      level: "LEVEL 2 · ARCHITECTURE REVIEW",
      rule: "触发条件：同一命令哈希或同一目标连续失败 >= 2 次，或反复修改同一文件 >= 3 次仍未通过（包含隐式 shell 非零退出码识别，不受 2k Token 豁免）。",
      payload: `<system-reminder>
[Effective Agents · L2 retry-loop]
检测到重复打补丁死循环。立即停止继续局部修补，重新审视领域模型、
接口契约与前置假设；若连续架构级排查仍冲突，直接向用户汇报方案权衡。
</system-reminder>`,
    },
    "stalled-drift": {
      id: "PATTERN · stalled-drift",
      level: "LEVEL 2 · ARCHITECTURE REVIEW",
      rule: "触发条件：连续 4 步以上低效漂移且冷却窗口内未出现并行批处理或收敛信号，强制升级为 L2 止损审查。",
      payload: `<system-reminder>
[Effective Agents · L2 stalled-drift]
会话已连续多轮未能收敛。请立即停止发散探索，列出当前阻塞假设与最小可验证
收敛路径，在下一轮直接完成核心交付或向用户确认范围边界。
</system-reminder>`,
    },
  };

  const patternBtns = Array.from(document.querySelectorAll(".pattern-btn"));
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

  patternBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.pattern;
      patternBtns.forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      renderPattern(key);
    });
  });
  if (patternBtns.length) renderPattern("serial-exploration");

  // ── Kinetic Convergence Engine (Swiss Poster Canvas) ─────────────────
  const canvas = document.getElementById("convergence-canvas");
  const modeBtns = Array.from(document.querySelectorAll(".mode-btn"));
  const stageCaption = document.getElementById("stage-caption");
  const readoutEls = {
    density: document.querySelector('[data-metric="density"]'),
    batched: document.querySelector('[data-metric="batched"]'),
    cache: document.querySelector('[data-metric="cache"]'),
    state: document.querySelector('[data-metric="state"]'),
  };

  let simMode = "governed";
  let morph = 1; // 1 = governed, 0 = unfiltered
  let targetMorph = 1;

  const MODE_DATA = {
    unfiltered: {
      caption: "UNFILTERED · 137 步实测基线：单步串行试探与重复打补丁拉长对话链路",
      density: "1.50 tools/step",
      batched: "10.2%",
      cache: "77.1% HIT",
      state: "FRAGMENTED",
    },
    governed: {
      caption: "EFFECTIVE AGENTS · 碎片化微步经熔断轴压缩为高密度并行批轨",
      density: "6.25 tools/step",
      batched: "75.0%",
      cache: "88.5% HIT",
      state: "CONVERGED",
    },
  };

  modeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      simMode = btn.dataset.mode === "unfiltered" ? "unfiltered" : "governed";
      targetMorph = simMode === "governed" ? 1 : 0;
      modeBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      const d = MODE_DATA[simMode];
      if (stageCaption) stageCaption.textContent = d.caption;
      if (readoutEls.density) readoutEls.density.textContent = d.density;
      if (readoutEls.batched) readoutEls.batched.textContent = d.batched;
      if (readoutEls.cache) readoutEls.cache.textContent = d.cache;
      if (readoutEls.state) readoutEls.state.textContent = d.state;
    });
  });

  if (canvas) {
    const ctx = canvas.getContext("2d");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Deterministic chaotic polylines on the left, converging to 7 monolith bars on the right
    const tracks = [
      { pts: [[0.03, 0.14], [0.14, 0.42], [0.23, 0.18], [0.35, 0.34]], lane: 0, len: 0.72, accent: false, dot: true },
      { pts: [[0.05, 0.76], [0.16, 0.34], [0.26, 0.68], [0.36, 0.42]], lane: 1, len: 0.84, accent: true, dot: true },
      { pts: [[0.04, 0.44], [0.18, 0.84], [0.28, 0.22], [0.37, 0.56]], lane: 2, len: 0.66, accent: false, dot: false },
      { pts: [[0.07, 0.88], [0.19, 0.52], [0.31, 0.78], [0.39, 0.48]], lane: 3, len: 0.92, accent: false, dot: true },
      { pts: [[0.04, 0.28], [0.15, 0.64], [0.24, 0.44], [0.35, 0.72]], lane: 4, len: 0.78, accent: true, dot: false },
      { pts: [[0.06, 0.58], [0.17, 0.16], [0.29, 0.54], [0.38, 0.28]], lane: 5, len: 0.88, accent: false, dot: true },
      { pts: [[0.02, 0.36], [0.13, 0.74], [0.25, 0.32], [0.36, 0.66]], lane: 6, len: 0.62, accent: true, dot: true },
      { pts: [[0.08, 0.2], [0.21, 0.62], [0.32, 0.26], [0.4, 0.52]], lane: 1, len: 0.84, accent: false, dot: false },
      { pts: [[0.05, 0.66], [0.16, 0.48], [0.27, 0.84], [0.38, 0.62]], lane: 4, len: 0.78, accent: false, dot: false },
      { pts: [[0.09, 0.82], [0.22, 0.28], [0.33, 0.64], [0.41, 0.38]], lane: 3, len: 0.92, accent: true, dot: false },
    ];

    const laneLengths = [0.72, 0.84, 0.66, 0.92, 0.78, 0.88, 0.62];
    const laneDot = [true, true, false, true, false, true, true];
    let t = 0;

    function getColors() {
      const cs = getComputedStyle(root);
      return {
        ink: cs.getPropertyValue("--ea-ink").trim() || "#0a0a09",
        vermilion: cs.getPropertyValue("--ea-vermilion").trim() || "#df3b20",
        line: cs.getPropertyValue("--ea-line").trim() || "rgba(10,10,9,0.16)",
        ground: cs.getPropertyValue("--ea-ground").trim() || "#f2ede2",
      };
    }

    function resize() {
      const rect = canvas.parentElement.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    resize();
    window.addEventListener("resize", resize);

    function draw() {
      const w = canvas.parentElement.clientWidth;
      const h = canvas.parentElement.clientHeight;
      const colors = getColors();

      morph += (targetMorph - morph) * (reducedMotion ? 1 : 0.08);
      if (!reducedMotion) t += 0.016;

      ctx.clearRect(0, 0, w, h);

      // Subtle architectural vertical grid rules
      ctx.strokeStyle = colors.line;
      ctx.lineWidth = 1;
      const axisX = w * 0.45;
      for (let gx = 0.15; gx < 1; gx += 0.15) {
        ctx.beginPath();
        ctx.moveTo(Math.round(w * gx) + 0.5, 0);
        ctx.lineTo(Math.round(w * gx) + 0.5, h);
        ctx.stroke();
      }

      // Breaker vertical axis
      ctx.save();
      ctx.strokeStyle = colors.vermilion;
      ctx.globalAlpha = 0.25 + morph * 0.55;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(axisX, 16);
      ctx.lineTo(axisX, h - 16);
      ctx.stroke();
      ctx.restore();

      const padY = 36;
      const laneCount = 7;
      const laneStep = (h - padY * 2) / (laneCount - 1);

      // Left tangled micro-stepping polylines
      tracks.forEach((tr, idx) => {
        const targetY = padY + tr.lane * laneStep;
        ctx.beginPath();
        ctx.strokeStyle = tr.accent ? colors.vermilion : colors.ink;
        ctx.lineWidth = tr.accent ? 1.4 : 1.7;
        ctx.globalAlpha = tr.accent ? 0.85 : 0.72;

        tr.pts.forEach(([px, py], i) => {
          const wobble = reducedMotion ? 0 : Math.sin(t * 1.4 + idx * 1.7 + i) * (3 + (1 - morph) * 6);
          const x = px * w;
          const y = py * h + wobble;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });

        if (morph > 0.05) {
          ctx.lineTo(axisX, targetY);
        } else {
          // Unfiltered mode: chaos spills across the whole right side
          const spill1X = w * (0.56 + (idx % 3) * 0.08);
          const spill1Y = h * (0.18 + ((idx * 37) % 68) / 100);
          const spill2X = w * (0.78 + (idx % 2) * 0.1);
          const spill2Y = h * (0.22 + ((idx * 53) % 62) / 100);
          ctx.lineTo(spill1X, spill1Y);
          ctx.lineTo(spill2X, spill2Y);
        }
        ctx.stroke();
      });
      ctx.globalAlpha = 1;

      // Right compressed parallel monolith bars (governed)
      const barStartX = axisX + 14;
      const maxBarW = Math.max(40, w - barStartX - 52);
      const barH = Math.max(8, Math.min(13, laneStep * 0.42));

      for (let i = 0; i < laneCount; i += 1) {
        const y = padY + i * laneStep;
        const pulse = reducedMotion ? 0 : Math.sin(t * 2.1 + i * 0.9) * 0.025;
        const bw = maxBarW * (laneLengths[i] + pulse) * morph;

        if (bw > 2) {
          // Thin vermilion leader line
          ctx.fillStyle = colors.ink;
          ctx.fillRect(barStartX, y - barH / 2, bw, barH);

          if (laneDot[i]) {
            const dotX = barStartX + bw + 22;
            ctx.strokeStyle = colors.vermilion;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(barStartX + bw, y);
            ctx.lineTo(dotX - 5, y);
            ctx.stroke();

            ctx.fillStyle = colors.vermilion;
            ctx.beginPath();
            ctx.arc(dotX, y, 4.5, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (morph < 0.25) {
          // Unfiltered fragmented tiny ticks
          ctx.fillStyle = colors.vermilion;
          ctx.globalAlpha = (1 - morph) * 0.75;
          for (let k = 0; k < 5; k += 1) {
            const tx = barStartX + k * (maxBarW / 5.5) + ((i * 19) % 28);
            ctx.fillRect(tx, y - 2, 14, 4);
          }
          ctx.globalAlpha = 1;
        }
      }

      if (!reducedMotion) {
        requestAnimationFrame(draw);
      }
    }

    draw();
    window.addEventListener("ea-theme-change", () => { if (reducedMotion) draw(); });
  }
})();
