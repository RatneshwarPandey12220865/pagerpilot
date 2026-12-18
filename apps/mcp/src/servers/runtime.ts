import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { demoServices, env, hmacSha256Hex } from "@pagerpilot/core";
import { z } from "zod";
import { getJson, safe, text } from "../util";

/**
 * Runtime control: the only server that changes production.
 * The investigating agent never sees the mutating tools; they are called by the
 * remediation activity after a human (or the low-risk auto policy) approves.
 *
 * Backends:
 *  - demo:    the demo services' /admin API (see demo/service)
 *  - webhook: a signed POST to your own automation (Argo, Spinnaker, a Lambda, ...)
 */
async function call(action: string, service: string, params: Record<string, unknown> = {}) {
  const result = await send(action, service, params);
  // Backends answer {ok: false, message} when they refuse; that must surface as a failed action.
  if (result.ok === false) throw new Error(typeof result.message === "string" ? result.message : `${action} was refused`);
  return result;
}

async function send(action: string, service: string, params: Record<string, unknown>) {
  if (env.RUNTIME_BACKEND === "webhook") {
    if (!env.RUNTIME_WEBHOOK_URL || !env.RUNTIME_WEBHOOK_SECRET) throw new Error("RUNTIME_WEBHOOK_URL and RUNTIME_WEBHOOK_SECRET are required for the webhook backend");
    const body = JSON.stringify({ action, service, params, at: new Date().toISOString() });
    return getJson<Record<string, unknown>>(env.RUNTIME_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-PagerPilot-Signature": `sha256=${hmacSha256Hex(env.RUNTIME_WEBHOOK_SECRET, body)}` },
      body,
    }, 60_000);
  }
  const base = demoServices()[service];
  if (!base) throw new Error(`Unknown service "${service}". Known: ${Object.keys(demoServices()).join(", ")}`);
  return action === "info"
    ? getJson<Record<string, unknown>>(`${base}/admin/info`)
    : getJson<Record<string, unknown>>(`${base}/admin/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params) }, 60_000);
}

const service = z.string().min(1).describe("Service name, e.g. payments");
const WRITE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;

export function createRuntimeServer() {
  const server = new McpServer({ name: "pagerpilot-runtime", version: "0.1.0" });

  server.registerTool(
    "runtime_service_info",
    {
      title: "Service runtime info",
      description: "Current version, previous version, last deploy time, replica count and feature flags of a service.",
      inputSchema: { service },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    safe(async ({ service }) => text(JSON.stringify(await call("info", service), null, 2))),
  );

  server.registerTool(
    "restart_service",
    { title: "Restart service", description: "Rolling restart of every instance of a service.", inputSchema: { service }, annotations: WRITE },
    safe(async ({ service }) => text(JSON.stringify(await call("restart", service)))),
  );

  server.registerTool(
    "rollback_deploy",
    { title: "Roll back deploy", description: "Redeploy the previous version of a service.", inputSchema: { service }, annotations: WRITE },
    safe(async ({ service }) => text(JSON.stringify(await call("rollback", service)))),
  );

  server.registerTool(
    "scale_service",
    {
      title: "Scale service",
      description: "Set the replica count of a service.",
      inputSchema: { service, replicas: z.number().int().min(1).max(50) },
      annotations: WRITE,
    },
    safe(async ({ service, replicas }) => text(JSON.stringify(await call("scale", service, { replicas })))),
  );

  server.registerTool(
    "toggle_feature_flag",
    {
      title: "Toggle feature flag",
      description: "Turn a feature flag on or off for a service.",
      inputSchema: { service, flag: z.string().min(1), enabled: z.boolean() },
      annotations: WRITE,
    },
    safe(async ({ service, flag, enabled }) => text(JSON.stringify(await call("flag", service, { flag, enabled })))),
  );

  return server;
}

