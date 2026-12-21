import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  FLOW_AUDIT_SCOPES,
  FLOW_GATE_MODES,
  FLOW_PHASES,
  FLOW_PHASE_ORDER,
  FLOW_STATE_REL_PATH,
} from "../contracts.js";

const VALID_PHASES = new Set(FLOW_PHASE_ORDER);
const VALID_GATE_MODES = new Set(Object.values(FLOW_GATE_MODES));
const VALID_AUDIT_SCOPES = new Set(Object.values(FLOW_AUDIT_SCOPES));

const phases = { design: "设计", build: "开发", "blind-audit": "盲评", triage: "决策", ship: "交付", spike: "实验" };
const modes = { auto: "全自动", gates: "半自动", manual: "手动" };
const counts = (audit) => audit?.p0 != null && audit.p1 != null
  ? `P0: ${audit.p0} · P1: ${audit.p1} · P2: ${audit.p2 ?? 0}` : "";
const blockers = (audit) => audit.p0 + audit.p1;

export function modeReceipt(flow, limit, previous) {
  const mode = flow.gateMode;
  const label = previous === mode ? `当前已是${modes[mode]}` : previous ? `${modes[previous]} → ${modes[mode]}` : modes[mode];
  const detail = mode === "auto" ? `自动推进，最多 ${limit} 轮`
    : mode === "gates" ? "设计、决策和实验结束后等你确认" : "每阶段完成后用 /ea-next 继续";
  return `[ea] ${label} · 第 ${flow.round} 轮 · ${phases[flow.phase]} · ${detail}`;
}

export function flowReceipt(action, snap, from) {
  const round = `第 ${snap.round} 轮`;
  const here = phases[snap.phase];
  const audit = counts(snap.audit);
  switch (action) {
    case "start": return `[ea] 工作流已启动 · ${modes[snap.gateMode]} · ${round} · 开始设计`;
    case "stop": return `[ea] 工作流已停止 · ${round} · ${here}阶段`;
    case "spike": return `[ea] 实验 #${snap.spike.id} 已启动 · 预算 ${snap.spike.budgetSteps} 步 · ${snap.spike.hypothesis.replace(/\s+/g, " ").slice(0, 80)}`;
    case "audit": return `[ea] ${round} · ${audit} · ${blockers(snap.audit) ? `${blockers(snap.audit)} 个阻断问题` : "盲评通过"}`;
    case "complete": {
      const initial = snap.firstBlockers;
      const total = audit ? ` · 阻断问题 ${initial != null ? `${initial} → ` : ""}${blockers(snap.audit)}` : "";
      return `[ea] 工作流完成 · 共 ${snap.round} 轮${total}`;
    }
    case "advance": {
      if (from === "triage" && snap.phase === "design") {
        const reason = counts(snap.previousAudit) ? `${blockers(snap.previousAudit)} 个阻断问题` : "需要重设计";
        return `[ea] ${reason} · 进入${round}设计`;
      }
      if (from === "triage" && snap.phase === "build") {
        const reason = counts(snap.previousAudit) ? `${blockers(snap.previousAudit)} 个问题` : "局部修复";
        const scopeLabel = snap.auditScope === "none" ? "修完直发" : snap.auditScope === "targeted" ? "修完定向盲评" : "修完盲评";
        return `[ea] ${reason} · ${round}同轮修复（${scopeLabel}）`;
      }
      const detail = audit && (from === "blind-audit" || from === "triage") ? ` · ${audit}` : "";
      const auditTag = snap.phase === "blind-audit" && snap.auditScope === "targeted" ? "（定向增量）" : "";
      return `[ea] ${round} · ${phases[from]} → ${here}${auditTag}${detail}`;
    }
  }
}

/**
 * Phases where the lead agent may autonomously advance under the opt-in `gates` policy.
 * High-leverage decision boundaries (`DESIGN`, `TRIAGE`, `SPIKE`) remain human-gated.
 */
const GATES_AUTO_ADVANCE_PHASES = new Set([
  FLOW_PHASES.BUILD,
  FLOW_PHASES.BLIND_AUDIT,
  FLOW_PHASES.SHIP,
]);

function asNonNegativeIntOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * Domain aggregate for the soft 4+1 phase product-delivery workflow:
 * DESIGN -> BUILD -> BLIND_AUDIT -> TRIAGE -> (DESIGN next round | SHIP).
 *
 * Persists state to a session-specific file when `projectDir` is provided,
 * serving as a lightweight single source of truth across turns and restarts.
 */
export class FlowState {
  /**
   * @param {string | null} [projectDir]
   * @param {{ sessionID?: string, defaultGateMode?: "gates" | "auto" | "manual" }} [options]
   */
  constructor(projectDir = null, options = {}) {
    this.projectDir = projectDir;
    this.defaultGateMode = VALID_GATE_MODES.has(options.defaultGateMode)
      ? options.defaultGateMode
      : FLOW_GATE_MODES.AUTO;
    this.sessionID = options.sessionID || null;
    this.sessionDir = this.sessionID
      ? `.ea/sessions/${createHash("sha256").update(this.sessionID).digest("hex").slice(0, 24)}`
      : null;
    this.run = null;
    this.active = false;
    this.ownerSessionID = null;
    this.goal = "";
    this.phase = FLOW_PHASES.DESIGN;
    this.gateMode = this.defaultGateMode;
    this.auditScope = FLOW_AUDIT_SCOPES.FULL;
    this.round = 1;
    this.audit = {
      p0: null,
      p1: null,
      p2: null,
      reportPath: null,
    };
    this.spikeCount = 0;
    /** @type {{ id: number, hypothesis: string, winMetric: string, worktree: string, budgetSteps: number, reportPath: string } | null} */
    this.spike = null;
    /** @type {Array<{ ts: number, from: string | null, to: string, round: number, note?: string }>} */
    this.history = [];
    this.updatedAt = null;
    this.#loadFromDisk();
  }

  get filePath() {
    return this.projectDir && this.sessionDir ? path.join(this.projectDir, this.sessionDir, FLOW_STATE_REL_PATH) : null;
  }

  get artifactDir() {
    return `${this.sessionDir || ".ea"}/${this.run}`;
  }

  get roundDir() {
    return `${this.artifactDir}/rounds/r${this.round}`;
  }

  get auditReportPath() {
    return `${this.roundDir}/audit.md`;
  }

  /**
   * Refresh state from disk if another process/command updated the session file.
   */
  sync() {
    this.#loadFromDisk();
    return this;
  }

  #loadFromDisk() {
    const fp = this.filePath;
    if (!fp) return;
    this.active = false;
    this.ownerSessionID = null;
    if (!fs.existsSync(fp)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(fp, "utf8"));
      if (raw?.active !== true || raw.ownerSessionID !== this.sessionID || !VALID_PHASES.has(raw.phase) ||
          typeof raw.run !== "string" || !/^[a-f0-9-]{36}$/.test(raw.run)) return;
      this.run = raw.run;
      this.active = true;
      this.ownerSessionID = this.sessionID;
      this.goal = typeof raw.goal === "string" ? raw.goal : "";
      this.phase = raw.phase;
      this.gateMode = VALID_GATE_MODES.has(raw.gateMode) ? raw.gateMode : this.defaultGateMode;
      this.auditScope = VALID_AUDIT_SCOPES.has(raw.auditScope) ? raw.auditScope : FLOW_AUDIT_SCOPES.FULL;
      this.round = Number.isInteger(raw.round) && raw.round >= 1 ? raw.round : 1;
      const rawAudit = raw.audit && typeof raw.audit === "object" ? raw.audit : {};
      this.audit = {
        p0: asNonNegativeIntOrNull(rawAudit.p0),
        p1: asNonNegativeIntOrNull(rawAudit.p1),
        p2: asNonNegativeIntOrNull(rawAudit.p2),
        reportPath:
          typeof rawAudit.reportPath === "string" && rawAudit.reportPath.length > 0
            ? rawAudit.reportPath
            : this.auditReportPath,
      };
      this.spikeCount = Number.isInteger(raw.spikeCount) && raw.spikeCount >= 0 ? raw.spikeCount : 0;
      this.spike =
        raw.spike && typeof raw.spike === "object"
          ? {
              id: Number.isInteger(raw.spike.id) && raw.spike.id >= 1 ? raw.spike.id : 1,
              hypothesis: typeof raw.spike.hypothesis === "string" ? raw.spike.hypothesis : "",
              winMetric: typeof raw.spike.winMetric === "string" ? raw.spike.winMetric : "",
              worktree: typeof raw.spike.worktree === "string" ? raw.spike.worktree : "",
              budgetSteps:
                Number.isInteger(raw.spike.budgetSteps) && raw.spike.budgetSteps > 0
                  ? raw.spike.budgetSteps
                  : 6,
              reportPath:
                typeof raw.spike.reportPath === "string" && raw.spike.reportPath.length > 0
                  ? raw.spike.reportPath
                  : `${this.artifactDir}/spikes/s${raw.spike.id || 1}.md`,
            }
          : null;
      this.history = Array.isArray(raw.history) ? raw.history.slice(-50) : [];
      this.updatedAt = typeof raw.updatedAt === "number" ? raw.updatedAt : null;
    } catch {
      // A missing or malformed session file must never reactivate cached instructions.
      this.active = false;
      this.ownerSessionID = null;
    }
  }

  #persist() {
    this.updatedAt = Date.now();
    const fp = this.filePath;
    if (!fp) return;
    const temp = `${fp}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      if (this.active) {
        fs.mkdirSync(path.join(this.projectDir, this.roundDir), { recursive: true });
        if (this.phase === FLOW_PHASES.SPIKE || this.spike) {
          fs.mkdirSync(path.join(this.projectDir, this.artifactDir, "spikes"), { recursive: true });
        }
      }
      const payload = {
        version: 3,
        run: this.run,
        active: this.active,
        ownerSessionID: this.ownerSessionID,
        goal: this.goal,
        phase: this.phase,
        gateMode: this.gateMode,
        auditScope: this.auditScope,
        round: this.round,
        artifacts: {
          spec: `${this.artifactDir}/spec.md`,
          decisions: `${this.artifactDir}/decisions.md`,
          backlog: `${this.artifactDir}/backlog.md`,
          roundDir: this.roundDir,
          auditReport: this.auditReportPath,
          spikeReport: this.spike?.reportPath || null,
        },
        audit: this.audit,
        spikeCount: this.spikeCount,
        spike: this.spike,
        history: this.history.slice(-50),
        updatedAt: this.updatedAt,
      };
      fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      fs.renameSync(temp, fp);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      this.#loadFromDisk();
      throw error;
    }
  }

  /**
   * Start or restart the flow at Round 1 DESIGN.
   * @param {string} [goal]
   * @param {{ gateMode?: "gates" | "auto" | "manual", ownerSessionID?: string | null }} [options]
   */
  start(goal = "", options = {}) {
    const prev = this.active ? this.phase : null;
    this.ownerSessionID = this.sessionID || options.ownerSessionID || null;
    this.active = true;
    this.run = randomUUID();
    this.spikeCount = 0;
    this.history = [];
    this.gateMode = this.defaultGateMode;
    this.goal = typeof goal === "string" ? goal.trim() : "";
    this.phase = FLOW_PHASES.DESIGN;
    this.auditScope = FLOW_AUDIT_SCOPES.FULL;
    if (VALID_GATE_MODES.has(options.gateMode)) {
      this.gateMode = options.gateMode;
    }
    this.round = 1;
    this.audit = { p0: null, p1: null, p2: null, reportPath: this.auditReportPath };
    this.spike = null;
    this.history.push({ ts: Date.now(), from: prev, to: this.phase, round: this.round, note: `start:${this.gateMode}` });
    this.#persist();
    return this.getSnapshot();
  }

  /**
   * Whether the active workflow is explicitly bound to the given session.
   * Unbound or other-session flows never leak into unrelated sessions.
   * @param {string | null | undefined} sessionID
   * @returns {boolean}
   */
  isOwnedBy(sessionID) {
    if (!this.active) return false;
    if (typeof sessionID !== "string" || sessionID.trim().length === 0) return false;
    if (!this.ownerSessionID) return false;
    return this.ownerSessionID === sessionID.trim();
  }

  /**
   * Update the flow gate policy (`gates` | `auto` | `manual`).
   * @param {string} mode
   */
  setGateMode(mode) {
    if (!VALID_GATE_MODES.has(mode)) {
      return { ok: false, error: `Invalid gate mode: ${mode}` };
    }
    this.gateMode = mode;
    this.#persist();
    return { ok: true, snapshot: this.getSnapshot() };
  }

  /**
   * Resolve TRIAGE routing given current audit counts and optional agent/user overrides.
   * Default policy:
   * - P0=0, P1=0 -> SHIP
   * - Minor blockers (P0 < severeP0 && P1 < severeP1) -> same-round BUILD with auditScope="none" (fix & verify -> SHIP)
   * - Severe blockers (P0 >= severeP0 || P1 >= severeP1) -> next-round DESIGN with auditScope="targeted" (hard floor: cannot skip audit)
   * Agent may override `target` (`build` | `design` | `ship`) and `auditScope` (`none` | `targeted` | `full`).
   */
  resolveTriageRoute({
    force = false,
    target = null,
    auditScope = null,
    severeP0Threshold = 2,
    severeP1Threshold = 5,
  } = {}) {
    const hasCounts = this.audit.p0 !== null && this.audit.p1 !== null;
    const p0 = hasCounts ? this.audit.p0 : 0;
    const p1 = hasCounts ? this.audit.p1 : 0;
    const hasBlocking = hasCounts && (p0 > 0 || p1 > 0);
    const isSevere = hasCounts && (p0 >= severeP0Threshold || p1 >= severeP1Threshold);

    const cleanTarget = target && [FLOW_PHASES.BUILD, FLOW_PHASES.DESIGN, FLOW_PHASES.SHIP].includes(target) ? target : null;
    const cleanScope = auditScope && VALID_AUDIT_SCOPES.has(auditScope) ? auditScope : null;

    if (force) {
      return { target: FLOW_PHASES.SHIP, auditScope: FLOW_AUDIT_SCOPES.NONE, nextRound: false, isSevere, hasBlocking };
    }

    if (!hasBlocking) {
      const resolvedTarget = cleanTarget || FLOW_PHASES.SHIP;
      const nextRound = resolvedTarget === FLOW_PHASES.DESIGN;
      const resolvedScope =
        cleanScope || (resolvedTarget === FLOW_PHASES.DESIGN ? FLOW_AUDIT_SCOPES.FULL : FLOW_AUDIT_SCOPES.NONE);
      return { target: resolvedTarget, auditScope: resolvedScope, nextRound, isSevere, hasBlocking };
    }

    if (isSevere) {
      const resolvedTarget = cleanTarget || FLOW_PHASES.DESIGN;
      const nextRound = resolvedTarget === FLOW_PHASES.DESIGN;
      // Hard floor for severe blockers: require at least targeted re-audit (never skip with "none")
      const resolvedScope =
        cleanScope === FLOW_AUDIT_SCOPES.FULL
          ? FLOW_AUDIT_SCOPES.FULL
          : FLOW_AUDIT_SCOPES.TARGETED;
      return { target: resolvedTarget, auditScope: resolvedScope, nextRound, isSevere, hasBlocking };
    }

    // Minor blockers: default same-round BUILD -> SHIP without re-audit, unless agent opts in
    const resolvedTarget = cleanTarget || FLOW_PHASES.BUILD;
    const nextRound = resolvedTarget === FLOW_PHASES.DESIGN;
    const resolvedScope =
      cleanScope || (resolvedTarget === FLOW_PHASES.DESIGN ? FLOW_AUDIT_SCOPES.FULL : FLOW_AUDIT_SCOPES.NONE);
    return { target: resolvedTarget, auditScope: resolvedScope, nextRound, isSevere, hasBlocking };
  }

  /**
   * Whether the lead agent is allowed to advance out of the current phase autonomously.
   * @param {{ maxAutoRounds?: number, target?: string | null, auditScope?: string | null, severeP0Threshold?: number, severeP1Threshold?: number }} [options]
   */
  canAgentAdvance({
    maxAutoRounds = 3,
    target = null,
    auditScope = null,
    severeP0Threshold = 2,
    severeP1Threshold = 5,
  } = {}) {
    if (!this.active) return false;
    if (this.gateMode === FLOW_GATE_MODES.MANUAL) return false;
    if (this.gateMode === FLOW_GATE_MODES.GATES) {
      return GATES_AUTO_ADVANCE_PHASES.has(this.phase);
    }
    // AUTO mode: allow all phases except TRIAGE reloop beyond maxAutoRounds
    if (this.phase === FLOW_PHASES.TRIAGE) {
      const route = this.resolveTriageRoute({ target, auditScope, severeP0Threshold, severeP1Threshold });
      if (route.hasBlocking && (route.nextRound || route.auditScope !== FLOW_AUDIT_SCOPES.NONE) && this.round >= maxAutoRounds) {
        return false;
      }
    }
    return true;
  }

  /**
   * Controlled phase transition invoked by the lead agent via `ea_flow_advance`.
   * Respects `gateMode` (`gates` / `auto` / `manual`) and `maxAutoRounds` safety cap.
   * @param {{ summary?: string, p0?: number, p1?: number, p2?: number, target?: string | null, auditScope?: string | null, maxAutoRounds?: number, severeP0Threshold?: number, severeP1Threshold?: number }} [options]
   */
  advanceByAgent({
    summary = "",
    p0,
    p1,
    p2,
    target = null,
    auditScope = null,
    maxAutoRounds = 3,
    severeP0Threshold = 2,
    severeP1Threshold = 5,
  } = {}) {
    if (!this.active) {
      return { ok: false, reason: "not_active" };
    }
    const from = this.phase;
    if (this.gateMode === FLOW_GATE_MODES.MANUAL) {
      return { ok: false, reason: "manual_mode_human_gate", from, snapshot: this.getSnapshot() };
    }
    if (this.gateMode === FLOW_GATE_MODES.GATES && !GATES_AUTO_ADVANCE_PHASES.has(from)) {
      return { ok: false, reason: "human_gate_required", from, snapshot: this.getSnapshot() };
    }

    // Record explicit audit counts if supplied during BLIND_AUDIT or TRIAGE
    if (
      (from === FLOW_PHASES.BLIND_AUDIT || from === FLOW_PHASES.TRIAGE) &&
      (p0 !== undefined || p1 !== undefined)
    ) {
      this.recordAudit({ p0: p0 ?? this.audit.p0 ?? 0, p1: p1 ?? this.audit.p1 ?? 0, p2: p2 ?? 0 });
    } else if (from === FLOW_PHASES.BLIND_AUDIT && this.audit.p0 === null) {
      const parsed = this.parseAuditCountsFromReport();
      if (parsed) this.recordAudit(parsed);
    }

    // In AUTO mode at TRIAGE, enforce maxAutoRounds before relooping
    if (this.gateMode === FLOW_GATE_MODES.AUTO && from === FLOW_PHASES.TRIAGE) {
      if (this.audit.p0 === null || this.audit.p1 === null) {
        const parsed = this.parseAuditCountsFromReport();
        if (parsed) this.recordAudit(parsed);
      }
      if (!this.canAgentAdvance({ maxAutoRounds, target, auditScope, severeP0Threshold, severeP1Threshold })) {
        return {
          ok: false,
          reason: "max_auto_rounds_reached",
          from,
          maxAutoRounds,
          snapshot: this.getSnapshot(),
        };
      }
    }

    const res = this.advance({ force: false, target, auditScope, severeP0Threshold, severeP1Threshold });
    if (!res.ok) return { ...res, from };
    if (summary && this.history.length > 0) {
      this.history[this.history.length - 1].note = `agent:${String(summary).trim().slice(0, 120)}`;
      this.#persist();
    }
    return { ...res, from, snapshot: this.getSnapshot() };
  }

  /**
   * Record blind-audit severity counts for the current round.
   * @param {{ p0: number, p1: number, p2?: number }} counts
   */
  recordAudit({ p0, p1, p2 = 0 }) {
    this.audit = {
      p0: asNonNegativeIntOrNull(p0) ?? 0,
      p1: asNonNegativeIntOrNull(p1) ?? 0,
      p2: asNonNegativeIntOrNull(p2) ?? 0,
      reportPath: this.auditReportPath,
    };
    this.#persist();
    return this.getSnapshot();
  }

  /**
   * Launch an isolated paradigm experiment (SPIKE) in a dedicated git worktree.
   * @param {{ hypothesis?: string, winMetric?: string, worktree?: string, budgetSteps?: number, ownerSessionID?: string | null }} [options]
   */
  startSpike({ hypothesis = "", winMetric = "", worktree = "", budgetSteps = 6, ownerSessionID = null } = {}) {
    const prev = this.active ? this.phase : null;
    if (!this.active) this.start("", { ownerSessionID });
    this.spikeCount += 1;
    const id = this.spikeCount;
    this.spike = {
      id,
      hypothesis: String(hypothesis || "").trim(),
      winMetric: String(winMetric || "").trim(),
      worktree: String(worktree || "").trim(),
      budgetSteps: Number.isInteger(budgetSteps) && budgetSteps > 0 ? budgetSteps : 6,
      reportPath: `${this.artifactDir}/spikes/s${id}.md`,
    };
    this.phase = FLOW_PHASES.SPIKE;
    this.history.push({
      ts: Date.now(),
      from: prev,
      to: FLOW_PHASES.SPIKE,
      round: this.round,
      note: `spike_s${id}`,
    });
    this.#persist();
    return this.getSnapshot();
  }

  /**
   * Jump explicitly to a target phase.
   * @param {string} targetPhase
   * @param {{ note?: string, nextRound?: boolean }} [options]
   */
  setPhase(targetPhase, { note = "manual", nextRound = false, recordPreviousAudit = false, auditScope = null } = {}) {
    if (!VALID_PHASES.has(targetPhase)) {
      return { ok: false, error: `Invalid phase: ${targetPhase}` };
    }
    const prev = this.active ? this.phase : null;
    this.active = true;
    const previousAudit = nextRound || recordPreviousAudit ? { ...this.audit } : null;
    if (auditScope && VALID_AUDIT_SCOPES.has(auditScope)) {
      this.auditScope = auditScope;
    }
    if (nextRound) {
      this.round += 1;
      this.audit = { p0: null, p1: null, p2: null, reportPath: this.auditReportPath };
    } else if (recordPreviousAudit && this.auditScope !== FLOW_AUDIT_SCOPES.NONE) {
      this.audit = { p0: null, p1: null, p2: null, reportPath: this.auditReportPath };
    }
    this.phase = targetPhase;
    this.history.push({ ts: Date.now(), from: prev, to: targetPhase, round: this.round, note, previousAudit });
    this.#persist();
    return { ok: true, snapshot: this.getSnapshot() };
  }

  /**
   * Try to auto-parse P0/P1/P2 counts from `<projectDir>/<auditReportPath>`.
   * Supports headers like `Audit Summary: P0=0, P1=1, P2=2` or `P0: 0 / P1: 1`.
   * @returns {{ p0: number, p1: number, p2: number } | null}
   */
  parseAuditCountsFromReport() {
    if (!this.projectDir) return null;
    const reportFile = path.join(this.projectDir, this.auditReportPath);
    if (!fs.existsSync(reportFile)) return null;
    try {
      const text = fs.readFileSync(reportFile, "utf8");
      const p0Match = text.match(/\bP0\s*[:=]\s*(\d+)\b/i);
      const p1Match = text.match(/\bP1\s*[:=]\s*(\d+)\b/i);
      if (!p0Match || !p1Match) return null;
      const p2Match = text.match(/\bP2\s*[:=]\s*(\d+)\b/i);
      return {
        p0: Number(p0Match[1]),
        p1: Number(p1Match[1]),
        p2: p2Match ? Number(p2Match[1]) : 0,
      };
    } catch {
      return null;
    }
  }

  /**
   * Advance to the next phase following the 4+1 convergence rules.
   * @param {{ force?: boolean, target?: string | null, auditScope?: string | null, severeP0Threshold?: number, severeP1Threshold?: number }} [options]
   */
  advance({ force = false, target = null, auditScope = null, severeP0Threshold = 2, severeP1Threshold = 5 } = {}) {
    if (!this.active) {
      return { ok: false, reason: "not_active" };
    }
    const from = this.phase;
    if (from === FLOW_PHASES.DESIGN) {
      return this.setPhase(FLOW_PHASES.BUILD, { note: "advance" });
    }
    if (from === FLOW_PHASES.BUILD) {
      const effectiveScope = auditScope && VALID_AUDIT_SCOPES.has(auditScope) ? auditScope : this.auditScope;
      if (effectiveScope === FLOW_AUDIT_SCOPES.NONE) {
        return this.setPhase(FLOW_PHASES.SHIP, { note: "build_fix_to_ship", auditScope: FLOW_AUDIT_SCOPES.NONE });
      }
      return this.setPhase(FLOW_PHASES.BLIND_AUDIT, { note: "advance", auditScope: effectiveScope });
    }
    if (from === FLOW_PHASES.BLIND_AUDIT) {
      return this.setPhase(FLOW_PHASES.TRIAGE, { note: "advance" });
    }
    if (from === FLOW_PHASES.TRIAGE) {
      let hasCounts = this.audit.p0 !== null && this.audit.p1 !== null;
      let autoParsed = false;
      if (!hasCounts) {
        const parsed = this.parseAuditCountsFromReport();
        if (parsed) {
          this.recordAudit(parsed);
          hasCounts = true;
          autoParsed = true;
        }
      }
      const route = this.resolveTriageRoute({
        force,
        target,
        auditScope,
        severeP0Threshold,
        severeP1Threshold,
      });
      if (route.target === FLOW_PHASES.DESIGN) {
        return {
          ...this.setPhase(FLOW_PHASES.DESIGN, {
            note: "triage_reloop_design",
            nextRound: true,
            auditScope: route.auditScope,
          }),
          autoParsed,
        };
      }
      if (route.target === FLOW_PHASES.BUILD) {
        return {
          ...this.setPhase(FLOW_PHASES.BUILD, {
            note: "triage_fix_build",
            nextRound: false,
            recordPreviousAudit: true,
            auditScope: route.auditScope,
          }),
          autoParsed,
        };
      }
      return {
        ...this.setPhase(FLOW_PHASES.SHIP, {
          note: force ? "triage_force_ship" : "triage_converged",
          auditScope: FLOW_AUDIT_SCOPES.NONE,
        }),
        autoParsed,
      };
    }
    if (from === FLOW_PHASES.SPIKE) {
      return this.setPhase(FLOW_PHASES.DESIGN, { note: "spike_concluded", nextRound: true, auditScope: FLOW_AUDIT_SCOPES.FULL });
    }
    if (from === FLOW_PHASES.SHIP) {
      this.active = false;
      this.ownerSessionID = null;
      this.history.push({ ts: Date.now(), from, to: "completed", round: this.round, note: "shipped" });
      this.#persist();
      return { ok: true, completed: true, snapshot: this.getSnapshot() };
    }
    return { ok: false, reason: "unknown_phase" };
  }

  stop() {
    const prev = this.active ? this.phase : null;
    this.active = false;
    this.ownerSessionID = null;
    if (prev) {
      this.history.push({ ts: Date.now(), from: prev, to: "stopped", round: this.round, note: "stop" });
    }
    this.#persist();
    return this.getSnapshot();
  }

  getSnapshot() {
    const reviews = this.history.filter((item) => counts(item?.previousAudit));
    return {
      firstBlockers: reviews.length ? blockers(reviews[0].previousAudit) : null,
      previousAudit: this.history.findLast((item) => item?.previousAudit)?.previousAudit,
      active: this.active,
      ownerSessionID: this.ownerSessionID,
      goal: this.goal,
      phase: this.phase,
      gateMode: this.gateMode,
      auditScope: this.auditScope,
      round: this.round,
      artifactDir: this.artifactDir,
      roundDir: this.roundDir,
      auditReportPath: this.auditReportPath,
      audit: { ...this.audit },
      spikeCount: this.spikeCount,
      spike: this.spike ? { ...this.spike } : null,
      filePath: this.filePath,
    };
  }

  formatStatus(limit = 3) {
    if (!this.active) return "[ea] 工作流未启动 · /ea-flow <目标>";
    const snap = this.getSnapshot();
    const round = this.gateMode === "auto" && this.round <= limit ? `${this.round}/${limit}` : this.round;
    const steps = ["design", "build", "blind-audit", "triage", "ship"];
    const index = steps.indexOf(this.phase);
    const lines = [`[ea] ${modes[this.gateMode]} · 第 ${round} 轮 · ${phases[this.phase]}中`];
    if (index >= 0) lines.push(steps.map((step, i) => `${phases[step]} ${i < index ? "✓" : i === index ? "●" : "○"}`).join("　"));
    else if (this.spike) lines.push(`实验 #${this.spike.id} · 预算 ${this.spike.budgetSteps} 步 · ${this.spike.hypothesis}`);
    if (this.goal) lines.push(`目标：${this.goal}`);
    if (counts(this.audit)) lines.push(`本轮盲评：${counts(this.audit)}`);
    else if (counts(snap.previousAudit)) lines.push(`上轮盲评：${counts(snap.previousAudit)}`);
    if (!this.canAgentAdvance({ maxAutoRounds: limit })) lines.push("确认后用 /ea-next 继续");
    lines.push(`产物：${this.artifactDir}`);
    return lines.join("\n");
  }
}
