import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export const text = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });
export const fail = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }], isError: true });

/** Keep tool output inside a budget the model can actually read. */
export function clip(s: string, max = 12_000): string {
  return s.length <= max ? s : `${s.slice(0, max)}\n… [truncated ${s.length - max} chars]`;
}

export async function getJson<T>(url: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const body = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${new URL(url).pathname} -> ${res.status}: ${body.slice(0, 300)}`);
  return JSON.parse(body) as T;
}

/** Wrap a handler so thrown errors become MCP tool errors the model can read and react to. */
export function safe<A>(fn: (args: A) => Promise<CallToolResult>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return await fn(args);
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  };
}

export const fmt = (n: number) => (Math.abs(n) >= 1000 || Number.isInteger(n) ? String(Math.round(n * 100) / 100) : n.toPrecision(3));
