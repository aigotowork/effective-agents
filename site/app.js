(function () {
  const root = document.documentElement;

  document.querySelectorAll('[role="tablist"]').forEach((list) => {
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    tabs.forEach((tab, i) => {
      tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1;
      tab.addEventListener('click', () => {
        tabs.forEach((item) => { item.tabIndex = item === tab ? 0 : -1; });
      });
      tab.addEventListener('keydown', (event) => {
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
    copyInstallBtn.textContent = "复制命令";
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
      copyInstallBtn.textContent = copied ? "已复制" : "请手动复制";
      copyTimer = setTimeout(resetCopy, copied ? 1500 : 4000);
    });
  }

  // Hero: Example OpenCode Session Trace Inspector
  const TRACE_MODES = {
    standard: {
      toolsMetric: "1.5 → <em>6.25</em>",
      stepsMetric: "18 → <em>9 步</em>",
      meta: "CMD: /effective-agents standard<br/>SYSTEM: baseline.md (static)<br/>SUBAGENT: standard",
      kvLabel: "Friendly (Static Prefix)",
      reminderTitle: "Ephemeral messages-tail · 未持久化",
      reminderBody: "仅在连续低效或报错循环时追加 80–150 token &lt;system-reminder&gt;，健康闭环自动豁免。",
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
      toolsMetric: "Budget <em>10 步</em>",
      stepsMetric: "Pacing <em>ON</em>",
      meta: "CMD: /effective-agents sprint<br/>SYSTEM: baseline + sprint.md<br/>GUARD: sprint-pacing L1/L2",
      kvLabel: "Friendly (Sprint Static)",
      reminderTitle: "sprint-pacing · 步数预算追踪",
      reminderBody: "过半（5/10 步）仍零写入触发 L1；触达 10/10 步未收口触发 L2 提醒收束。",
      groups: [
        {
          ts: "STEP 1-2",
          title: "Batch 1: Full context & test baseline",
          tone: "emerald",
          collapsed: false,
          items: [
            "glob src/**/* + read package.json",
            "read entrypoints, types, schemas in parallel",
          ],
        },
        {
          ts: "STEP 3-8",
          title: "Batch 2: Contracts → Layer-wide parallel writes",
          tone: "ochre",
          collapsed: false,
          items: [
            "write domain/contracts.ts (compilable)",
            "parallel write services/* + handlers/*",
            "shell scripts/verify-all.mjs (single pass)",
          ],
        },
      ],
    },
    team: {
      toolsMetric: "Lead <em>8 轮</em>",
      stepsMetric: "Child <em>auto-std</em>",
      meta: "CMD: /effective-agents team<br/>SYSTEM: baseline + sprint-team.md<br/>SUBAGENT: auto-downgraded",
      kvLabel: "Friendly (Lead / Child Split)",
      reminderTitle: "防递归拆分保护 · Subagent 自动降级",
      reminderBody: "主会话锁契约并按互斥目录并发派发 subagent；子会话自动降级为 standard 专注施工。",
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
            "subagent(api/) → standard profile",
            "subagent(ui/) → standard profile",
            "subagent(tests/) → standard profile",
            "lead shell(verify-all.mjs) → PASS",
          ],
        },
      ],
    },
    flow: {
      toolsMetric: "5 阶段 <em>+ SPIKE</em>",
      stepsMetric: "<em>上下文隔离</em>",
      meta: "CMD: /effective-agents flow &lt;目标&gt;<br/>STATE: .ea/flow.json (persisted)<br/>SKILLS: project-local only",
      kvLabel: "Friendly (Phase-Scoped)",
      reminderTitle: "红线约束 · 本地技能 & 盲评隔离",
      reminderBody: "外部技能仅限装当前项目本地（严禁全局）；Flow 指令不注入子会话以减少盲评上下文污染。",
      groups: [
        {
          ts: "DESIGN → BUILD",
          title: "Freeze .ea/spec.md & build in parallel",
          tone: "ochre",
          collapsed: false,
          items: [
            "write .ea/decisions.md + .ea/spec.md",
            "parallel build + unified verification script",
          ],
        },
        {
          ts: "AUDIT → TRIAGE",
          title: "Blind audit → P0/P1 gate or SPIKE",
          tone: "emerald",
          collapsed: false,
          items: [
            "clean subagent (no Flow prompt) → .ea/rounds/r1/audit.md",
            "/effective-agents flow next → TRIAGE",
            "/effective-agents flow audit p0=0 p1=0",
            "/effective-agents flow next → SHIP",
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
      standard: ["历史 tools/step", "T1+T4 · 步数"],
      sprint: ["单 Agent 预算", "节奏提醒"],
      team: ["主 Agent 预算", "子 Agent 模式"],
      flow: ["项目交付流", "盲评范围"],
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

  // Section 2: Before / After Execution Comparison Theater
  const SCENARIOS = {
    refactor: {
      beforeBadge: "逐文件处理",
      afterBadge: "批量处理",
      beforeSummary: "单文件串行读写，上下文反复重传",
      beforeKv: "串行示例",
      afterSummary: "并行读取关联模块 + 同步批量修改一次过测",
      afterKv: "并行示例",
      before: [
        ["01", "read(src/a.js) — 读完一个先想一下", "1 tool", "warn"],
        ["02", "edit(src/a.js) — 只改导出名，未看调用方", "1 tool", "warn"],
        ["03", "shell(npm test) — 报调用方引用失败", "fail", "warn"],
        ["04", "read(src/b.js) → edit(src/b.js) → 再跑测试", "fragmented", "warn"],
        ["05", "read(src/c.js) → edit(src/c.js) → 再次验证", "retry", "warn"],
      ],
      after: [
        ["01", "并行 read(a.js, b.js, c.js, tests) 摸清全局", "4 parallel", "good"],
        ["02", "一次性同步修改定义与全部调用方", "batch write", "good"],
        ["03", "shell(npm test) 一次通过（健康闭环豁免）", "PASS", "good"],
      ],
    },
    loop: {
      beforeBadge: "重复失败死循环",
      afterBadge: "L2 尾部熔断止损",
      beforeSummary: "围着报错行反复打补丁，从未回到领域模型",
      beforeKv: "无熔断",
      afterSummary: "窗口交替报错命中 retry-loop，停手重构根因",
      afterKv: "L2 tail guard",
      before: [
        ["01", "edit(service.js) — 修补表层报错", "patch", "warn"],
        ["02", "shell(npm test) — 依旧失败（隐式非零退出）", "fail", "warn"],
        ["03", "edit(service.js) — 再加一层 if 兜底", "patch", "warn"],
        ["04", "shell(npm test) — 换个地方继续挂", "fail", "warn"],
        ["05", "继续试探性微调，消耗 8+ 轮未收敛", "thrashing", "warn"],
      ],
      after: [
        ["01", "4 步内交替失败 >=2 次 → 命中 retry-loop (L2)", "L2 breaker", "warn"],
        ["02", "尾部追加 &lt;system-reminder&gt;（不污染持久化历史）", "messages-tail", "good"],
        ["03", "退一步审视领域模型，并行重写契约与实现", "root-cause", "good"],
        ["04", "单次验证脚本收集全量结果并通过", "PASS", "good"],
      ],
    },
    sprint: {
      beforeBadge: "边想边写 · 25+ 轮",
      afterBadge: "10 步预算 · 节奏受控",
      beforeSummary: "探索过久、写一个文件跑一次测试、中途漂移",
      beforeKv: "无预算追踪",
      afterSummary: "1–2 探查 → 3–4 契约 → 5–8 并行写 → 9–10 统一验证",
      afterKv: "sprint-pacing",
      before: [
        ["01", "零散 glob / read 消耗 8 步仍未落盘代码", "drift", "warn"],
        ["02", "写 1 个文件 → 跑 1 次测试 → 改 1 行", "micro-step", "warn"],
        ["03", "接口契约边写边改，前后端类型反复打架", "rework", "warn"],
        ["04", "25+ 轮才勉强收敛，Token 成本倍增", "unbounded", "warn"],
      ],
      after: [
        ["1-2", "全量收集上下文与测试基线", "2/10", "good"],
        ["3-4", "落盘可编译契约与接口 Schema", "4/10", "good"],
        ["5-8", "按层全量并行写入（禁中途碎测）", "8/10", "good"],
        ["9-10", "落盘验证脚本统一收口（偏航触发 sprint-pacing）", "10/10 PASS", "good"],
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

  // Section 3: Flow Rail
  const FLOW_PHASES = {
    design: {
      title: "DESIGN · 溯源决策与契约冻结",
      desc: "从用户场景与契约出发完成自主决策，按需引入外部技能，落盘可编译契约与互斥模块表。",
      rules: [
        "3 层溯源自主决策记入 .ea/decisions.md，仅不可逆单向门停下请用户拍板。",
        "硬红线：引入外部技能（如 npx skills）仅限安装到当前项目本地（如 .opencode/skills/），严禁全局安装。",
        "冻结 .ea/spec.md、可编译契约与互斥写目录拆分，为 BUILD 并发施工铺路。",
      ],
      code: `# 启动交付流（持久化至 .ea/flow.json）
/effective-agents flow 构建发票对账工作台

# 产物约定
.ea/decisions.md   # 决策与取舍记录
.ea/spec.md        # 验收标准与互斥模块表
# 设计完成由用户显式推进：
/effective-agents flow next`,
    },
    build: {
      title: "BUILD · 按互斥边界并发施工",
      desc: "可与 /effective-agents sprint 或 /effective-agents team 叠加，按契约并行实现并统一验证。",
      rules: [
        "严格遵守 DESIGN 冻结的契约与互斥目录边界，不中途反复碎测。",
        "多模块场景叠加 /effective-agents team 并发派发 subagent（子会话自动降级为 standard）。",
        "复杂项目用落盘验证脚本统一收集类型、单测与集成结果，一次性根因修复。",
      ],
      code: `# 可选叠加并发冲刺 Profile
/effective-agents team

# 施工与全量验证完成后推进至盲评
/effective-agents flow next`,
    },
    "blind-audit": {
      title: "BLIND_AUDIT · 禁源码视角独立盲评",
      desc: "派发干净子 Agent 从人类用户与协作 Agent 双视角实测产出，按 P0/P1/P2 分级落盘。",
      rules: [
        "硬红线：派盲评子 Agent 时不透露内部源码、实现理由与历史讨论。",
        "插件自动不向子会话注入 Flow 指令，配合提示词约束减少上下文泄露（非底层沙箱）。",
        "盲评结论写入 .ea/rounds/r{n}/audit.md，给出可复现步骤与 P0/P1/P2 计数。",
      ],
      code: `# 盲评完成后先进入 TRIAGE，再记录计数
/effective-agents flow next
/effective-agents flow audit p0=1 p1=0 p2=2`,
    },
    triage: {
      title: "TRIAGE · 根因归类与三路收敛",
      desc: "禁止表层打补丁，按根因决定进入 SHIP、开启下一轮回流 DESIGN，或启动 SPIKE 范式实验。",
      rules: [
        "P0 = 0 且 P1 = 0 → 执行 flow next 进入 SHIP 收口。",
        "存在常规 P0/P1 → 执行 flow next 自动递增轮次，回流下一轮 DESIGN。",
        "遇到结构性天花板 → 启动独立 git worktree 的 SPIKE 范式实验。",
      ],
      code: `# 记录盲评计数后由规则决定去向
/effective-agents flow audit p0=0 p1=0
/effective-agents flow next   # → SHIP

# 或遇到架构瓶颈时启动实验旁路
/effective-agents flow spike 用 SSE 替代轮询 | 延迟 < 100ms`,
    },
    spike: {
      title: "SPIKE · 独立 Worktree 范式实验旁路",
      desc: "插件记录实验假设与指标，默认预算 6 步。由 Agent 创建独立 worktree，完成验证后清理。",
      rules: [
        "硬红线：必须在独立 git worktree 与实验分支开展，不污染主工作区。",
        "预设量化胜出指标与默认 6 步预算（配套 sprint-pacing 追踪）。",
        "结论写入 .ea/spikes/s{n}.md，结束后执行 flow next 回到下一轮 DESIGN。",
      ],
      code: `/effective-agents flow spike 替换为增量索引 | 查询 < 20ms
# 报告路径：.ea/spikes/s1.md
# 预算：6 步（第 3 步无写入提醒，第 6 步提醒收口）
/effective-agents flow next`,
    },
    ship: {
      title: "SHIP · 清理收口与最终交付",
      desc: "清除临时脚本、死代码与过时 TODO，同步对外文档并完成最终验证交付。",
      rules: [
        "删除构建与验证期间产生的临时脚本与孤立文件。",
        "核对 README、USAGE 与变更接口完全同步。",
        "执行最后一次 flow next 标记本轮工作流完成并关闭。",
      ],
      code: `# 完成清理与最终验证后结束工作流
/effective-agents flow next
# → [effective-agents] 交付工作流已完成（SHIP 收口）`,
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

  // Section 4: Runtime Guard Inspector
  const GUARDS = {
    serial: {
      kvs: [
        ["触发条件", "连续 >=2 步纯只读低效 / 大文件串行读 / 重复读同一未分页文件 >=3 次"],
        ["级别与冷却", "Level 1 · 受冷却步数保护，不重复刷屏"],
        ["自动豁免", ">=3 并行工具、分页切片读取（offset/limit 递增）"],
        ["注入位置", "event.messages[tail]（不写入持久化历史）"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="serial-exploration" level="1">
检测到连续串行只读探查。请在同一回合内并行读取剩余关联目录、入口与类型契约，
合并探查批次后直接进入设计或实现。
</system-reminder>`,
    },
    patch: {
      kvs: [
        ["触发条件", "连续 >=2 步（或 >=4 步无错升级 L2）碎片化小改与零散执行"],
        ["级别与冷却", "Level 1 → Level 2 严格升级"],
        ["自动豁免", "健康 1 文件 edit → 通过测试闭环、>=3 并行写入、落盘批处理脚本"],
        ["注入位置", "event.messages[tail]（不修改静态 event.system）"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="micro-patching" level="1">
检测到连续碎片化微调。请暂停逐行试探，一次性列出受影响的所有定义、调用方与测试，
在同一批次内并行完成修改再统一验证。
</system-reminder>`,
    },
    retry: {
      kvs: [
        ["触发条件", "连续失败 >=2 步、4 步内至少 2 次失败且当前步失败、或重复写同一目标/跑同一命令 >=3 次"],
        ["级别与冷却", "Level 2 · 同级提醒受冷却限制"],
        ["降噪机制", "忽略只读 shell 巡检输出中的 error 字样，仅认真实非零退出码或失败信号"],
        ["注入位置", "event.messages[tail]（新用户回合自动清零残留状态）"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="retry-loop" level="2">
检测到重复/交替报错循环。停止在表层打补丁，退一步核对领域模型、接口契约与前置假设，
定位根因后一次性重写修复。
</system-reminder>`,
    },
    drift: {
      kvs: [
        ["触发条件", "连续 >=4 步低效且窗口内零写入（长期空转未收敛）"],
        ["级别与冷却", "Level 2 · 强提醒要求立刻收束"],
        ["自动豁免", "正常批量读写或复合批处理工具（execute / browser_batch / subagent）"],
        ["注入位置", "event.messages[tail]"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="stalled-drift" level="2">
连续 4+ 步未产生有效写入。请立即收敛当前探索，明确下一步可落盘的契约或代码变更，
如存在阻塞请直接向用户说明。
</system-reminder>`,
    },
    pacing: {
      kvs: [
        ["触发条件", "sprint(10 步) / sprint-team(8 轮) / SPIKE(6 步) 过半仍无写入，或触达预算未收口"],
        ["级别与冷却", "Level 1（过半预警）→ Level 2（触达预算提醒收口）"],
        ["子会话策略", "sprint-team 子会话自动降级为 standard，不重复计数"],
        ["注入位置", "event.messages[tail]"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="sprint-pacing" level="1">
[sprint-pacing] 当前已用 5/10 步且尚未落盘写入。请立即结束探查，
落盘契约并按层全量并行写入实现，为第 9–10 步统一验证预留预算。
</system-reminder>`,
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
})();
