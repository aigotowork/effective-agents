import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TELEMETRY_LOG_PATH } from "../contracts.js";
import { TelemetryAggregator } from "./TelemetryAggregator.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, "ui.html");

export const DEFAULT_DASHBOARD_PORT = 4174;
export const DEFAULT_DASHBOARD_HOST = "0.0.0.0";

function detectLanIpv4() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const info of list || []) {
      if (info && info.family === "IPv4" && !info.internal) {
        return info.address;
      }
    }
  }
  return "127.0.0.1";
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(html);
}

/**
 * Build a self-contained static HTML report snapshot by embedding initial JSON payload.
 * @param {string} logPath
 * @param {{ dbPath?: string | null, rollupPath?: string | null }} [options]
 * @returns {string}
 */
export function renderStaticReportHtml(logPath = DEFAULT_TELEMETRY_LOG_PATH, options = {}) {
  const aggregator = new TelemetryAggregator(logPath, options);
  const overview = aggregator.getOverview();
  const details = {};
  for (const s of overview.sessions.slice(0, 40)) {
    const d = aggregator.getSessionDetail(s.sessionID);
    if (d) details[s.sessionID] = d;
  }
  const rawUi = fs.readFileSync(UI_HTML_PATH, "utf8");
  const payload = JSON.stringify({ overview, details }).replace(/</g, "\\u003c");
  const inject = `<script>window.__EA_STATIC_SNAPSHOT__ = ${payload};</script>`;
  return rawUi.replace("<!-- __EA_STATIC_INJECT__ -->", inject);
}

/**
 * Lightweight zero-dependency HTTP + SSE server for Effective Agents telemetry.
 */
export class DashboardServer {
  /**
   * @param {{ logPath?: string, host?: string, port?: number, dbPath?: string | null, rollupPath?: string | null }} [options]
   */
  constructor({
    logPath = DEFAULT_TELEMETRY_LOG_PATH,
    host = DEFAULT_DASHBOARD_HOST,
    port = DEFAULT_DASHBOARD_PORT,
    dbPath = undefined,
    rollupPath = undefined,
  } = {}) {
    this.logPath = logPath;
    this.host = host;
    this.port = port;
    this.dbPath = dbPath;
    this.rollupPath = rollupPath;
    this.aggregator = new TelemetryAggregator(logPath, {
      ...(dbPath !== undefined ? { dbPath } : {}),
      ...(rollupPath !== undefined ? { rollupPath } : {}),
    });
    this.server = null;
    this.sseClients = new Set();
    this.pollTimer = null;
    this.lastSig = null;
    this.startedAt = null;
    this.actualPort = null;
  }

  get running() {
    return Boolean(this.server && this.server.listening);
  }

  getUrl() {
    const port = this.actualPort || this.port;
    const displayHost = this.host === "0.0.0.0" || this.host === "::" ? detectLanIpv4() : this.host;
    return `http://${displayHost}:${port}`;
  }

  async start() {
    if (this.running) {
      return { url: this.getUrl(), port: this.actualPort, alreadyRunning: true };
    }

    await this.aggregator.ready();
    const uiHtml = fs.readFileSync(UI_HTML_PATH, "utf8");
    this.lastSig = this.aggregator.getSignature();

    this.server = http.createServer((req, res) => {
      try {
        const parsed = new URL(req.url || "/", "http://localhost");
        const pathname = parsed.pathname;

        if (pathname === "/" || pathname === "/index.html") {
          return sendHtml(res, 200, uiHtml);
        }

        if (pathname === "/api/overview") {
          const overview = this.aggregator.getOverview({
            project: parsed.searchParams.get("project") || "",
            profile: parsed.searchParams.get("profile") || "",
            model: parsed.searchParams.get("model") || "",
            role: parsed.searchParams.get("role") || "",
            rangeHours: Number(parsed.searchParams.get("range")) || 0,
            query: parsed.searchParams.get("q") || "",
            excludeNoise: parsed.searchParams.get("excludeNoise") === "1",
            granularity: parsed.searchParams.get("granularity") || "day",
            archetype: parsed.searchParams.get("archetype") || "",
            onlyAlert: parsed.searchParams.get("onlyAlert") === "1",
          });
          return sendJson(res, 200, overview);
        }

        if (pathname.startsWith("/api/session/")) {
          const sessionID = decodeURIComponent(pathname.slice("/api/session/".length));
          const detail = this.aggregator.getSessionDetail(sessionID);
          if (!detail) return sendJson(res, 404, { error: "Session not found" });
          return sendJson(res, 200, detail);
        }

        if (pathname === "/api/report") {
          const html = renderStaticReportHtml(this.logPath, {
            ...(this.dbPath !== undefined ? { dbPath: this.dbPath } : {}),
            ...(this.rollupPath !== undefined ? { rollupPath: this.rollupPath } : {}),
          });
          const stamp = new Date().toISOString().slice(0, 10);
          return sendHtml(res, 200, html, {
            "Content-Disposition": `attachment; filename="ea-telemetry-report-${stamp}.html"`,
          });
        }

        if (pathname === "/api/stream") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          res.write(`data: ${JSON.stringify({ type: "ready", sig: this.lastSig })}\n\n`);
          this.sseClients.add(res);
          req.on("close", () => {
            this.sseClients.delete(res);
          });
          return;
        }

        return sendJson(res, 404, { error: "Not found" });
      } catch (err) {
        return sendJson(res, 500, { error: err?.message || "Internal error" });
      }
    });

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this.server?.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        this.server?.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.port, this.host);
    });

    const addr = this.server.address();
    this.actualPort = typeof addr === "object" && addr ? addr.port : this.port;
    this.startedAt = Date.now();

    // Lightweight 2s mtime poll (zero CPU when idle, no flaky fs.watch across rotations)
    this.pollTimer = setInterval(() => {
      if (this.sseClients.size === 0) return;
      const sig = this.aggregator.getSignature();
      if (sig !== this.lastSig) {
        this.lastSig = sig;
        const frame = `data: ${JSON.stringify({ type: "update", sig })}\n\n`;
        for (const client of this.sseClients) {
          try { client.write(frame); } catch { this.sseClients.delete(client); }
        }
      }
    }, 2000);
    this.pollTimer.unref?.();

    return { url: this.getUrl(), port: this.actualPort, alreadyRunning: false };
  }

  async stop() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const client of this.sseClients) {
      try { client.end(); } catch { /* ignore */ }
    }
    this.sseClients.clear();
    if (!this.server) return false;
    const srv = this.server;
    this.server = null;
    this.actualPort = null;
    await new Promise((resolve) => srv.close(() => resolve()));
    return true;
  }
}

// Process-wide singleton manager for `/ea-dashboard` inside OpenCode
const SINGLETON_KEY = Symbol.for("effective-agents.dashboard.singleton");

export async function startSharedDashboard({ logPath = DEFAULT_TELEMETRY_LOG_PATH, host = DEFAULT_DASHBOARD_HOST, port = DEFAULT_DASHBOARD_PORT } = {}) {
  let instance = globalThis[SINGLETON_KEY];
  if (instance && instance.running) {
    return { url: instance.getUrl(), port: instance.actualPort, alreadyRunning: true };
  }
  instance = new DashboardServer({ logPath, host, port });
  const res = await instance.start();
  globalThis[SINGLETON_KEY] = instance;
  return res;
}

export async function stopSharedDashboard() {
  const instance = globalThis[SINGLETON_KEY];
  if (!instance || !instance.running) return false;
  await instance.stop();
  delete globalThis[SINGLETON_KEY];
  return true;
}

export function getSharedDashboardStatus() {
  const instance = globalThis[SINGLETON_KEY];
  if (!instance || !instance.running) return { running: false, url: null, port: null };
  return { running: true, url: instance.getUrl(), port: instance.actualPort, startedAt: instance.startedAt };
}
