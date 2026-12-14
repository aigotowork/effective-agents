#!/usr/bin/env node
/**
 * Offline replay harness against real local OpenCode sessions.
 * Reports trigger rates, batch exemptions, cooldown suppression, and
 * 4-category anti-pattern distribution.
 */

import { execFileSync } from "node:child_process";
import { EfficiencyCoordinator, INTERVENTION_LEVELS, TOKEN_MATCH_MODES } from "../src/index.js";

function parseArgs(argv) {
  const opts = { limit: 25, compare: false, samples: 12, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--limit" && argv[i + 1]) opts.limit = Number(argv[++i]) || 25;
    else if (a === "--samples" && argv[i + 1]) opts.samples = Number(argv[++i]) || 12;
    else if (a === "--compare") opts.compare = true;
    else if (a === "--json") opts.json = true;
  }
  return opts;
}

function apiGet(endpoint) {
  const raw = execFileSync("opencode", ["api", "get", endpoint], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(raw);
}

function loadRealSessions(limit) {
  const res = apiGet(`/api/session?limit=${limit}`);
  const list = Array.isArray(res) ? res : res.items || res.data || [];
  const loaded = [];
  for (const s of list) {
    try {
      const ctx = apiGet(`/api/session/${s.id}/context`);
      const messages = Array.isArray(ctx) ? ctx : ctx.items || ctx.data || ctx.messages || [];
      const assistants = messages.filter((m) => m.type === "assistant" && m.tokens);
      if (assistants.length === 0) continue;
      loaded.push({ id: s.id, title: s.title || s.id, assistants });
    } catch {
      // Skip unreadable sessions
    }
  }
  return loaded;
}

function replayWithConfig(sessions, config, maxSamples = 12) {
  const coordinator = new EfficiencyCoordinator({ ...config, mode: "enforce" });
  const totals = {
    sessions: sessions.length,
    steps: 0,
    toolSteps: 0,
    exemptSteps: 0,
    batchedExemptSteps: 0,
    lowSteps: 0,
    level1Triggers: 0,
    level2Triggers: 0,
    suppressedByCooldown: 0,
    patterns: {},
  };
  const samples = [];

  for (const session of sessions) {
    coordinator.handleEvent({
      type: "session.created",
      data: { sessionID: session.id },
    });

    for (let idx = 0; idx < session.assistants.length; idx += 1) {
      const msg = session.assistants[idx];
      totals.steps += 1;

      coordinator.handleEvent({
        type: "session.step.started",
        data: { sessionID: session.id, assistantMessageID: msg.id, agent: msg.agent || "build" },
      });

      const toolParts = (msg.content || []).filter((p) => p.type === "tool");
      for (const part of toolParts) {
        const callID = part.id || `call_${idx}`;
        const name = part.name || part.tool || "tool";
        coordinator.handleEvent({
          type: "session.tool.input.started",
          data: { sessionID: session.id, assistantMessageID: msg.id, id: callID, name },
        });
        coordinator.handleEvent({
          type: "session.tool.called",
          data: {
            sessionID: session.id,
            assistantMessageID: msg.id,
            id: callID,
            input: part.state?.input || {},
            executed: true,
          },
        });
        if (part.state?.status === "error") {
          coordinator.handleEvent({
            type: "session.tool.failed",
            data: { sessionID: session.id, assistantMessageID: msg.id, id: callID, executed: true },
          });
        } else if (Array.isArray(part.state?.content)) {
          coordinator.handleEvent({
            type: "session.tool.success",
            data: {
              sessionID: session.id,
              assistantMessageID: msg.id,
              id: callID,
              content: part.state.content,
              executed: true,
            },
          });
        }
      }

      const outcome = coordinator.handleEvent({
        type: "session.step.ended",
        data: {
          sessionID: session.id,
          assistantMessageID: msg.id,
          finish: msg.finish || "unknown",
          cost: msg.cost || 0,
          tokens: msg.tokens,
        },
      });

      if (!outcome) continue;
      if (outcome.evaluation.exempt) totals.exemptSteps += 1;
      else totals.toolSteps += 1;
      if (outcome.evaluation.batched) totals.batchedExemptSteps += 1;
      if (outcome.evaluation.lowEfficiency) totals.lowSteps += 1;
      if (outcome.suppressedByCooldown) totals.suppressedByCooldown += 1;

      if (outcome.intervention) {
        const ctxEvent = { sessionID: session.id, system: [], messages: [] };
        coordinator.handleContextHook(ctxEvent);
        const p = outcome.intervention.pattern;
        totals.patterns[p] = (totals.patterns[p] || 0) + 1;
        if (outcome.intervention.level === INTERVENTION_LEVELS.BATCH_REPLAN) {
          totals.level1Triggers += 1;
        } else if (outcome.intervention.level === INTERVENTION_LEVELS.ARCHITECTURE_REVIEW) {
          totals.level2Triggers += 1;
        }
        if (samples.length < maxSamples) {
          samples.push({
            session: session.title.slice(0, 24),
            stepIndex: idx,
            level: outcome.intervention.level,
            pattern: p,
            streak: outcome.intervention.consecutiveLowSteps,
            out: outcome.step.outputTokens,
            delta: outcome.step.inputDeltaTokens,
            tools: outcome.step.toolNames.join(","),
          });
        }
      }
    }
  }

  const totalTriggers = totals.level1Triggers + totals.level2Triggers;
  const triggerRatePct = totals.toolSteps > 0 ? +((totalTriggers / totals.toolSteps) * 100).toFixed(2) : 0;

  return { totals: { ...totals, totalTriggers, triggerRatePct }, samples };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const sessions = loadRealSessions(opts.limit);

  if (opts.compare) {
    const profiles = [
      {
        name: "naive_either_no_batch",
        config: {
          tokenMatchMode: TOKEN_MATCH_MODES.EITHER,
          batchToolThreshold: 99,
          cooldownSteps: 0,
        },
      },
      {
        name: "both_no_cooldown",
        config: {
          tokenMatchMode: TOKEN_MATCH_MODES.BOTH,
          batchToolThreshold: 3,
          cooldownSteps: 0,
        },
      },
      {
        name: "default_calibrated",
        config: {},
      },
      {
        name: "strict_3_steps",
        config: {
          consecutiveThreshold: 3,
          escalationThreshold: 5,
          cooldownSteps: 3,
        },
      },
    ];

    const rows = profiles.map((p) => {
      const res = replayWithConfig(sessions, p.config, 0);
      return {
        profile: p.name,
        toolSteps: res.totals.toolSteps,
        batchedExempt: res.totals.batchedExemptSteps,
        L1: res.totals.level1Triggers,
        L2: res.totals.level2Triggers,
        suppressed: res.totals.suppressedByCooldown,
        triggerRate: `${res.totals.triggerRatePct}%`,
      };
    });
    if (opts.json) console.log(JSON.stringify(rows, null, 2));
    else console.table(rows);
    return;
  }

  const result = replayWithConfig(sessions, {}, opts.samples);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log("=== Replay Summary (Default Calibrated Policy) ===");
  console.log(JSON.stringify(result.totals, null, 2));
  if (result.samples.length > 0) {
    console.log("\n=== Trigger Samples ===");
    console.table(result.samples);
  }
}

main();
