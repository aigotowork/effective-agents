(function () {
  const STORAGE_KEY = "ea-site-theme";
  const root = document.documentElement;

  function setTheme(theme) {
    root.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {}
  }

  const toggle = document.getElementById("theme-toggle");
  if (toggle) {
    toggle.addEventListener("click", () => {
      const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      setTheme(next);
    });
  }

  // Copy buttons
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy") || "";
      try {
        await navigator.clipboard.writeText(text);
        const prev = btn.textContent;
        btn.textContent = "已复制";
        setTimeout(() => { btn.textContent = prev; }, 1400);
      } catch {}
    });
  });

  // Interactive execution simulator
  const SCENARIOS = {
    before: {
      rows: [
        { step: "Step 1", text: "read(src/pricing.js)", meta: "out=48 · Δin=390", cls: "low" },
        { step: "Step 2", text: "read(src/tax.js)", meta: "out=36 · Δin=260", cls: "low" },
        { step: "Step 3", text: "edit(src/pricing.js) → shell(npm test)", meta: "out=112 · FAIL", cls: "low" },
        { step: "Step 4", text: "edit(src/tax.js) → shell(npm test)", meta: "out=95 · FAIL", cls: "low" },
        { step: "Step 5", text: "read(src/shipping.js) → edit → test", meta: "8 steps total", cls: "low" },
      ],
      metrics: [
        { label: "批密度", val: "1.13 / step", cls: "warn" },
        { label: "总轮次", val: "8 steps", cls: "warn" },
        { label: "KV Cache", val: "75.1%", cls: "" },
      ],
    },
    after: {
      rows: [
        { step: "Step 1", text: "并行读 7 个相关文件 (glob + 6×read)", meta: "batched · 豁免", cls: "batched" },
        { step: "Step 2", text: "shell(check env) → shell(check status)", meta: "连续 2 步低吞吐", cls: "low" },
        { step: "BREAKER", text: "[effective-agents · micro-patching] 规划未来 10 步，压缩为 1~2 批次（messages-tail 注入，不击穿缓存）", meta: "", cls: "breaker" },
        { step: "Step 3", text: "一次性并行 write × 9 个模块文件", meta: "out=23,586 · batched", cls: "batched" },
        { step: "Step 4", text: "单次脚本构建 + 测试验证 → stop", meta: "Cache 88.5%", cls: "batched" },
      ],
      metrics: [
        { label: "批密度", val: "6.25 / step", cls: "good" },
        { label: "干预改善率", val: "100%", cls: "good" },
        { label: "KV Cache", val: "88.5%", cls: "good" },
      ],
    },
  };

  const traceEl = document.getElementById("sim-trace");
  const metricsEl = document.getElementById("sim-metrics");
  const tabs = document.querySelectorAll(".sim-tab");

  function renderScenario(key) {
    const data = SCENARIOS[key];
    if (!data || !traceEl || !metricsEl) return;

    traceEl.innerHTML = data.rows
      .map((r) => {
        if (r.cls === "breaker") {
          return `<div class="trace-row breaker"><span>${r.text}</span></div>`;
        }
        return `<div class="trace-row ${r.cls}"><span class="trace-step">${r.step}</span><span>${r.text}</span><span class="trace-meta">${r.meta}</span></div>`;
      })
      .join("");

    metricsEl.innerHTML = data.metrics
      .map((m) => `<div class="metric-box"><span class="metric-label">${m.label}</span><span class="metric-val ${m.cls}">${m.val}</span></div>`)
      .join("");
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const mode = tab.getAttribute("data-sim");
      tabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
      renderScenario(mode);
    });
  });

  renderScenario("after");
})();
