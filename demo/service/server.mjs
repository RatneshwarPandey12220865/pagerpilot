// Demo microservice for PagerPilot: real metrics, real logs, injectable faults.
// The same image runs as checkout, payments and inventory (SERVICE_NAME).
import http from "node:http";
import client from "prom-client";

const NAME = process.env.SERVICE_NAME ?? "checkout";
const PORT = Number(process.env.PORT ?? 5001);
const DOWNSTREAMS = (process.env.DOWNSTREAMS ?? "").split(",").filter(Boolean);
const LOKI_URL = process.env.LOKI_URL ?? "";

// ---------- runtime state (what an operator can see and change) ----------
const state = {
  version: process.env.VERSION ?? "1.4.0",
  previousVersion: null,
  deployedAt: new Date().toISOString(),
  replicas: 2,
  flags: { "new-pricing-engine": false, "fast-checkout": true },
};
// ---------- injected faults (hidden from /admin/info, the agent must find them) ----------
const faults = { buggyVersion: null, saturationMs: 0, leaking: false, pricingBug: false };
let leak = [];

// ---------- metrics ----------
const register = new client.Registry();
client.collectDefaultMetrics({ register });
const requests = new client.Counter({ name: "http_requests_total", help: "HTTP requests", labelNames: ["route", "status"], registers: [register] });
const latency = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request latency",
  labelNames: ["route"],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 0.8, 1, 2, 5],
  registers: [register],
});
const info = new client.Gauge({ name: "app_info", help: "Running version", labelNames: ["version"], registers: [register] });
const replicas = new client.Gauge({ name: "app_replicas", help: "Replica count", registers: [register] });
const setInfo = () => {
  info.reset();
  info.set({ version: state.version }, 1);
  replicas.set(state.replicas);
};
setInfo();

// ---------- logs: JSON to stdout, batched to Loki ----------
let batch = [];
function log(level, msg, extra = {}) {
  const line = JSON.stringify({ level, time: new Date().toISOString(), service: NAME, version: state.version, msg, ...extra });
  console.log(line);
  if (LOKI_URL) batch.push({ level, line, ns: `${BigInt(Date.now()) * 1_000_000n}` });
}
setInterval(async () => {
  if (!batch.length) return;
  const items = batch;
  batch = [];
  const byLevel = Object.groupBy(items, (i) => i.level);
  const streams = Object.entries(byLevel).map(([level, xs]) => ({ stream: { service: NAME, level }, values: xs.map((x) => [x.ns, x.line]) }));
  try {
    await fetch(`${LOKI_URL}/loki/api/v1/push`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ streams }) });
  } catch {
    /* Loki down: logs still on stdout */
  }
}, 2000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

async function work(reqId) {
  // Saturation: a slow dependency whose wait scales with load per replica.
  if (faults.saturationMs) {
    const wait = faults.saturationMs * (2 / state.replicas) * rand(0.6, 1.4);
    if (wait > 400) log("warn", "db connection pool wait high", { reqId, waitMs: Math.round(wait), poolSize: 10 * state.replicas });
    await sleep(wait);
  } else {
    await sleep(rand(5, 40));
  }
  if (faults.leaking) {
    const mb = (leak.length * 256) / 1024;
    // Past the "limit" allocations fail instead of growing, so the demo never eats the host's RAM.
    if (mb >= 320) {
      log("error", "allocation failed: heap limit approaching", { reqId, err: { type: "RangeError", message: "Array buffer allocation failed" }, heapMb: Math.round(mb) });
      throw Object.assign(new Error("out of memory"), { status: 503 });
    }
    leak.push(Buffer.alloc(256 * 1024, 1));
  }
  if (faults.buggyVersion === state.version && Math.random() < 0.35) {
    log("error", "charge failed", { reqId, route: "/api/work", err: { type: "TypeError", message: "Cannot read properties of undefined (reading 'amount')", stack: "at charge (src/billing/charge.ts:88:31)" } });
    throw Object.assign(new Error("internal error"), { status: 500 });
  }
  if (state.flags["new-pricing-engine"] && faults.pricingBug && Math.random() < 0.25) {
    log("error", "price calculation failed", { reqId, err: { type: "PricingError", message: "No rate for currency INR in pricing-engine v2" }, flag: "new-pricing-engine" });
    throw Object.assign(new Error("pricing error"), { status: 500 });
  }
  for (const d of DOWNSTREAMS) {
    const res = await fetch(`${d}/api/work`, { headers: { "x-request-id": reqId } }).catch(() => null);
    if (!res || res.status >= 500) {
      log("error", "upstream call failed", { reqId, upstream: d, status: res?.status ?? "unreachable" });
      throw Object.assign(new Error("bad gateway"), { status: 502 });
    }
  }
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}

const send = (res, status, body) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));

const admin = {
  "GET /admin/info": () => ({ service: NAME, ...state }),
  "POST /admin/restart": () => {
    leak = [];
    faults.leaking = false;
    log("info", "service restarted", { replicas: state.replicas });
    return { ok: true, message: `${NAME}: rolling restart of ${state.replicas} replicas complete` };
  },
  "POST /admin/rollback": () => {
    if (!state.previousVersion) return { ok: false, message: "No previous version to roll back to" };
    const from = state.version;
    // One step back only: a second rollback must not roll forward into the bad release again.
    state.version = state.previousVersion;
    state.previousVersion = null;
    state.deployedAt = new Date().toISOString();
    setInfo();
    log("info", "rolled back", { from, to: state.version });
    return { ok: true, message: `${NAME}: rolled back ${from} -> ${state.version}` };
  },
  "POST /admin/scale": (body) => {
    const n = Math.max(1, Math.min(50, Number(body.replicas) || state.replicas));
    const from = state.replicas;
    state.replicas = n;
    setInfo();
    log("info", "scaled", { from, to: n });
    return { ok: true, message: `${NAME}: scaled ${from} -> ${n} replicas` };
  },
  "POST /admin/flag": (body) => {
    if (!(body.flag in state.flags)) return { ok: false, message: `Unknown flag ${body.flag}` };
    state.flags[body.flag] = Boolean(body.enabled);
    log("info", "feature flag changed", { flag: body.flag, enabled: Boolean(body.enabled) });
    return { ok: true, message: `${NAME}: flag ${body.flag} = ${Boolean(body.enabled)}` };
  },
  // ----- chaos controls (used by demo/chaos.mjs, not exposed to the agent) -----
  "POST /admin/deploy": (body) => {
    state.previousVersion = state.version;
    state.version = String(body.version);
    state.deployedAt = new Date().toISOString();
    if (body.buggy) faults.buggyVersion = state.version;
    setInfo();
    log("info", "deployed", { version: state.version, previous: state.previousVersion, commit: body.commit ?? "a1b2c3d" });
    return { ok: true };
  },
  "POST /admin/chaos": (body) => {
    if ("saturationMs" in body) faults.saturationMs = Number(body.saturationMs) || 0;
    if ("leaking" in body) faults.leaking = Boolean(body.leaking);
    if ("pricingBug" in body) faults.pricingBug = Boolean(body.pricingBug);
    return { ok: true, faults };
  },
  "POST /admin/reset": () => {
    Object.assign(faults, { buggyVersion: null, saturationMs: 0, leaking: false, pricingBug: false });
    leak = [];
    state.replicas = 2;
    state.flags["new-pricing-engine"] = false;
    setInfo();
    return { ok: true };
  },
};

http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const key = `${req.method} ${url.pathname}`;
    try {
      if (url.pathname === "/metrics") {
        res.writeHead(200, { "Content-Type": register.contentType }).end(await register.metrics());
        return;
      }
      if (url.pathname === "/health") return send(res, 200, { ok: true });
      if (admin[key]) return send(res, 200, admin[key](req.method === "POST" ? await readJson(req) : {}));
      if (url.pathname === "/api/work") {
        const reqId = req.headers["x-request-id"] ?? crypto.randomUUID();
        const end = latency.startTimer({ route: "/api/work" });
        try {
          await work(String(reqId));
          requests.inc({ route: "/api/work", status: "200" });
          send(res, 200, { ok: true, service: NAME });
        } catch (err) {
          const status = err.status ?? 500;
          requests.inc({ route: "/api/work", status: String(status) });
          send(res, status, { error: err.message });
        } finally {
          end();
        }
        return;
      }
      send(res, 404, { error: "not found" });
    } catch (err) {
      send(res, 500, { error: String(err) });
    }
  })
  .listen(PORT, () => log("info", "listening", { port: PORT, downstreams: DOWNSTREAMS }));
