import fs from "node:fs";
import path from "node:path";
import { FLOW_PHASES, FLOW_PHASE_ORDER, FLOW_STATE_REL_PATH } from "../contracts.js";

const VALID_PHASES = new Set(FLOW_PHASE_ORDER);

function asNonNegativeIntOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * Domain aggregate for the soft 4+1 phase product-delivery workflow:
 * DESIGN -> BUILD -> BLIND_AUDIT -> TRIAGE -> (DESIGN next round | SHIP).
 *
 * Persists state to `<projectDir>/.ea/flow.json` when `projectDir` is provided,
 * serving as a lightweight single source of truth across turns and restarts.
 */
export class FlowState {
  /**
   * @param {string | null} [projectDir]
   */
  constructor(projectDir = null) {
    this.projectDir = projectDir;
    this.active = false;
    this.goal = "";
    this.phase = FLOW_PHASES.DESIGN;
    this.round = 1;
    this.audit = {
      p0: null,
      p1: null,
      p2: null,
      reportPath: ".ea/rounds/r1/audit.md",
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
    return this.projectDir ? path.join(this.projectDir, FLOW_STATE_REL_PATH) : null;
  }

  get roundDir() {
    return `.ea/rounds/r${this.round}`;
  }

  get auditReportPath() {
    return `${this.roundDir}/audit.md`;
  }

  /**
   * Refresh state from disk if another process/command updated `.ea/flow.json`.
   */
  sync() {
    this.#loadFromDisk();
    return this;
  }

  #loadFromDisk() {
    const fp = this.filePath;
    if (!fp || !fs.existsSync(fp)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(fp, "utf8"));
      if (!raw || typeof raw !== "object") return;
      this.active = raw.active === true;
      this.goal = typeof raw.goal === "string" ? raw.goal : "";
      this.phase = VALID_PHASES.has(raw.phase) ? raw.phase : FLOW_PHASES.DESIGN;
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
                  : `.ea/spikes/s${raw.spike.id || 1}.md`,
            }
          : null;
      this.history = Array.isArray(raw.history) ? raw.history.slice(-50) : [];
      this.updatedAt = typeof raw.updatedAt === "number" ? raw.updatedAt : null;
    } catch {
      // Ignore malformed state file
    }
  }

  #persist() {
    this.updatedAt = Date.now();
    const fp = this.filePath;
    if (!fp) return;
    try {
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      if (this.active) {
        fs.mkdirSync(path.join(this.projectDir, this.roundDir), { recursive: true });
        if (this.phase === FLOW_PHASES.SPIKE || this.spike) {
          fs.mkdirSync(path.join(this.projectDir, ".ea", "spikes"), { recursive: true });
        }
      }
      const payload = {
        version: 2,
        active: this.active,
        goal: this.goal,
        phase: this.phase,
        round: this.round,
        artifacts: {
          spec: ".ea/spec.md",
          decisions: ".ea/decisions.md",
          backlog: ".ea/backlog.md",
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
      fs.writeFileSync(fp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    } catch {
      // Never disrupt session hot path on filesystem errors
    }
  }

  /**
   * Start or restart the flow at Round 1 DESIGN.
   * @param {string} [goal]
   */
  start(goal = "") {
    const prev = this.active ? this.phase : null;
    this.active = true;
    this.goal = typeof goal === "string" ? goal.trim() : "";
    this.phase = FLOW_PHASES.DESIGN;
    this.round = 1;
    this.audit = { p0: null, p1: null, p2: null, reportPath: this.auditReportPath };
    this.spike = null;
    this.history.push({ ts: Date.now(), from: prev, to: this.phase, round: this.round, note: "start" });
    this.#persist();
    return this.getSnapshot();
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
   * @param {{ hypothesis?: string, winMetric?: string, worktree?: string, budgetSteps?: number }} [options]
   */
  startSpike({ hypothesis = "", winMetric = "", worktree = "", budgetSteps = 6 } = {}) {
    const prev = this.active ? this.phase : null;
    this.active = true;
    this.spikeCount += 1;
    const id = this.spikeCount;
    this.spike = {
      id,
      hypothesis: String(hypothesis || "").trim(),
      winMetric: String(winMetric || "").trim(),
      worktree: String(worktree || "").trim(),
      budgetSteps: Number.isInteger(budgetSteps) && budgetSteps > 0 ? budgetSteps : 6,
      reportPath: `.ea/spikes/s${id}.md`,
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
  setPhase(targetPhase, { note = "manual", nextRound = false } = {}) {
    if (!VALID_PHASES.has(targetPhase)) {
      return { ok: false, error: `Invalid phase: ${targetPhase}` };
    }
    const prev = this.active ? this.phase : null;
    this.active = true;
    if (nextRound) {
      this.round += 1;
      this.audit = { p0: null, p1: null, p2: null, reportPath: this.auditReportPath };
    }
    this.phase = targetPhase;
    this.history.push({ ts: Date.now(), from: prev, to: targetPhase, round: this.round, note });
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
   * @param {{ force?: boolean }} [options]
   */
  advance({ force = false } = {}) {
    if (!this.active) {
      return { ok: false, reason: "not_active" };
    }
    const from = this.phase;
    if (from === FLOW_PHASES.DESIGN) {
      return this.setPhase(FLOW_PHASES.BUILD, { note: "advance" });
    }
    if (from === FLOW_PHASES.BUILD) {
      return this.setPhase(FLOW_PHASES.BLIND_AUDIT, { note: "advance" });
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
      if (!hasCounts && !force) {
        return { ok: false, reason: "audit_counts_required", snapshot: this.getSnapshot() };
      }
      const hasBlocking = hasCounts && (this.audit.p0 > 0 || this.audit.p1 > 0);
      if (hasBlocking && !force) {
        return {
          ...this.setPhase(FLOW_PHASES.DESIGN, { note: "triage_reloop", nextRound: true }),
          autoParsed,
        };
      }
      return {
        ...this.setPhase(FLOW_PHASES.SHIP, { note: force ? "triage_force_ship" : "triage_converged" }),
        autoParsed,
      };
    }
    if (from === FLOW_PHASES.SPIKE) {
      return this.setPhase(FLOW_PHASES.DESIGN, { note: "spike_concluded", nextRound: true });
    }
    if (from === FLOW_PHASES.SHIP) {
      this.active = false;
      this.history.push({ ts: Date.now(), from, to: "completed", round: this.round, note: "shipped" });
      this.#persist();
      return { ok: true, completed: true, snapshot: this.getSnapshot() };
    }
    return { ok: false, reason: "unknown_phase" };
  }

  stop() {
    const prev = this.active ? this.phase : null;
    this.active = false;
    if (prev) {
      this.history.push({ ts: Date.now(), from: prev, to: "stopped", round: this.round, note: "stop" });
    }
    this.#persist();
    return this.getSnapshot();
  }

  getSnapshot() {
    return {
      active: this.active,
      goal: this.goal,
      phase: this.phase,
      round: this.round,
      roundDir: this.roundDir,
      auditReportPath: this.auditReportPath,
      audit: { ...this.audit },
      spikeCount: this.spikeCount,
      spike: this.spike ? { ...this.spike } : null,
      filePath: this.filePath,
    };
  }

  formatStatus() {
    if (!this.active) {
      return `flow: inactive (last_phase=${this.phase}, round=${this.round}${this.goal ? `, goal="${this.goal}"` : ""})`;
    }
    const auditStr =
      this.audit.p0 !== null && this.audit.p1 !== null
        ? `P0=${this.audit.p0}, P1=${this.audit.p1}, P2=${this.audit.p2 ?? 0}`
        : "unrecorded";
    const lines = [
      `flow: ACTIVE | phase=${this.phase.toUpperCase()} | round=${this.round}${this.goal ? ` | goal="${this.goal}"` : ""}`,
      `artifacts: spec=.ea/spec.md, decisions=.ea/decisions.md, audit=${this.auditReportPath} (${auditStr})`,
    ];
    if (this.spike && this.phase === FLOW_PHASES.SPIKE) {
      lines.push(
        `spike: s${this.spike.id} (budget=${this.spike.budgetSteps} steps, report=${this.spike.reportPath}${this.spike.hypothesis ? `, hypothesis="${this.spike.hypothesis}"` : ""})`,
      );
    }
    return lines.join("\n");
  }
}
