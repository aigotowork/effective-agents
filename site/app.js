(function () {
  const root = document.documentElement;
  const isZh = (root.lang || "").toLowerCase().startsWith("zh");
  const T = (en, zh) => (isZh ? zh : en);

  document.querySelectorAll('[role="tablist"]').forEach((list) => {
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    tabs.forEach((tab, i) => {
      tab.tabIndex = tab.getAttribute("aria-selected") === "true" ? 0 : -1;
      tab.addEventListener("click", () => {
        tabs.forEach((item) => { item.tabIndex = item === tab ? 0 : -1; });
      });
      tab.addEventListener("keydown", (event) => {
        const destinations = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 };
        if (!Object.hasOwn(destinations, event.key)) return;
        event.preventDefault();
        const next = tabs[(destinations[event.key] + tabs.length) % tabs.length];
        next.focus();
        next.click();
      });
    });
  });

  // Theme toggle
  const themeBtn = document.getElementById("theme-toggle");
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try {
        localStorage.setItem("ea-theme", next);
      } catch {}
    });
  }

  // Scroll progress beam
  const beam = document.getElementById("scroll-beam");
  if (beam) {
    const updateBeam = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      beam.style.transform = `scaleX(${ratio})`;
    };
    window.addEventListener("scroll", updateBeam, { passive: true });
    updateBeam();
  }

  // Install command switcher & copy
  const INSTALL_CMDS = {
    curl: "curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh",
    npx: "npx github:aigotowork/effective-agents install",
    project: "curl -fsSL https://effective-agents.aigotowork.work/install.sh | sh -s -- --project",
  };
  let activeInstall = "curl";
  const installCmdEl = document.getElementById("install-cmd");
  const copyInstallBtn = document.getElementById("copy-install");
  let copyTimer;
  function resetCopy() {
    clearTimeout(copyTimer);
    copyInstallBtn.classList.remove("copied");
    copyInstallBtn.textContent = T("Copy", "复制命令");
  }

  document.querySelectorAll(".install-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      activeInstall = tab.dataset.install;
      resetCopy();
      document.querySelectorAll(".install-tab").forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
      if (installCmdEl) {
        installCmdEl.innerHTML = `<span class="sigil">$</span>${INSTALL_CMDS[activeInstall]}`;
      }
    });
  });

  if (copyInstallBtn && installCmdEl) {
    installCmdEl.innerHTML = `<span class="sigil">$</span>${INSTALL_CMDS[activeInstall]}`;
    copyInstallBtn.addEventListener("click", async () => {
      resetCopy();
      const text = INSTALL_CMDS[activeInstall];
      let copied = false;
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        if (text !== INSTALL_CMDS[activeInstall]) return;
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(installCmdEl.lastChild);
        selection.removeAllRanges();
        selection.addRange(range);
        try { copied = document.execCommand("copy"); } catch {}
        if (copied) selection.removeAllRanges();
      }
      if (text !== INSTALL_CMDS[activeInstall]) return;
      copyInstallBtn.classList.toggle("copied", copied);
      copyInstallBtn.textContent = copied ? T("Copied", "已复制") : T("Copy manually", "请手动复制");
      copyTimer = setTimeout(resetCopy, copied ? 1500 : 4000);
    });
  }

  // Hero: OpenCode Session Trace Inspector
  const TRACE_MODES = {
    standard: {
      toolsMetric: "1.5 → <em>6.25</em>",
      stepsMetric: T("18 → <em>9 steps</em>", "18 → <em>9 步</em>"),
      meta: "CMD: /ea-standard<br/>SYSTEM: baseline.md (static)<br/>SUBAGENT: standard",
      kvLabel: "Friendly (Static Prefix)",
      reminderTitle: T("Ephemeral messages-tail · Not persisted", "Ephemeral messages-tail · 未持久化"),
      reminderBody: T(
        "Appends an 80–150 token &lt;system-reminder&gt; only on sustained inefficiency or retry loops; healthy loops are auto-exempted.",
        "仅在连续低效或报错循环时追加 80–150 token &lt;system-reminder&gt;，健康闭环自动豁免。"
      ),
      groups: [
        {
          ts: "13:23:23",
          title: "Step 1: 5 parallel reads",
          tone: "emerald",
          collapsed: false,
          items: [
            "read src/contracts.js",
            "read src/domain/EfficiencyPolicy.js",
            "read src/domain/FlowState.js",
            "read src/runtime/EfficiencyCoordinator.js",
            "read tests/efficiency.test.mjs",
          ],
        },
        {
          ts: "13:23:41",
          title: "Step 2: 3 parallel writes",
          tone: "emerald",
          collapsed: false,
          items: [
            "edit src/domain/EfficiencyPolicy.js",
            "edit src/runtime/EfficiencyCoordinator.js",
            "write tests/efficiency.test.mjs (batch)",
          ],
        },
      ],
    },
    sprint: {
      toolsMetric: T("Ceiling <em>≤10 steps</em>", "Ceiling <em>≤10 步</em>"),
      stepsMetric: "Merge <em>First</em>",
      meta: "CMD: /ea-sprint<br/>SYSTEM: en/baseline.md (static)<br/>TAIL: &lt;ea-profile name='sprint'&gt;<br/>GUARD: sprint-pacing L1/L2",
      kvLabel: "Friendly (Static EN Prefix)",
      reminderTitle: T("sprint-pacing · Hard Ceiling (Not a Quota)", "sprint-pacing · 上限追踪（非目标配额）"),
      reminderBody: T(
        "10 steps is a ceiling, not a target — close in 2–4 merged waves when possible. Halfway with zero writes triggers L1; hitting the ceiling triggers L2.",
        "10 步为硬上限而非目标，能 2–4 步合并收口绝不拆批；过半零写入触发 L1，触顶触发 L2。"
      ),
      groups: [
        {
          ts: "WAVE 1",
          title: "Read Wave: All layout, contracts & configs",
          tone: "emerald",
          collapsed: false,
          items: [
            "glob src/**/* + read package.json",
            "read entrypoints, types, schemas in parallel",
          ],
        },
        {
          ts: "WAVE 2-3",
          title: "Merged Write Wave → Unified Verify",
          tone: "ochre",
          collapsed: false,
          items: [
            "parallel write contracts + services + tests + docs",
            "shell scripts/verify-all.mjs (single pass)",
          ],
        },
      ],
    },
    team: {
      toolsMetric: T("Lead <em>8 turns</em>", "Lead <em>8 轮</em>"),
      stepsMetric: "Child <em>sprint</em>",
      meta: "CMD: /ea-team<br/>SYSTEM: baseline.md (static)<br/>TAIL: &lt;ea-profile name='sprint-team'&gt;<br/>SUBAGENT: scoped sprint",
      kvLabel: "Friendly (Lead / Child Split)",
      reminderTitle: T("Lead Contracts · Concurrent Scoped Workers", "主控分工 · 子 Agent 独立冲刺"),
      reminderBody: T(
        "Lead freezes contracts and fans out subagents across disjoint directories; workers sprint independently and report back.",
        "主会话锁契约并按互斥目录并发派发 subagent；子会话在分配范围内冲刺并回报。"
      ),
      groups: [
        {
          ts: "TURN 1-4",
          title: "Lead: Freeze contracts & disjoint dirs",
          tone: "ochre",
          collapsed: false,
          items: [
            "write src/contracts.ts",
            "assign disjoint write scopes: api/, ui/, tests/",
          ],
        },
        {
          ts: "TURN 5-8",
          title: "Fan-out: 3× parallel subagents + verify",
          tone: "emerald",
          collapsed: false,
          items: [
            "subagent(api/) → scoped sprint",
            "subagent(ui/) → scoped sprint",
            "subagent(tests/) → scoped sprint",
            "lead shell(verify-all.mjs) → PASS",
          ],
        },
      ],
    },
    flow: {
      toolsMetric: T("5 Phases <em>+ SPIKE</em>", "5 阶段 <em>+ SPIKE</em>"),
      stepsMetric: T("<em>Blind Isolation</em>", "<em>上下文隔离</em>"),
      meta: T(
        "CMD: /ea-flow &lt;goal&gt;<br/>STATE: session-local<br/>SKILLS: project-local only",
        "CMD: /ea-flow &lt;目标&gt;<br/>STATE: session-local<br/>SKILLS: project-local only"
      ),
      kvLabel: "Friendly (Phase-Scoped)",
      reminderTitle: T("Hard Red Lines · Local Skills & Blind Audit", "红线约束 · 本地技能 & 盲评隔离"),
      reminderBody: T(
        "External skills install project-locally only (never globally). Flow directives are withheld from subagents to keep blind audits unbiased.",
        "外部技能仅限装当前项目本地（严禁全局）；Flow 指令不注入子会话以减少盲评上下文污染。"
      ),
      groups: [
        {
          ts: "DESIGN → BUILD",
          title: "Freeze spec.md & build in parallel",
          tone: "ochre",
          collapsed: false,
          items: [
            "write decisions.md + spec.md",
            "parallel build + unified verification script",
          ],
        },
        {
          ts: "AUDIT → TRIAGE",
          title: "Blind audit → root causes or SPIKE",
          tone: "emerald",
          collapsed: false,
          items: [
            "clean subagent (no Flow prompt) → rounds/r1/audit.md",
            "ea_flow_advance → TRIAGE",
            "/ea-audit 0 0",
            "/ea-next → SHIP",
          ],
        },
      ],
    },
    prune: {
      toolsMetric: "241k → <em>113k</em>",
      stepsMetric: T("Save <em>53%</em> context", "省 <em>53%</em> 上下文"),
      meta: "CMD: /ea-prune<br/>EPOCH: EpochAnchor verified<br/>DB: 0 mutation (view-only)",
      kvLabel: "Friendly (Fixed Watermark)",
      reminderTitle: T("Fail-Safe Guard · Live Tool Tail Protected", "Fail-Safe 保护 · 活跃工具尾绝不误删"),
      reminderBody: T(
        "Fixed watermark collapses old tool outputs while keeping dialogue spines verbatim and a 1-line file footprint. Auto-invalidates after compaction.",
        "固定水位线压掉历史工具输出，100% 原文保留每轮对话主干与 1 行变更足迹，自动压缩后旧水位线自动失效。"
      ),
      groups: [
        {
          ts: "TURNS 1-8",
          title: "Pruned History → 1-line footprint per turn",
          tone: "ochre",
          collapsed: false,
          items: [
            "[pruned: 103 tool calls | modified: TelemetryAggregator.js, ui.html (+4)]",
            "Original user prompt + final assistant conclusion kept verbatim",
          ],
        },
        {
          ts: "LIVE TAIL",
          title: "Active Work Segment: 100% Intact",
          tone: "emerald",
          collapsed: false,
          items: [
            "verifyPruneInvariants() → checkpoint & live tool tail OK",
            "Subsequent turns append cleanly → KV-Cache prefix unchanged",
          ],
        },
      ],
    },
  };

  const inspTimeline = document.getElementById("insp-timeline");
  const mTools = document.getElementById("m-tools");
  const mSteps = document.getElementById("m-steps");
  const mMeta = document.getElementById("m-meta");

  function renderTrace(modeKey) {
    if (!inspTimeline) return;
    const cfg = TRACE_MODES[modeKey] || TRACE_MODES.standard;
    const labels = {
      standard: [T("Historical tools/step", "历史 tools/step"), T("T1+T4 · Steps", "T1+T4 · 步数")],
      sprint: [T("Single-Agent Budget", "单 Agent 预算"), T("Pacing Guard", "节奏提醒")],
      team: [T("Lead Budget", "主 Agent 预算"), T("Worker Mode", "子 Agent 模式")],
      flow: [T("Session Flow", "会话交付流"), T("Audit Isolation", "盲评范围")],
      prune: [T("Pruned Context", "剪枝上下文变化"), T("Single-Pass Savings", "单次压缩收益")],
    };
    document.querySelectorAll(".m-label").forEach((label, i) => {
      label.textContent = labels[modeKey][i];
      label.parentElement.querySelector(".spark").style.display = modeKey === "standard" ? "" : "none";
    });
    if (mTools) mTools.innerHTML = cfg.toolsMetric;
    if (mSteps) mSteps.innerHTML = cfg.stepsMetric;
    if (mMeta) mMeta.innerHTML = cfg.meta;

    const groupsHtml = cfg.groups
      .map(
        (g, idx) => `
      <div class="tl-row">
        <span class="tl-ts">${g.ts}</span>
        <span class="tl-rail"><span class="tl-node${g.tone === "ochre" ? " is-ochre" : ""}"></span></span>
        <div class="batch-group${g.tone === "ochre" ? " is-ochre" : ""}${g.collapsed ? " is-collapsed" : ""}" data-g="${idx}">
          <button class="batch-head${g.tone === "ochre" ? " is-ochre" : ""}" type="button" aria-expanded="${!g.collapsed}">
            <span>${g.title}</span>
          </button>
          <div class="batch-items">
            ${g.items.map((it) => `<div class="batch-item">${it}</div>`).join("")}
          </div>
        </div>
      </div>
    `
      )
      .join("");

    inspTimeline.innerHTML = `
      ${groupsHtml}
      <div class="tl-row">
        <span class="tl-ts">PREFIX</span>
        <span class="tl-rail"><span class="tl-node"></span></span>
        <div class="kv-bar">
          <span>KV Cache</span>
          <span class="ok">✓ ${cfg.kvLabel}</span>
        </div>
      </div>
      <div class="tl-row">
        <span class="tl-ts">TAIL</span>
        <span class="tl-rail"><span class="tl-node is-vermilion"></span></span>
        <div class="tail-reminder">
          <strong>${cfg.reminderTitle}</strong>
          ${cfg.reminderBody}
        </div>
      </div>
    `;

    inspTimeline.querySelectorAll(".batch-head").forEach((btn) => {
      btn.addEventListener("click", () => {
        const wrap = btn.closest(".batch-group");
        if (!wrap) return;
        const nextCollapsed = !wrap.classList.contains("is-collapsed");
        wrap.classList.toggle("is-collapsed", nextCollapsed);
        btn.setAttribute("aria-expanded", String(!nextCollapsed));
      });
    });
  }

  document.querySelectorAll(".insp-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".insp-tab").forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
      renderTrace(tab.dataset.trace);
    });
  });
  renderTrace("standard");

  // Before / After Execution Comparison Theater
  const SCENARIOS = {
    refactor: {
      beforeBadge: T("File-by-file", "逐文件处理"),
      afterBadge: T("Batched", "批量处理"),
      beforeSummary: T("Serial reads & edits replay full context repeatedly", "单文件串行读写，上下文反复重传"),
      beforeKv: T("Serial Trace", "串行示例"),
      afterSummary: T("Parallel module reads + merged write wave passes on first try", "并行读取关联模块 + 同步批量修改一次过测"),
      afterKv: T("Parallel Trace", "并行示例"),
      before: [
        ["01", T("read(src/a.js) — inspect one file at a time", "read(src/a.js) — 读完一个先想一下"), "1 tool", "warn"],
        ["02", T("edit(src/a.js) — rename export without checking callers", "edit(src/a.js) — 只改导出名，未看调用方"), "1 tool", "warn"],
        ["03", T("shell(npm test) — fails on broken caller import", "shell(npm test) — 报调用方引用失败"), "fail", "warn"],
        ["04", T("read(src/b.js) → edit(src/b.js) → re-run tests", "read(src/b.js) → edit(src/b.js) → 再跑测试"), "fragmented", "warn"],
        ["05", T("read(src/c.js) → edit(src/c.js) → verify again", "read(src/c.js) → edit(src/c.js) → 再次验证"), "retry", "warn"],
      ],
      after: [
        ["01", T("Parallel read(a.js, b.js, c.js, tests) in one turn", "并行 read(a.js, b.js, c.js, tests) 摸清全局"), "4 parallel", "good"],
        ["02", T("Update definition and all callers together", "一次性同步修改定义与全部调用方"), "batch write", "good"],
        ["03", T("shell(npm test) passes first time (healthy loop exempt)", "shell(npm test) 一次通过（健康闭环豁免）"), "PASS", "good"],
      ],
    },
    loop: {
      beforeBadge: T("Retry Thrashing", "重复失败死循环"),
      afterBadge: T("L2 Tail Breaker", "L2 尾部熔断止损"),
      beforeSummary: T("Patching symptoms around the error line without fixing root cause", "围着报错行反复打补丁，从未回到领域模型"),
      beforeKv: T("No Breaker", "无熔断"),
      afterSummary: T("Alternating failures trigger retry-loop; stops and refactors root cause", "窗口交替报错命中 retry-loop，停手重构根因"),
      afterKv: "L2 tail guard",
      before: [
        ["01", T("edit(service.js) — patch surface symptom", "edit(service.js) — 修补表层报错"), "patch", "warn"],
        ["02", T("shell(npm test) — still fails (implicit non-zero exit)", "shell(npm test) — 依旧失败（隐式非零退出）"), "fail", "warn"],
        ["03", T("edit(service.js) — add another fallback if-branch", "edit(service.js) — 再加一层 if 兜底"), "patch", "warn"],
        ["04", T("shell(npm test) — breaks elsewhere", "shell(npm test) — 换个地方继续挂"), "fail", "warn"],
        ["05", T("8+ turns of trial-and-error without convergence", "继续试探性微调，消耗 8+ 轮未收敛"), "thrashing", "warn"],
      ],
      after: [
        ["01", T(">=2 failures in 4 steps → triggers retry-loop (L2)", "4 步内交替失败 >=2 次 → 命中 retry-loop (L2)"), "L2 breaker", "warn"],
        ["02", T("Appends ephemeral <system-reminder> to messages tail", "尾部追加 <system-reminder>（阶段指引只追加一次）"), "messages-tail", "good"],
        ["03", T("Audits domain model, rewrites contract & impl in parallel", "退一步审视领域模型，并行重写契约与实现"), "root-cause", "good"],
        ["04", T("Single verification script confirms full pass", "单次验证脚本收集全量结果并通过"), "PASS", "good"],
      ],
    },
    sprint: {
      beforeBadge: T("Drifting · 25+ Turns", "边想边写 · 25+ 轮"),
      afterBadge: T("10-Step Budget", "10 步预算 · 节奏受控"),
      beforeSummary: T("Endless probing, one-file tests, and mid-flight contract churn", "探索过久、写一个文件跑一次测试、中途漂移"),
      beforeKv: T("Unbounded", "无预算追踪"),
      afterSummary: T("1–2 Probe → 3–4 Contracts → 5–8 Parallel Build → 9–10 Verify", "1–2 探查 → 3–4 契约 → 5–8 并行写 → 9–10 统一验证"),
      afterKv: "sprint-pacing",
      before: [
        ["01", T("8 fragmented glob/read steps with zero code written", "零散 glob / read 消耗 8 步仍未落盘代码"), "drift", "warn"],
        ["02", T("Write 1 file → run 1 test → tweak 1 line", "写 1 个文件 → 跑 1 次测试 → 改 1 行"), "micro-step", "warn"],
        ["03", T("Contracts keep shifting between frontend and backend", "接口契约边写边改，前后端类型反复打架"), "rework", "warn"],
        ["04", T("25+ turns to converge with multiplied token cost", "25+ 轮才勉强收敛，Token 成本倍增"), "unbounded", "warn"],
      ],
      after: [
        ["1-2", T("Parallel read of layout, contracts, and test baseline", "全量收集上下文与测试基线"), "2/10", "good"],
        ["3-4", T("Write compilable contracts and schemas", "落盘可编译契约与接口 Schema"), "4/10", "good"],
        ["5-8", T("Parallel layered writes (no piecemeal tests)", "按层全量并行写入（禁中途碎测）"), "8/10", "good"],
        ["9-10", T("Unified verify script closes cleanly (sprint-pacing guard)", "落盘验证脚本统一收口（偏航触发 sprint-pacing）"), "10/10 PASS", "good"],
      ],
    },
    prune: {
      beforeBadge: T("240k Bloat / Lossy Compact", "240k 爆窗 / 有损压缩"),
      afterBadge: T("/ea-prune · -53% Context", "/ea-prune · 省 53%"),
      beforeSummary: T("Stale tool outputs replay every step until lossy compact drops details", "历史工具输出反复重传，触发有损 compact 丢失精确细节"),
      beforeKv: T("Cache Miss", "前缀失配"),
      afterSummary: T("Fixed watermark collapses 103 old tool outputs; dialogue spine & live tail stay intact", "固定水位线压掉 103 次旧工具输出，原文保留对话主干与活跃尾"),
      afterKv: T("EpochAnchor Safe", "EpochAnchor 安全"),
      before: [
        ["01", T("100+ historical read/shell outputs bloat context to 241k", "长会话累计 100+ 次 read/shell，上下文涨至 241k"), "bloated", "warn"],
        ["02", T("Every step replays full stale files — slower and costlier", "每步重传历史文件全文，响应变慢且成本飙升"), "slow", "warn"],
        ["03", T("Auto-compact rewrites history, dropping exact paths & flags", "触发自动 compact 重述摘要，丢失具体字段与边界"), "lossy", "warn"],
        ["04", T("Follow-up turns force re-reading files all over again", "后续追问被迫重新读文件，效率二次下滑"), "re-read", "warn"],
      ],
      after: [
        ["01", T("One-time alert at 180k tokens → run /ea-prune", "上下文达 180k 自动单次提醒 → 执行 /ea-prune"), "180k alert", "good"],
        ["02", T("8 prior turns collapse to 1-line footprints; spines stay verbatim", "历史 8 轮工具过程压缩为 1 行修改足迹，主干原文保留"), "-128k tok", "good"],
        ["03", T("verifyPruneInvariants protects live tool tail & checkpoints", "verifyPruneInvariants 保护活跃工具尾与压缩检查点"), "Fail-Safe", "good"],
        ["04", T("Fixed watermark keeps prefix unchanged for KV-Cache hits", "固定水位线前缀不变，后续回合持续命中 KV-Cache"), "KV hit", "good"],
      ],
    },
  };

  let activeScenario = "refactor";
  let replayTimer = null;
  const beforeStepsEl = document.getElementById("before-steps");
  const afterStepsEl = document.getElementById("after-steps");

  function renderStepRows(el, list, reveal) {
    if (!el) return;
    el.innerHTML = list
      .map(([idx, text, tag, tone], i) => {
        const pending = i >= reveal ? " is-pending" : "";
        const rowCls = tone === "warn" ? " is-warn-step" : " is-highlight";
        const pillCls = tone === "warn" ? " is-vermilion" : " is-forest";
        return `<div class="trace-step${rowCls}${pending}"><span class="trace-idx">${idx}</span><span>${text}</span><span class="trace-pill${pillCls}">${tag}</span></div>`;
      })
      .join("");
  }

  function renderComparison(reveal = Infinity) {
    const s = SCENARIOS[activeScenario];
    if (!s) return;
    const setText = (id, val) => {
      const n = document.getElementById(id);
      if (n) n.textContent = val;
    };
    setText("before-badge", s.beforeBadge);
    setText("after-badge", s.afterBadge);
    setText("before-summary", s.beforeSummary);
    setText("before-kv", s.beforeKv);
    setText("after-summary", s.afterSummary);
    setText("after-kv", s.afterKv);
    renderStepRows(beforeStepsEl, s.before, reveal);
    renderStepRows(afterStepsEl, s.after, reveal);
  }

  function playComparison() {
    if (replayTimer) clearInterval(replayTimer);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return renderComparison(Infinity);
    const s = SCENARIOS[activeScenario];
    const total = Math.max(s.before.length, s.after.length);
    let step = 0;
    renderComparison(0);
    replayTimer = setInterval(() => {
      step += 1;
      renderComparison(step);
      if (step >= total) {
        clearInterval(replayTimer);
        replayTimer = null;
      }
    }, 340);
  }

  document.querySelectorAll(".scenario-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeScenario = btn.dataset.scenario;
      document.querySelectorAll(".scenario-btn").forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      playComparison();
    });
  });
  const replayBtn = document.getElementById("replay-btn");
  if (replayBtn) replayBtn.addEventListener("click", playComparison);
  renderComparison(Infinity);

  // Flow Rail
  const FLOW_PHASES = {
    design: {
      title: T("DESIGN · Traced Decisions & Frozen Contracts", "DESIGN · 溯源决策与契约冻结"),
      desc: T(
        "Decide what is worth building from full user scenarios and long-term system evolution, balancing UX, architectural clarity, and reuse.",
        "从用户的完整场景和系统的长期演进判断什么值得做，在产品体验、架构优雅性和能力复用之间做取舍。"
      ),
      rules: isZh
        ? [
            "3 层溯源自主决策记入 decisions.md，仅不可逆单向门停下请用户拍板。",
            "硬红线：引入外部技能（如 npx skills）仅限安装到当前项目本地（如 .opencode/skills/），严禁全局安装。",
            "冻结 spec.md、可编译契约与互斥写目录拆分，为 BUILD 并发施工铺路。",
          ]
        : [
            "Record 3-layer traced decisions in decisions.md; pause only on irreversible one-way doors.",
            "Hard red line: external skills (e.g. npx skills) must install project-locally only, never globally.",
            "Freeze spec.md, compilable contracts, and disjoint write scopes to unlock parallel BUILD.",
          ],
      code: isZh
        ? `# 启动交付流（仅当前会话）
/ea-flow 构建发票对账工作台

# 产物约定
decisions.md   # 决策与取舍记录
spec.md        # 验收标准与互斥模块表
# 手动模式下推进：
/ea-next`
        : `# Start delivery flow (session-scoped)
/ea-flow Build invoice reconciliation workbench

# Artifacts
decisions.md   # Trade-offs & traced decisions
spec.md        # Acceptance criteria & disjoint scopes
# Advance in manual mode:
/ea-next`,
    },
    build: {
      title: T("BUILD · Parallel Implementation Across Disjoint Scopes", "BUILD · 按互斥边界并发施工"),
      desc: T(
        "Stack with /ea-sprint or /ea-team to implement contracts in parallel and verify in a single pass.",
        "可与 /ea-sprint 或 /ea-team 叠加，按契约并行实现并统一验证。"
      ),
      rules: isZh
        ? [
            "严格遵守 DESIGN 冻结的契约与互斥目录边界，不中途反复碎测。",
            "多模块场景叠加 /ea-team 并发派发 subagent（子会话独立冲刺）。",
            "复杂项目用落盘验证脚本统一收集类型、单测与集成结果，一次性根因修复。",
          ]
        : [
            "Respect frozen contracts and disjoint directory scopes; avoid piecemeal tests mid-build.",
            "Stack /ea-team for multi-module fan-out across concurrent scoped subagents.",
            "Use a file-backed verification script to collect type, unit, and integration results in one pass.",
          ],
      code: isZh
        ? `# 可选叠加并发冲刺 Profile
/ea-team

# 验证通过后主控自动进入盲评
# 仅 manual 模式需要 /ea-next`
        : `# Optional: stack concurrent sprint profile
/ea-team

# Lead advances to BLIND_AUDIT automatically once verified
# Only manual mode requires /ea-next`,
    },
    "blind-audit": {
      title: T("BLIND_AUDIT · Independent Source-Free Audit", "BLIND_AUDIT · 禁源码视角独立盲评"),
      desc: T(
        "Evaluate delivered value independently from user and technical entrypoints to catch gaps specs and unit tests missed.",
        "从用户体验和技术质量独立判断交付价值，发现需求、设计和测试都可能遗漏的场景。"
      ),
      rules: isZh
        ? [
            "硬红线：派盲评子 Agent 时不透露内部源码、实现理由与历史讨论。",
            "插件自动不向子会话注入 Flow 指令，配合提示词约束减少上下文泄露（非底层沙箱）。",
            "给出可复现步骤和影响；按需写入 rounds/r{n}/audit.md。",
          ]
        : [
            "Hard red line: withhold source code, rationale, and prior discussion from blind auditors.",
            "Plugin automatically omits Flow directives from subagents to reduce context leakage.",
            "Report reproducible steps and impact; optionally write rounds/r{n}/audit.md.",
          ],
      code: isZh
        ? `# 主控记录盲评计数并自动进入 TRIAGE
# 如需手动更正计数：
/ea-audit 1 0 2`
        : `# Lead records counts and enters TRIAGE automatically
# Override counts manually if needed:
/ea-audit 1 0 2`,
    },
    triage: {
      title: T("TRIAGE · Root-Cause Routing & Convergence", "TRIAGE · 根因归类与三路收敛"),
      desc: T(
        "No surface patching: route cleanly to SHIP, next-round DESIGN, or an isolated SPIKE experiment based on root causes.",
        "禁止表层打补丁，按根因决定进入 SHIP、开启下一轮回流 DESIGN，或启动 SPIKE 范式实验。"
      ),
      rules: isZh
        ? [
            "P0 = 0 且 P1 = 0 → 执行 /ea-next 进入 SHIP 收口。",
            "存在常规 P0/P1 → 执行 /ea-next 自动递增轮次，回流下一轮 DESIGN。",
            "遇到结构性天花板 → 启动独立 git worktree 的 SPIKE 范式实验。",
          ]
        : [
            "P0 = 0 and P1 = 0 → advance to SHIP for final cleanup and delivery.",
            "Actionable P0/P1 → increment round and return to DESIGN to fix root causes.",
            "Structural ceiling → branch into an isolated git worktree SPIKE experiment.",
          ],
      code: isZh
        ? `# 可选：手动记录计数并推进
/ea-audit 0 0
/ea-next   # → SHIP

# 或遇到架构瓶颈时启动实验旁路
/ea-spike 用 SSE 替代轮询 | 延迟 < 100ms`
        : `# Optional: record counts and advance
/ea-audit 0 0
/ea-next   # → SHIP

# Or launch an isolated experiment on architectural ceilings
/ea-spike Replace polling with SSE | latency < 100ms`,
    },
    spike: {
      title: T("SPIKE · Isolated Worktree Experiment", "SPIKE · 独立 Worktree 范式实验旁路"),
      desc: T(
        "Logs hypothesis and win metric with a 6-step budget. The agent creates an isolated git worktree, validates, and cleans up.",
        "插件记录实验假设与指标，默认预算 6 步。由 Agent 创建独立 worktree，完成验证后清理。"
      ),
      rules: isZh
        ? [
            "硬红线：必须在独立 git worktree 与实验分支开展，不污染主工作区。",
            "预设量化胜出指标与默认 6 步预算（配套 sprint-pacing 追踪）。",
            "结论写入 spikes/s{n}.md，结束后可回到下一轮 DESIGN。",
          ]
        : [
            "Hard red line: run in a dedicated git worktree and branch without dirtying the main tree.",
            "Pre-declared quantitative win metric with a 6-step budget tracked by sprint-pacing.",
            "Write findings to spikes/s{n}.md, then return to next-round DESIGN.",
          ],
      code: isZh
        ? `/ea-spike 替换为增量索引 | 查询 < 20ms
# 报告路径：spikes/s1.md
# 预算：6 步（第 6 步提醒收口）
/ea-next`
        : `/ea-spike Switch to incremental index | query < 20ms
# Report: spikes/s1.md
# Budget: 6 steps (closing reminder at step 6)
/ea-next`,
    },
    ship: {
      title: T("SHIP · Cleanup & Final Delivery", "SHIP · 清理收口与最终交付"),
      desc: T(
        "Remove temporary scripts, dead code, and stale TODOs, sync docs, and run final verification.",
        "清除临时脚本、死代码与过时 TODO，同步对外文档并完成最终验证交付。"
      ),
      rules: isZh
        ? [
            "删除构建与验证期间产生的临时脚本与孤立文件。",
            "核对 README、USAGE 与变更接口完全同步。",
            "默认由主控在验证通过后关闭工作流。",
          ]
        : [
            "Delete temporary build/verification scripts and orphaned files.",
            "Verify README, docs, and changed public contracts are fully synced.",
            "Lead closes the flow automatically after final verification passes.",
          ],
      code: isZh
        ? `# 仅 manual 模式需要手动收口
/ea-next
# → [effective-agents] 交付工作流已完成（SHIP 收口）`
        : `# Only manual mode requires explicit close
/ea-next
# → [effective-agents] Delivery flow completed (SHIP)`,
    },
  };

  function renderFlow(phase) {
    const data = FLOW_PHASES[phase] || FLOW_PHASES.design;
    const t = document.getElementById("flow-title");
    const d = document.getElementById("flow-desc");
    const r = document.getElementById("flow-rules");
    const c = document.getElementById("flow-code");
    if (t) t.textContent = data.title;
    if (d) d.textContent = data.desc;
    if (r) r.innerHTML = data.rules.map((x) => `<li>${x}</li>`).join("");
    if (c) c.textContent = data.code;
  }

  document.querySelectorAll(".flow-node").forEach((node) => {
    node.addEventListener("click", () => {
      document.querySelectorAll(".flow-node").forEach((n) => n.setAttribute("aria-selected", String(n === node)));
      renderFlow(node.dataset.phase);
    });
  });
  renderFlow("design");

  // Runtime Guard Inspector
  const GUARDS = {
    serial: {
      kvs: isZh
        ? [
            ["触发条件", "连续 >=2 步纯只读低效 / 大文件串行读 / 重复读同一未分页文件 >=3 次"],
            ["级别与冷却", "Level 1 · 受冷却步数保护，不重复刷屏"],
            ["自动豁免", ">=3 并行工具、分页切片读取（offset/limit 递增）"],
            ["注入位置", "event.messages[tail]（不写入持久化历史）"],
          ]
        : [
            ["Trigger", ">=2 consecutive low-density read-only steps or >=3 unpaginated re-reads of the same file"],
            ["Level & Cooldown", "Level 1 · Protected by cooldown steps to prevent spam"],
            ["Auto-Exempt", ">=3 parallel tools or advancing paginated slices (offset/limit)"],
            ["Injection", "event.messages[tail] (never persisted to history)"],
          ],
      snippet: isZh
        ? `<system-reminder source="effective-agents" pattern="serial-exploration" level="1">
检测到连续串行只读探查。请在同一回合内并行读取剩余关联目录、入口与类型契约，
按新发现成批补查，证据充分后完成当前任务，不必转入实现。
</system-reminder>`
        : `<system-reminder source="effective-agents" pattern="serial-exploration" level="1">
Detected consecutive serial read-only probing. Batch remaining related files, entrypoints,
and contracts in parallel in the next turn, then conclude once evidence is sufficient.
</system-reminder>`,
    },
    patch: {
      kvs: isZh
        ? [
            ["触发条件", "连续 >=2 步（或 >=4 步无错升级 L2）碎片化小改与零散执行"],
            ["级别与冷却", "Level 1 → Level 2 严格升级"],
            ["自动豁免", "健康 1 文件 edit → 通过测试闭环、>=3 并行写入、落盘批处理脚本"],
            ["注入位置", "event.messages[tail]（不修改静态 event.system）"],
          ]
        : [
            ["Trigger", ">=2 consecutive fragmented micro-steps (escalates to L2 at >=4 steps)"],
            ["Level & Cooldown", "Strict Level 1 → Level 2 escalation with cooldown"],
            ["Auto-Exempt", "Healthy 1-file edit → passing test, >=3 parallel writes, or batch scripts"],
            ["Injection", "event.messages[tail] (never mutates static event.system)"],
          ],
      snippet: isZh
        ? `<system-reminder source="effective-agents" pattern="micro-patching" level="1">
检测到连续碎片化微调。请暂停逐行试探，一次性列出受影响的所有定义、调用方与测试，
在同一批次内并行完成修改再统一验证。
</system-reminder>`
        : `<system-reminder source="effective-agents" pattern="micro-patching" level="1">
Detected consecutive micro-patching. Pause line-by-line edits, update all affected definitions,
callers, and tests in one parallel batch, then run unified verification.
</system-reminder>`,
    },
    retry: {
      kvs: isZh
        ? [
            ["触发条件", "连续失败 >=2 步、4 步内至少 2 次失败且当前步失败、或重复写同一目标/跑同一命令 >=3 次"],
            ["级别与冷却", "Level 2 · 同级提醒受冷却限制"],
            ["降噪机制", "忽略只读 shell 巡检输出中的 error 字样，仅认真实非零退出码或失败信号"],
            ["注入位置", "event.messages[tail]（新用户回合自动清零残留状态）"],
          ]
        : [
            ["Trigger", ">=2 consecutive failures, >=2 failures in 4 steps, or >=3 repeated writes/commands"],
            ["Level & Cooldown", "Level 2 · Rate-limited by cooldown"],
            ["Noise Reduction", "Ignores harmless 'error' strings in read-only shell output; checks real exit codes"],
            ["Injection", "event.messages[tail] (resets cleanly on new user turn)"],
          ],
      snippet: isZh
        ? `<system-reminder source="effective-agents" pattern="retry-loop" level="2">
检测到重复/交替报错循环。停止在表层打补丁，退一步核对领域模型、接口契约与前置假设，
定位根因后一次性重写修复。
</system-reminder>`
        : `<system-reminder source="effective-agents" pattern="retry-loop" level="2">
Detected repeated or alternating failure loop. Stop patching symptoms — step back, audit
the domain model, contract, and assumptions, then fix the root cause in one clean pass.
</system-reminder>`,
    },
    drift: {
      kvs: isZh
        ? [
            ["触发条件", "连续 >=4 步低效且窗口内零写入（长期空转未收敛）"],
            ["级别与冷却", "Level 2 · 强提醒要求立刻收束"],
            ["自动豁免", "正常批量读写或复合批处理工具（execute / browser_batch / subagent）"],
            ["注入位置", "event.messages[tail]"],
          ]
        : [
            ["Trigger", ">=4 consecutive low-efficiency steps with zero writes in window"],
            ["Level & Cooldown", "Level 2 · Strong convergence nudge"],
            ["Auto-Exempt", "Parallel read/write batches or compound tools (execute / browser_batch / subagent)"],
            ["Injection", "event.messages[tail]"],
          ],
      snippet: isZh
        ? `<system-reminder source="effective-agents" pattern="stalled-drift" level="2">
连续多步低效。请围绕未解决问题并行补证或批量验证，证据充分就给结论。
无需为了证明进展而写代码。
</system-reminder>`
        : `<system-reminder source="effective-agents" pattern="stalled-drift" level="2">
Multiple low-efficiency steps without convergence. Gather remaining evidence in parallel
and deliver a clear answer once ready — no need to write code just to show progress.
</system-reminder>`,
    },
    pacing: {
      kvs: isZh
        ? [
            ["触发条件", "冲刺过半仍无写入，或触达预算未收口。SPIKE 只提醒总预算"],
            ["级别与冷却", "Level 1（过半预警）→ Level 2（触达预算提醒收口）"],
            ["子会话策略", "sprint-team 子会话独立计算冲刺预算，不递归分派"],
            ["注入位置", "event.messages[tail]"],
          ]
        : [
            ["Trigger", "Past halfway with zero writes, or reaching step budget without closing (SPIKE tracks total budget)"],
            ["Level & Cooldown", "Level 1 (halfway warning) → Level 2 (budget ceiling closeout)"],
            ["Subagent Policy", "sprint-team workers track their own sprint budget with no recursive fan-out"],
            ["Injection", "event.messages[tail]"],
          ],
      snippet: isZh
        ? `<system-reminder source="effective-agents" pattern="sprint-pacing" level="1">
[sprint-pacing] 当前已用 5/10 步且尚未落盘写入。请立即结束探查，
落盘契约并按层全量并行写入实现，为第 9–10 步统一验证预留预算。
</system-reminder>`
        : `<system-reminder source="effective-agents" pattern="sprint-pacing" level="1">
[sprint-pacing] 5/10 steps used with zero writes. End exploration now, write contracts
and parallel implementation layers, and reserve steps 9–10 for unified verification.
</system-reminder>`,
    },
    flat: {
      kvs: isZh
        ? [
            ["触发条件", "连续 >=3 个工具步骤的总输入 Token（raw+cache）完全不变"],
            ["级别与定位", "Level 2 · 出站上下文完整性运行时哨兵"],
            ["典型根因", "上游截断、旧剪枝状态错位或工具结果未回传模型"],
            ["防护联动", "终端弹出 Toast 告警并引导检查 /ea-prune off 或压缩状态"],
          ]
        : [
            ["Trigger", ">=3 consecutive tool steps where total input tokens (raw+cache) stay completely flat"],
            ["Level & Role", "Level 2 · Runtime outbound context-integrity sentinel"],
            ["Typical Causes", "Upstream truncation, stale prune state, or dropped tool outputs"],
            ["Mitigation", "Fires a TUI toast warning and prompts checking /ea-prune off or compaction state"],
          ],
      snippet: isZh
        ? `[EA Guard · flat-input] 连续 3 个工具步总输入锁定不变（23,017 tok）。
请检查是否存在旧剪枝规则或上游上下文截断；执行 /ea-prune off 可立即恢复原始视图。`
        : `[EA Guard · flat-input] Total input stayed flat at 23,017 tok across 3 consecutive tool steps.
Check for stale prune state or upstream truncation; run /ea-prune off to restore full context.`,
    },
  };

  function renderGuard(key) {
    const g = GUARDS[key] || GUARDS.serial;
    const kvs = document.getElementById("guard-kvs");
    const sn = document.getElementById("guard-snippet");
    if (kvs) {
      kvs.innerHTML = g.kvs.map(([k, v]) => `<div class="kv-item"><span>${k}</span><strong>${v}</strong></div>`).join("");
    }
    if (sn) sn.textContent = g.snippet;
  }

  document.querySelectorAll(".guard-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".guard-btn").forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      renderGuard(btn.dataset.guard);
    });
  });
  renderGuard("serial");

  // Interactive Telemetry Observatory Showcase (Sanitized representative dataset)
  const OBS_SLICE = {
    all: {
      spt: 5.4, sptD: -1.8, tps: 3.74, tpsD: +0.62, micro: 7.4, microD: -2.1,
      writeAvg: "2.5k", writeP90: "7.8k", cache: 78.6, cacheD: +6.4, cost: "28.4k",
      saved: "-412k", uplift: "57%", mttr: T("1.2 steps", "1.2 步"), reas: "32.8%",
      arch: [
        ["12-24", 64, 15, 7, 11, 3, T("611 st", "611步")],
        ["12-23", 67, 17, 4, 9, 3, T("1.2k st", "1.2k步")],
        ["12-22", 61, 13, 8, 14, 4, T("2.5k st", "2.5k步")],
        ["12-21", 55, 14, 12, 14, 5, T("420 st", "420步")],
      ],
      trendDay: [["12-20", 8.2, 14.5, 62], ["12-21", 7.1, 11.8, 66], ["12-22", 6.3, 9.2, 72], ["12-23", 5.6, 7.9, 76], ["12-24", 5.1, 7.1, 79]],
      trend6h: [["23 06h", 6.8, 9.4, 71], ["23 12h", 5.9, 8.1, 74], ["23 18h", 6.1, 8.5, 75], ["24 00h", 5.4, 7.6, 77], ["24 06h", 4.8, 6.8, 80]],
    },
    gemini: {
      spt: 4.9, sptD: -2.3, tps: 3.87, tpsD: +0.74, micro: 7.1, microD: -1.9,
      writeAvg: "2.6k", writeP90: "8.1k", cache: 74.9, cacheD: +5.5, cost: "31.3k",
      saved: "-286k", uplift: "61%", mttr: T("1.2 steps", "1.2 步"), reas: "33.3%",
      arch: [
        ["Model A · MAIN", 62, 18, 6, 10, 4, T("1.9k st", "1.9k步")],
        ["Model A · SUB", 66, 12, 8, 12, 2, T("1.1k st", "1.1k步")],
        [T("12-24 24h", "12-24 近24h"), 65, 16, 7, 9, 3, T("611 st", "611步")],
        [T("12-22 Base", "12-22 基线"), 60, 13, 9, 14, 4, T("2.5k st", "2.5k步")],
      ],
      trendDay: [["12-20", 7.8, 12.1, 59], ["12-21", 6.9, 10.4, 62], ["12-22", 5.8, 8.6, 72], ["12-24", 4.9, 7.1, 75]],
      trend6h: [["22 18h", 6.2, 9.1, 70], ["24 00h", 5.3, 7.8, 73], ["24 06h", 4.6, 6.9, 76], ["24 12h", 4.4, 6.4, 78]],
    },
    astra: {
      spt: 5.8, sptD: -1.2, tps: 3.62, tpsD: +0.41, micro: 3.8, microD: -1.5,
      writeAvg: "2.2k", writeP90: "6.4k", cache: 84.2, cacheD: +7.8, cost: "22.9k",
      saved: "-126k", uplift: "52%", mttr: T("1.1 steps", "1.1 步"), reas: "28.4%",
      arch: [
        ["Model B · MAIN", 68, 18, 4, 8, 2, T("2.4k st", "2.4k步")],
        ["Model B · SUB", 65, 16, 4, 12, 3, T("950 st", "950步")],
        [T("12-23 Full", "12-23 全天"), 68, 18, 4, 9, 1, T("2.8k st", "2.8k步")],
        [T("12-22 Base", "12-22 基线"), 63, 15, 6, 13, 3, T("560 st", "560步")],
      ],
      trendDay: [["12-20", 7.4, 7.2, 74], ["12-21", 6.6, 5.8, 78], ["12-22", 6.1, 4.9, 81], ["12-23", 5.8, 3.8, 84]],
      trend6h: [["23 00h", 6.4, 4.5, 81], ["23 06h", 6.0, 4.1, 83], ["23 12h", 5.5, 3.6, 85], ["23 18h", 5.2, 3.4, 86]],
    },
  };
  const OBS_RADAR = [
    {
      status: "live",
      title: T("Observatory Refactor & North Star Metrics", "Observatory 重构与北极星指标"),
      model: "Model A", role: "main", spt: T("4.2 st/turn", "4.2步/轮"), tps: "4.1t/s", strip: "BBBWBBBBWBBWBBBWBBWBL",
    },
    {
      status: "recent",
      title: T("↳ Concurrent Worker · Contracts & Tests Batch", "↳ 并发子任务 · 契约与单测批量写入"),
      model: "Model A", role: "sub", spt: T("3.5 st/turn", "3.5步/轮"), tps: "4.6t/s", strip: "BBBBWBBBBWWBBBBWBL",
    },
    {
      status: "alert",
      title: T("Cross-Epoch Regression Audit (Stopped by Guard)", "跨压缩周期回归排查（已由守卫止损）"),
      model: "Model B", role: "main", spt: T("9.4 st/turn", "9.4步/轮"), tps: "1.8t/s", strip: "BMMMRRMMRRBBBWBBWBL",
    },
  ];
  const STRIP_HEX = { B: "#34d399", W: "#22d3ee", M: "#e8b243", R: "#f26444", L: "#64748b" };
  const obsState = { model: "all", role: "all", gran: "day", clean: true };

  function sparkSvg(vals, col) {
    const max = Math.max(...vals, 1), min = Math.min(...vals, 0), span = Math.max(1e-6, max - min);
    const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * 50 + 2).toFixed(1)},${(18 - ((v - min) / span) * 14).toFixed(1)}`).join(" ");
    return `<svg class="obs-kpi-spark" viewBox="0 0 54 20"><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function renderObservatory() {
    const insEl = document.getElementById("obs-insight");
    if (!insEl) return;
    const base = OBS_SLICE[obsState.model] || OBS_SLICE.all;
    const roleMult = obsState.role === "sub" ? 0.88 : obsState.role === "main" ? 1.06 : 1;
    const noisePenalty = obsState.clean ? 0 : 1;
    const spt = +(base.spt * roleMult + noisePenalty * 2.4).toFixed(1);
    const micro = +(base.micro + noisePenalty * 6.8).toFixed(1);
    const cache = +(base.cache - noisePenalty * 3.1).toFixed(1);
    const tps = +(base.tps - noisePenalty * 0.65).toFixed(2);
    const scope = `${obsState.model === "all" ? T("All Models", "全部模型") : obsState.model === "gemini" ? "Model A" : "Model B"} · ${obsState.role === "all" ? "MAIN+SUB" : obsState.role.toUpperCase()} · ${obsState.gran === "6h" ? T("6-Hour", "6小时粒度") : T("Daily", "按天")}`;

    insEl.className = `obs-insight${noisePenalty ? " is-warn" : ""}`;
    insEl.innerHTML = isZh
      ? `<span><strong>自动洞察</strong> · ${scope}：每轮 <strong>${spt} 步</strong>（${spt <= 6 ? "健康" : "偏高"}），单工具碎步率 <strong>${micro}%</strong>，写步均出 <strong>${base.writeAvg}</strong>，Cache <strong>${cache}%</strong>，单位成本 <strong>${base.cost}</strong> RawIn/1kOut。</span>` +
        `<span class="obs-insight-chips"><span class="obs-chip is-good">守卫改善率 ${base.uplift}</span>` +
        (obsState.clean ? `<span class="obs-chip">已过滤自动/短任务</span>` : `<span class="obs-chip is-warn">含自动批跑噪点</span>`) + `</span>`
      : `<span><strong>Auto Insight</strong> · ${scope}: <strong>${spt} steps/turn</strong> (${spt <= 6 ? "healthy" : "elevated"}), 1-tool micro-step <strong>${micro}%</strong>, write avg <strong>${base.writeAvg}</strong>, Cache <strong>${cache}%</strong>, unit cost <strong>${base.cost}</strong> RawIn/1kOut.</span>` +
        `<span class="obs-insight-chips"><span class="obs-chip is-good">Guard Uplift ${base.uplift}</span>` +
        (obsState.clean ? `<span class="obs-chip">Auto/Short Filtered</span>` : `<span class="obs-chip is-warn">Includes Auto-Batch Noise</span>`) + `</span>`;

    const trend = obsState.gran === "6h" ? base.trend6h : base.trendDay;
    const sptVals = trend.map((d) => d[1] + noisePenalty * 2);
    const microVals = trend.map((d) => d[2] + noisePenalty * 6);
    const cacheVals = trend.map((d) => d[3] - noisePenalty * 3);
    const kpisEl = document.getElementById("obs-kpis");
    const kpiCards = [
      ["Steps / Turn ↓", T(`${spt}`, `${spt} 步`), `${base.sptD}`, true, sptVals, "#34d399", T("Delivery convergence", "交付收敛节奏")],
      ["Tools / Step ↑", `${tps}`, `+${base.tpsD}`, true, [2.6, 3.0, 3.3, 3.6, tps], "#34d399", T("Parallel batch density", "工具并发批处理")],
      [T("1-Tool Micro-Step ↓", "单工具碎步率 ↓"), `${micro}%`, `${base.microD}%`, !noisePenalty, microVals, "#e8b243", T(`MTTR ${base.mttr}`, `止损 MTTR ${base.mttr}`)],
      [T("Write Avg / P90 ↑", "写步均出 / P90 ↑"), `${base.writeAvg}/${base.writeP90}`, "+14%", true, [1.8, 2.0, 2.2, 2.5, 2.6], "#22d3ee", T(`Reasoning ${base.reas}`, `思考占比 ${base.reas}`)],
      [T("Cache & Unit Cost", "Cache & 单位成本"), `${cache}%`, `+${base.cacheD}%`, true, cacheVals, "#34d399", `${base.cost} RawIn/1kOut`],
      [T("Prune & Guard ROI", "EA 剪枝 & 守卫"), base.saved, T(`Uplift ${base.uplift}`, `改善 ${base.uplift}`), true, [120, 190, 260, 340, 412], "#f26444", T("Lossless tokens saved", "无损剪枝节省 Token")],
    ];
    kpisEl.innerHTML = kpiCards.map(([lbl, val, delta, good, arr, col, sub]) =>
      `<div class="obs-kpi" style="--kpi-accent:${col}"><div class="obs-kpi-top"><span>${lbl}</span><span class="obs-kpi-delta ${good ? "good" : "bad"}">${delta}</span></div><div class="obs-kpi-mid"><span class="obs-kpi-val">${val}</span>${sparkSvg(arr, col)}</div><div class="obs-kpi-sub">${sub}</div></div>`
    ).join("");

    const archEl = document.getElementById("obs-arch");
    archEl.innerHTML = base.arch.map(([label, b, w, m, r, l, cnt]) => {
      const mb = Math.max(20, b - noisePenalty * 14);
      const mm = m + noisePenalty * 14;
      return `<div class="obs-arch-row"><span class="mono" style="color:#cfd8ea">${label}</span>` +
        `<div class="obs-arch-bar"><div style="width:${mb}%;background:#34d399" title="${T("Batch", "批处理")} ${mb}%"></div><div style="width:${w}%;background:#22d3ee" title="${T("Write", "写入")} ${w}%"></div><div style="width:${mm}%;background:#e8b243" title="${T("Micro", "碎步")} ${mm}%"></div><div style="width:${r}%;background:#f26444" title="${T("Retry", "重试")} ${r}%"></div><div style="width:${l}%;background:#64748b" title="${T("Light", "轻交互")} ${l}%"></div></div>` +
        `<span class="mono" style="text-align:right;color:#8f9bb8">${cnt}</span></div>`;
    }).join("");

    const trendTitle = document.getElementById("obs-trend-title");
    if (trendTitle) trendTitle.textContent = obsState.gran === "6h" ? T("6-HOUR TREND (INFLECTION VIEW)", "6 小时精细走势（拐点定位）") : T("DAILY NORTH STAR TREND", "每日北极星走势");
    const trendEl = document.getElementById("obs-trend");
    const W = 460, H = 138, pL = 28, pR = 16, pT = 14, pB = 22, pw = W - pL - pR, ph = H - pT - pB;
    const xOf = (i) => pL + ((i + 0.5) / trend.length) * pw;
    const sptPts = trend.map((d, i) => `${xOf(i).toFixed(1)},${(pT + ph - (Math.min(12, d[1] + noisePenalty * 2) / 12) * ph).toFixed(1)}`).join(" ");
    const micPts = trend.map((d, i) => `${xOf(i).toFixed(1)},${(pT + ph - (Math.min(35, d[2] + noisePenalty * 6) / 35) * ph).toFixed(1)}`).join(" ");
    const cacPts = trend.map((d, i) => `${xOf(i).toFixed(1)},${(pT + ph - ((d[3] - noisePenalty * 3) / 100) * ph).toFixed(1)}`).join(" ");
    const xLbls = trend.map((d, i) => `<text x="${xOf(i).toFixed(1)}" y="${H - 5}" text-anchor="middle" fill="#8f9bb8" font-size="10" class="mono">${d[0]}</text>`).join("");
    trendEl.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:138px;display:block;">` +
      `<line x1="${pL}" y1="${pT + ph}" x2="${W - pR}" y2="${pT + ph}" stroke="rgba(255,255,255,0.16)"/>` +
      `<polyline points="${cacPts}" fill="none" stroke="#22d3ee" stroke-width="1.6" opacity="0.85"/>` +
      `<polyline points="${sptPts}" fill="none" stroke="#34d399" stroke-width="2.2"/>` +
      `<polyline points="${micPts}" fill="none" stroke="#e8b243" stroke-width="1.8" stroke-dasharray="3,2"/>` +
      xLbls + `</svg>`;

    const radarEl = document.getElementById("obs-radar");
    const radarList = OBS_RADAR.filter((it) => obsState.role === "all" || it.role === obsState.role);
    radarEl.innerHTML = radarList.map((it) =>
      `<div class="obs-radar-item"><div class="obs-radar-top"><span class="obs-dot ${it.status}"></span><span>${it.title}</span></div>` +
      `<div class="obs-radar-meta"><span>${it.model}</span><span>${it.spt}</span><span>${it.tps}</span></div>` +
      `<div class="obs-mini-strip">${[...it.strip].map((c) => `<span style="background:${STRIP_HEX[c]}"></span>`).join("")}</div></div>`
    ).join("");
  }

  document.querySelectorAll(".obs-model-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      obsState.model = btn.dataset.model;
      document.querySelectorAll(".obs-model-btn").forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      renderObservatory();
    });
  });
  document.querySelectorAll(".obs-role-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      obsState.role = btn.dataset.role;
      document.querySelectorAll(".obs-role-btn").forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      renderObservatory();
    });
  });
  document.querySelectorAll(".obs-gran-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      obsState.gran = btn.dataset.gran;
      document.querySelectorAll(".obs-gran-btn").forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      renderObservatory();
    });
  });
  const obsNoiseBtn = document.getElementById("obs-noise-btn");
  if (obsNoiseBtn) {
    obsNoiseBtn.addEventListener("click", () => {
      obsState.clean = !obsState.clean;
      obsNoiseBtn.setAttribute("aria-pressed", String(obsState.clean));
      obsNoiseBtn.textContent = obsState.clean ? T("✓ Auto/Short Filtered", "✓ 已过滤自动/短任务") : T("Include Auto/Short Runs", "包含自动/短任务");
      renderObservatory();
    });
  }
  renderObservatory();
})();
