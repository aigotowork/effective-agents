import { PROFILES, RUNTIME_MODES } from "../contracts.js";
import { normalizePruneRecord } from "../domain/EpochAnchor.js";
import { FlowState } from "../domain/FlowState.js";
import { SessionEfficiencyState } from "../domain/SessionEfficiencyState.js";

const MAX_TRACKED_SESSIONS = 200;

/**
 * Single source of truth for per-session runtime state and atomic `ctx.storage` persistence.
 * Eliminates memory/storage split-brain by routing all prune watermark transitions through
 * one place with optimistic concurrency checks.
 */
export class SessionStore {
  /**
   * @param {{
   *   config: any,
   *   registry: import("./SubagentRegistry.js").SubagentRegistry,
   *   getSessionEnabled: (state: SessionEfficiencyState | null | undefined) => boolean,
   *   getSessionMode: (state: SessionEfficiencyState | null | undefined) => string,
   *   getSessionProfile: (state: SessionEfficiencyState | null | undefined) => string,
   * }} deps
   */
  constructor({ config, registry, getSessionEnabled, getSessionMode, getSessionProfile }) {
    this.config = config;
    this.registry = registry;
    this.getSessionEnabled = getSessionEnabled;
    this.getSessionMode = getSessionMode;
    this.getSessionProfile = getSessionProfile;
    /** @type {Map<string, SessionEfficiencyState>} */
    this.sessions = new Map();
    /** @type {any | null} */
    this.storage = null;
    this.revCounter = 0;
  }

  /**
   * Attach OpenCode `ctx.storage` adapter for automatic persistence.
   * @param {any | null} storage
   */
  attachStorage(storage) {
    this.storage = storage || null;
  }

  /**
   * Hydrate persisted `prune:*` watermarks from `ctx.storage` on plugin startup.
   * Discards unresolved `pendingKeepRecent` entries so they can never fire on a future turn.
   */
  async hydrateFromStorage() {
    if (!this.storage || typeof this.storage.scan !== "function") return;
    try {
      const page = await this.storage.scan({ prefix: "prune:", limit: 200 });
      for (const entry of page?.entries || []) {
        if (typeof entry?.key !== "string" || !entry.key.startsWith("prune:")) continue;
        const sessionID = entry.key.slice(6);
        if (entry.value?.pendingKeepRecent != null) {
          await this.storage.remove?.(entry.key);
        } else {
          this.setPruneState(sessionID, entry.value, { persist: false });
        }
      }
    } catch {
      // Storage scan is best-effort
    }
  }

  /**
   * @param {string} sessionID
   * @returns {SessionEfficiencyState | undefined}
   */
  get(sessionID) {
    return sessionID ? this.sessions.get(sessionID) : undefined;
  }

  /**
   * @param {string} sessionID
   * @param {{ isSubagent?: boolean, parentID?: string | null }} [options]
   * @returns {SessionEfficiencyState}
   */
  getOrCreate(sessionID, options = {}) {
    let state = this.sessions.get(sessionID);
    if (!state) {
      if (this.sessions.size >= MAX_TRACKED_SESSIONS) {
        let oldestID = null;
        let oldestTs = Infinity;
        for (const [id, s] of this.sessions.entries()) {
          if (s.lastActivityAt < oldestTs) {
            oldestTs = s.lastActivityAt;
            oldestID = id;
          }
        }
        if (oldestID) this.sessions.delete(oldestID);
      }
      state = new SessionEfficiencyState(sessionID, options);
      state.flow = new FlowState(this.config.projectDir, {
        sessionID,
        defaultGateMode: this.config.flowGateMode,
      });
      this.sessions.set(sessionID, state);
    } else if (options.isSubagent) {
      state.isSubagent = true;
    }
    const parentID = options.parentID || state.parentID || this.registry.getSession(sessionID)?.parentID;
    if (parentID && !state.inheritedProfile) {
      state.parentID = parentID;
      state.isSubagent = true;
      const parent = this.sessions.get(parentID);
      const team =
        !parent?.isSubagent &&
        this.getSessionEnabled(parent) &&
        this.getSessionMode(parent) === RUNTIME_MODES.ENFORCE &&
        this.getSessionProfile(parent) === PROFILES.SPRINT_TEAM;
      state.inheritedProfile = team
        ? PROFILES.SPRINT
        : this.config.profile === PROFILES.SPRINT_TEAM
          ? PROFILES.STANDARD
          : this.config.profile;
    }
    state.lastActivityAt = Date.now();
    return state;
  }

  /**
   * Delete a session from memory and remove its persisted prune state.
   * @param {string} sessionID
   */
  deleteSession(sessionID) {
    if (!sessionID) return;
    this.sessions.delete(sessionID);
    if (this.storage?.remove) {
      void Promise.resolve(this.storage.remove(`prune:${sessionID}`)).catch(() => {});
    }
  }

  /**
   * Atomically set a session's prune watermark in memory and (optionally) persist to storage.
   * @param {string} sessionID
   * @param {any} pruneState
   * @param {{ persist?: boolean, clearStats?: boolean }} [options]
   * @returns {Promise<void> | void}
   */
  setPruneState(sessionID, pruneState, { persist = false, clearStats = false } = {}) {
    if (!sessionID || !pruneState || typeof pruneState !== "object") return;
    const state = this.getOrCreate(sessionID);
    const normalized = normalizePruneRecord({
      ...pruneState,
      rev: ++this.revCounter,
    });
    state.pruneState = normalized;
    if (clearStats) state.lastPruneStats = null;
    if (persist && this.storage?.set) {
      const key = `prune:${sessionID}`;
      return Promise.resolve(this.storage.set(key, normalized)).catch(() => {});
    }
  }

  /**
   * Atomically clear a session's prune watermark in memory and remove from storage
   * using optimistic concurrency check against `priorUpdatedAt`.
   * @param {string} sessionID
   * @param {{ priorUpdatedAt?: number | null, persist?: boolean }} [options]
   * @returns {Promise<void> | void}
   */
  clearPruneState(sessionID, { priorUpdatedAt = null, persist = true } = {}) {
    if (!sessionID) return;
    const state = this.sessions.get(sessionID);
    if (state) {
      state.pruneState = null;
      state.lastPruneStats = null;
    }
    if (!persist || !this.storage?.remove) return;
    const key = `prune:${sessionID}`;
    return (async () => {
      try {
        if (priorUpdatedAt != null && typeof this.storage.get === "function") {
          const stored = await this.storage.get(key);
          if (stored?.updatedAt != null && stored.updatedAt !== priorUpdatedAt) return;
        }
        if (this.sessions.get(sessionID)?.pruneState !== null && this.sessions.get(sessionID)?.pruneState !== undefined) {
          return;
        }
        await this.storage.remove(key);
      } catch {
        // Best-effort storage cleanup; epoch validation still protects reload.
      }
    })();
  }

  /**
   * Apply a `{ op: "set" | "remove", value?: any }` persistence action through SessionStore.
   * Keeps all `ctx.storage` writes inside one authority.
   * @param {string} sessionID
   * @param {{ op: "set" | "remove", value?: any } | null | undefined} persistPrune
   */
  async persistPruneAction(sessionID, persistPrune) {
    if (!sessionID || !persistPrune || !this.storage) return;
    try {
      if (persistPrune.op === "set" && typeof this.storage.set === "function") {
        const normalized = normalizePruneRecord(persistPrune.value);
        if (normalized) await this.storage.set(`prune:${sessionID}`, normalized);
      } else if (persistPrune.op === "remove" && typeof this.storage.remove === "function") {
        await this.storage.remove(`prune:${sessionID}`);
      }
    } catch {
      // Best-effort persistence
    }
  }
}
