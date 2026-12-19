(() => {
  const root = document.documentElement;
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Theme Toggle (Light Rag Paper <-> Dark Graphite Plate)
  const themeToggle = document.getElementById("theme-toggle");
  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      const curr = root.getAttribute("data-theme") === "dark" ? "dark" : "light";
      const next = curr === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try {
        localStorage.setItem("ea-site-theme", next);
      } catch {}
    });
  }

  // Scroll Progress Hairline
  const scrollBeam = document.getElementById("scroll-beam");
  if (scrollBeam) {
    let ticking = false;
    const update = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      scrollBeam.style.transform = `scaleX(${ratio})`;
      ticking = false;
    };
    window.addEventListener("scroll", () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(update);
      }
    }, { passive: true });
    update();
  }

  // Install Switcher & Copy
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
        installCopy.textContent = "复制命令";
        installCopy.classList.remove("copied");
      }
    });
  });

  if (installCopy) {
    installCopy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(INSTALL_CMDS[activeInstall]);
        installCopy.textContent = "已复制";
        installCopy.classList.add("copied");
        setTimeout(() => {
          installCopy.textContent = "复制命令";
          installCopy.classList.remove("copied");
        }, 1500);
      } catch {
        installCopy.textContent = "请手动复制";
      }
    });
  }

  // Interactive Orthogonal Stack Composer (Profile x Flow)
  const PROFILE_META = {
    standard: {
      cmd: "默认开启（无需输入）",
      sys: "baseline.md",
      sub: "保持 standard 基线",
      guard: "4 类反模式尾部熔断（event.messages 末尾）",
      note: "适用场景：日常开发、1~2 文件微调与常规重构；小任务 1~2 步直达，不引入额外流程负担。",
    },
    sprint: {
      cmd: "/effective-agents sprint",
      sys: "baseline.md + sprint.md（10 步冲刺拓扑）",
      sub: "保持 standard 基线",
      guard: "4 类反模式 + sprint-pacing（过半无写入 / 触达 10 步预算提醒）",
      note: "适用场景：中小型 0→1 原型或单模块集中施工（4~12 文件），压缩中途重读与碎测。",
    },
    "sprint-team": {
      cmd: "/effective-agents team",
      sys: "baseline.md + sprint-team.md（8 轮主从并发）",
      sub: "子 Agent 自动降级为 standard（防递归拆任务）",
      guard: "4 类反模式 + sprint-pacing（8 轮主会话预算追踪）",
      note: "适用场景：中大型 0→1 或多模块并发开发（10+ 文件），先锁可编译契约，再按互斥目录并发派发 subagent。",
    },
  };

  const FLOW_META = {
    off: { cmd: "", sys: "", sub: "", note: "" },
    design: {
      cmd: "/effective-agents flow <目标>",
      sys: " + flow-design.md",
      sub: " · Flow 指令不注入子会话",
      note: "当前处于 DESIGN：3 层溯源自主决策记入 .ea/decisions.md，按需引入外部技能仅限当前项目本地安装。",
    },
    build: {
      cmd: "/effective-agents flow next",
      sys: " + flow-build.md",
      sub: " · Flow 指令不注入子会话",
      note: "当前处于 BUILD：按冻结的契约与互斥模块表并行施工，收尾运行统一全量验证脚本。",
    },
    "blind-audit": {
      cmd: "/effective-agents flow next",
      sys: " + flow-blind-audit.md",
      sub: " · 盲评子会话不注入 Flow 指令（提示词禁读源码）",
      note: "当前处于 BLIND_AUDIT：派干净子 Agent 从人类用户与协作 Agent 双视角盲测，结果落盘 .ea/rounds/r{n}/audit.md。",
    },
    triage: {
      cmd: "/effective-agents flow audit p0=X p1=Y",
      sys: " + flow-triage.md",
      sub: " · Flow 指令不注入子会话",
      note: "当前处于 TRIAGE：P0=0 且 P1=0 推进至 SHIP；存在阻断项回流下一轮 DESIGN；结构性天花板转 SPIKE。",
    },
    spike: {
      cmd: "/effective-agents flow spike <假设>|<指标>",
      sys: " + flow-spike.md",
      sub: " · 6 步预算隔离实验（独立 git worktree）",
      note: "当前处于 SPIKE：在独立 worktree 验证颠覆性架构假设，胜出则整块替换，失败则删除分支零残留。",
    },
  };

  let activeProfile = "standard";
  let activeFlow = "off";
  const profileBtns = Array.from(document.querySelectorAll("[data-profile]"));
  const flowBtns = Array.from(document.querySelectorAll("[data-flow]"));

  function renderComposer() {
    const p = PROFILE_META[activeProfile];
    const f = FLOW_META[activeFlow];
    const cmdEl = document.getElementById("composer-cmd");
    const sysEl = document.getElementById("composer-system");
    const subEl = document.getElementById("composer-subagent");
    const guardEl = document.getElementById("composer-guard");
    const noteEl = document.getElementById("composer-note");
    if (!cmdEl) return;
    const cmds = [];
    if (activeProfile !== "standard") cmds.push(p.cmd);
    if (activeFlow !== "off") cmds.push(f.cmd);
    cmdEl.textContent = cmds.length ? cmds.join("  &&  ") : p.cmd;
    sysEl.textContent = `${p.sys}${f.sys}（静态前缀）`;
    subEl.textContent = `${p.sub}${f.sub}`;
    guardEl.textContent = activeFlow === "spike" ? `${p.guard} + SPIKE 6 步预算` : p.guard;
    noteEl.textContent = activeFlow === "off" ? p.note : `${f.note} ${p.note}`;
  }

  profileBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeProfile = btn.dataset.profile || "standard";
      profileBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      renderComposer();
    });
  });
  flowBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeFlow = btn.dataset.flow || "off";
      flowBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      renderComposer();
    });
  });
  renderComposer();

  // Execution Comparison Theater
  const SCENARIOS = {
    refactor: {
      beforeBadge: "8–10 轮碎片往返",
      beforeSummary: "上下文反复重传，漏改关联依赖",
      beforeKv: "1.50 tools/step",
      beforeSteps: [
        { idx: "R01", desc: "单独读取 routes.ts", pill: "1 read", tone: "" },
        { idx: "R02", desc: "单独读取 controller.ts", pill: "1 read", tone: "" },
        { idx: "R03", desc: "改 2 行后立即跑测试报错", pill: "1 edit + fail", tone: "is-vermilion", warn: true },
        { idx: "R04", desc: "发现漏改 schema，再补读 1 个文件", pill: "1 read", tone: "" },
        { idx: "R05", desc: "继续逐个文件修补，拉长至 10 轮", pill: "micro-stepping", tone: "is-vermilion", warn: true },
      ],
      afterBadge: "4 轮并行收敛",
      afterSummary: "并行读写 + 统一脚本验证一次通过",
      afterKv: "6.25 tools/step",
      afterSteps: [
        { idx: "S01", desc: "一次性并行读取 7 个关联源码与契约", pill: "7 parallel reads", tone: "is-viridian", hl: true },
        { idx: "S02", desc: "补齐类型与测试上下文，声明批目标", pill: "7 parallel reads", tone: "is-viridian" },
        { idx: "S03", desc: "推演依赖后同步改写 13 处文件", pill: "13 parallel writes", tone: "is-cobalt", hl: true },
        { idx: "S04", desc: "落盘验证脚本统一收集全量测试结果", pill: "verify pass", tone: "is-viridian", hl: true },
      ],
    },
    loop: {
      beforeBadge: "连续交替报错空转",
      beforeSummary: "在错误假设上反复打补丁，耗干额度",
      beforeKv: "无止损机制",
      beforeSteps: [
        { idx: "R01", desc: "修改第 42 行逻辑并运行测试失败", pill: "exit 1", tone: "is-vermilion", warn: true },
        { idx: "R02", desc: "加条件特判再次尝试", pill: "1 edit", tone: "" },
        { idx: "R03", desc: "运行测试仍报同类错误", pill: "exit 1", tone: "is-vermilion", warn: true },
        { idx: "R04", desc: "继续局部微调，原地打转", pill: "retry loop", tone: "is-vermilion", warn: true },
      ],
      afterBadge: "窗口交替失败即熔断",
      afterSummary: "L2 尾部熔断切回契约审查，下一轮根因修复",
      afterKv: "KV 友好尾部注入",
      afterSteps: [
        { idx: "S01", desc: "修改实现并运行测试失败", pill: "exit 1", tone: "" },
        { idx: "S02", desc: "微调后二次失败 → 命中 windowed_tool_failures", pill: "L2 retry-loop", tone: "is-vermilion", warn: true },
        { idx: "S03", desc: "停止打补丁，重审租户隔离契约并并行重构", pill: "parallel writes", tone: "is-cobalt", hl: true },
        { idx: "S04", desc: "全量验证通过，计数器清零", pill: "verify pass", tone: "is-viridian", hl: true },
      ],
    },
    sprint: {
      beforeBadge: "无预算节奏失控",
      beforeSummary: "边读边改边碎测，20+ 轮仍未成型",
      beforeKv: "无步数预算",
      beforeSteps: [
        { idx: "R01", desc: "探索 6 轮仍未落盘任何领域类型", pill: "serial reads", tone: "is-vermilion", warn: true },
        { idx: "R02", desc: "写完 1 个组件就跑一次构建", pill: "1 write + build", tone: "" },
        { idx: "R03", desc: "频繁回头重读刚写过的源码", pill: "re-read", tone: "is-vermilion", warn: true },
        { idx: "R04", desc: "收口遥遥无期，上下文膨胀", pill: "stalled", tone: "is-vermilion", warn: true },
      ],
      afterBadge: "10 步高密度冲刺",
      afterSummary: "契约先行 → 按层并行写 → 统一脚本收口",
      afterKv: "sprint-pacing 追踪",
      afterSteps: [
        { idx: "S01–02", desc: "并行收集全量上下文与依赖清单", pill: "context batch", tone: "is-viridian", hl: true },
        { idx: "S03–04", desc: "直接落盘可编译领域模型与接口契约", pill: "contracts", tone: "is-cobalt", hl: true },
        { idx: "S05–08", desc: "按层全量并行写入，禁重读与中途碎测", pill: "parallel layer", tone: "is-cobalt", hl: true },
        { idx: "S09–10", desc: "统一验证脚本收集全量结果并一次收口", pill: "ship ready", tone: "is-viridian", hl: true },
      ],
    },
  };

  let activeScenario = "refactor";
  let replayTimer = null;
  const scenarioBtns = Array.from(document.querySelectorAll(".scenario-btn"));
  const replayBtn = document.getElementById("replay-btn");

  function renderSteps(el, steps, limit) {
    if (!el) return;
    el.innerHTML = steps.map((s, i) => {
      const pending = i >= limit ? " is-pending" : "";
      const state = i < limit ? (s.warn ? " is-warn-step" : s.hl ? " is-highlight" : "") : "";
      return `<div class="trace-step${pending}${state}"><span class="trace-idx">${s.idx}</span><span>${s.desc}</span><span class="trace-pill ${s.tone}">${s.pill}</span></div>`;
    }).join("");
  }

  function renderCompare(limit = Infinity) {
    const data = SCENARIOS[activeScenario];
    if (!data) return;
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set("before-badge", data.beforeBadge);
    set("before-summary", data.beforeSummary);
    set("before-kv", data.beforeKv);
    set("after-badge", data.afterBadge);
    set("after-summary", data.afterSummary);
    set("after-kv", data.afterKv);
    renderSteps(document.getElementById("before-steps"), data.beforeSteps, limit);
    renderSteps(document.getElementById("after-steps"), data.afterSteps, limit);
  }

  function playCompare() {
    if (replayTimer) clearInterval(replayTimer);
    if (reducedMotion) return renderCompare(Infinity);
    const data = SCENARIOS[activeScenario];
    const max = Math.max(data.beforeSteps.length, data.afterSteps.length);
    let step = 1;
    renderCompare(step);
    replayTimer = setInterval(() => {
      step += 1;
      if (step > max) {
        clearInterval(replayTimer);
        replayTimer = null;
        return renderCompare(Infinity);
      }
      renderCompare(step);
    }, 340);
  }

  scenarioBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeScenario = btn.dataset.scenario || "refactor";
      scenarioBtns.forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      playCompare();
    });
  });
  if (replayBtn) replayBtn.addEventListener("click", playCompare);
  renderCompare(Infinity);

  // Interactive Flow Rail
  const FLOW_PHASES = {
    design: {
      title: "DESIGN · 溯源决策与契约冻结",
      desc: "以用户场景、领域契约与工程实践 3 层溯源自主拍板，记录到 .ea/decisions.md，并输出可编译契约与互斥模块拆分表。",
      rules: [
        "If 引入外部技能（如 npx skills）→ Then 仅安装到当前项目本地目录（如 .opencode/skills/），严禁全局安装",
        "冻结 .ea/spec.md 与互斥目录写入边界，确保后续并发施工不冲突",
        "仅在不可逆单向门（删数据、改 git 历史、付费权限、商业方向）停下请用户拍板",
      ],
      code: `# 启动交付工作流（Round 1 DESIGN）
/effective-agents flow 构建多租户计费与发票 API

# 状态落盘
.ea/flow.json
.ea/spec.md
.ea/decisions.md`,
    },
    build: {
      title: "BUILD · 互斥并发施工与全量验证",
      desc: "按 DESIGN 冻结的契约与互斥模块表并行实现，可叠加 /effective-agents sprint 或 team 提升单阶段吞吐。",
      rules: [
        "契约变更同步所有实现、调用方、测试与文档，不留兼容胶水层",
        "复杂项目用落盘验证脚本一次性收集全量测试与检查结果，避免碎测",
        "完成后由用户执行 /effective-agents flow next 推进至 BLIND_AUDIT",
      ],
      code: `# 推进至 BUILD 并叠加主从并发冲刺
/effective-agents flow next
/effective-agents team`,
    },
    "blind-audit": {
      title: "BLIND_AUDIT · 双视角独立盲评",
      desc: "派发干净子 Agent，从真实人类用户与下游协作 Agent 双视角做黑盒体验与边界审查，按 P0/P1/P2 分级记录。",
      rules: [
        "插件层不向子会话注入 Flow 提示词，配合提示词禁读源码与实现理由，减少上下文污染",
        "审视端到端可用性、错误恢复、文档与交互一致性，而非只看单测绿灯",
        "盲评结论落盘至 .ea/rounds/r{n}/audit.md",
      ],
      code: `# 盲评完成后记录分级计数
/effective-agents flow audit p0=1 p1=0 p2=2

# 产物路径
.ea/rounds/r1/audit.md`,
    },
    triage: {
      title: "TRIAGE · 根因归类与三路收敛",
      desc: "拒绝表层打补丁，基于盲评计数决定收敛路径：清零进 SHIP、常规阻断项回流下一轮 DESIGN、结构性瓶颈转 SPIKE。",
      rules: [
        "P0 = 0 且 P1 = 0 → flow next 自动进入 SHIP 收口",
        "存在 P0 或 P1 → flow next 自动开启 Round N+1 并回流 DESIGN",
        "记录 P2 演进项至 .ea/backlog.md，不阻塞当前交付",
      ],
      code: `# 按记录的 P0/P1 计数自动决策下一阶段
/effective-agents flow next

# 例外放行（跳过计数检查直接收口）
/effective-agents flow next --force`,
    },
    spike: {
      title: "SPIKE · 独立 Worktree 范式实验",
      desc: "面对结构性架构天花板时，不破坏主分支，在独立 git worktree 以 6 步预算和量化指标快速验证替代方案。",
      rules: [
        "If 启动实验 → Then 必须在独立 git worktree 中进行，严禁污染主工作区",
        "默认 6 步预算 + sprint-pacing 追踪，结论落盘 .ea/spikes/s{n}.md",
        "赢则整块替换并回流 DESIGN，输则删除 worktree 分支保持零残留",
      ],
      code: `# 启动 6 步隔离范式实验
/effective-agents flow spike 用 SSE 替换轮询 | P95 延迟 < 100ms

# 实验结束后回流下一轮 DESIGN
/effective-agents flow next`,
    },
    ship: {
      title: "SHIP · 清理收口与最终交付",
      desc: "清除临时验证脚本、死代码、空目录与过期 TODO，同步对外 README / 文档并完成最终验证。",
      rules: [
        "确认所有测试通过且对外文档与实际实现一致",
        "执行最后一次 /effective-agents flow next 标记本轮交付完成并关闭活跃流",
      ],
      code: `# 完成收口并结束当前项目 Flow
/effective-agents flow next

# 或随时手动暂停
/effective-agents flow stop`,
    },
  };

  const flowNodes = Array.from(document.querySelectorAll(".flow-node"));
  function renderFlow(phase) {
    const data = FLOW_PHASES[phase];
    if (!data) return;
    const t = document.getElementById("flow-title");
    const d = document.getElementById("flow-desc");
    const r = document.getElementById("flow-rules");
    const c = document.getElementById("flow-code");
    if (t) t.textContent = data.title;
    if (d) d.textContent = data.desc;
    if (r) r.innerHTML = data.rules.map((item) => `<li>${item}</li>`).join("");
    if (c) c.textContent = data.code;
  }
  flowNodes.forEach((node) => {
    node.addEventListener("click", () => {
      const phase = node.dataset.phase || "design";
      flowNodes.forEach((n) => n.setAttribute("aria-selected", String(n === node)));
      renderFlow(phase);
    });
  });
  renderFlow("design");

  // Runtime Guard Inspector
  const GUARDS = {
    serial: {
      kvs: [
        ["触发级别", "Level 1（遵守 2 步冷却）"],
        ["判定条件", "连续 >=2 步纯只读低吞吐 / 大文件单工具串行读 / 重复读同一未分页切片 >=3 次"],
        ["防误伤机制", "分页偏移（offset:limit）独立追踪；>=3 并行读直接豁免"],
        ["注入位置", "event.messages[tail]（不改动 event.system）"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="serial-exploration" level="1">
检测到连续串行只读探查。请立即收敛上下文：合并剩余关联文件为单批并行 read，
然后直接给出契约与修改方案，不要继续逐个文件试探。
</system-reminder>`,
    },
    patch: {
      kvs: [
        ["触发级别", "Level 1（>=2 步）→ Level 2（>=4 步无错升级）"],
        ["判定条件", "连续碎片化小改与零散读写，持续未进入并行批处理"],
        ["防误伤机制", "健康 edit → 通过测试单步闭环豁免；复合工具与落盘脚本豁免"],
        ["注入位置", "event.messages[tail]（仅出站请求，不写历史）"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="micro-patching" level="1">
检测到碎片化微步修改。请先盘点本批次所有关联文件与依赖，
一次性并行 edit/write 完成同层改动，再运行统一验证脚本。
</system-reminder>`,
    },
    retry: {
      kvs: [
        ["触发级别", "Level 2（允许严格升级穿透冷却）"],
        ["判定条件", "连续失败 >=2 步、4 步滑动窗口内交替失败 >=2 次，或重复写同文件/跑同命令 >=3 次"],
        ["防误伤机制", "按完整命令 SHA-1 哈希区分脚本；跳过只读检查命令的 stdout 报错词误判"],
        ["退出护栏", "要求停止打补丁、重审领域模型/契约，必要时向用户汇报架构路径"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="retry-loop" level="2">
检测到重复失败或交替报错循环（windowed_tool_failures）。
请立即停止局部打补丁，退一步审查底层契约与前置假设，一次性做根因修复。
</system-reminder>`,
    },
    drift: {
      kvs: [
        ["触发级别", "Level 2（长链路空转熔断）"],
        ["判定条件", "连续 >=4 步低效且窗口内零写入（持续兜圈未收敛）"],
        ["防误伤机制", "正常无工具 stop 收尾与新用户回合自动清零计数"],
        ["注入位置", "event.messages[tail]（80–150 token 短指令）"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="stalled-drift" level="2">
连续多步无实质产出。请明确当前阻塞点：若信息已够则立刻批量落盘代码，
若存在单向门缺口则直接列出 2 个方案与推荐项请用户拍板。
</system-reminder>`,
    },
    pacing: {
      kvs: [
        ["触发级别", "Level 1（过半无写入）→ Level 2（触达步数预算）"],
        ["预算配置", "sprint: 10 步 · sprint-team: 8 轮 · SPIKE: 6 步"],
        ["作用域", "仅追踪当前激活冲刺/实验的会话，互不干扰"],
        ["重置时机", "新用户回合或切换 Profile / 结束 SPIKE 时自动重置"],
      ],
      snippet: `<system-reminder source="effective-agents" pattern="sprint-pacing" level="1">
当前冲刺已消耗 5/10 步且尚未写入代码。请立即冻结契约并进入按层并行写入阶段，
预留最后 2 步执行统一全量验证脚本。
</system-reminder>`,
    },
  };

  const guardBtns = Array.from(document.querySelectorAll(".guard-btn"));
  function renderGuard(key) {
    const data = GUARDS[key];
    if (!data) return;
    const kvsEl = document.getElementById("guard-kvs");
    const snipEl = document.getElementById("guard-snippet");
    if (kvsEl) {
      kvsEl.innerHTML = data.kvs.map(([k, v]) => `<div class="kv-item"><span>${k}</span><strong>${v}</strong></div>`).join("");
    }
    if (snipEl) snipEl.textContent = data.snippet;
  }
  guardBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.guard || "serial";
      guardBtns.forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      renderGuard(key);
    });
  });
  renderGuard("serial");
})();
