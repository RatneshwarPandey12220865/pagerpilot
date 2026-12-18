import Anthropic from "@anthropic-ai/sdk";
import {
  appendEvent,
  db,
  env,
  getSettings,
  recordToolCall,
  redis,
  schema,
  searchPastIncidents,
  searchRunbooks,
  type ActionKind,
} from "@pagerpilot/core";
import { and, asc, eq, sql } from "drizzle-orm";
import { McpHub } from "../mcp";
import { buildIncidentBrief, SYSTEM_PROMPT } from "./prompt";
import { actionParams, describeAction, effectiveRisk, LOCAL_TOOLS, LocalInputs, type LocalToolName } from "./tools";

type Msg = Anthropic.Beta.Messages.BetaMessageParam;
type ToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;
type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

const anthropic = new Anthropic();
const MAX_PROPOSALS = 3;
const MCP_SERVERS = ["prometheus", "loki", "github", "sentry", "runtime"];

export const haltKey = (incidentId: string) => `incident:${incidentId}:halt`;

export interface InvestigationResult {
  concluded: boolean;
  proposals: { id: string; risk: "low" | "medium" | "high" }[];
}

interface Hooks {
  heartbeat(detail?: unknown): void;
}

/**
 * The investigation agent: a manual tool-use loop so every step can be recorded,
 * checked against the kill switch, and shown live on the incident timeline.
 */
export async function investigate(incidentId: string, hooks: Hooks): Promise<InvestigationResult> {
  const [incident] = await db.select().from(schema.incidents).where(eq(schema.incidents.id, incidentId));
  if (!incident) throw new Error(`Incident ${incidentId} not found`);
  const alerts = await db.select().from(schema.alerts).where(eq(schema.alerts.incidentId, incidentId)).orderBy(asc(schema.alerts.startsAt));

  const query = `${incident.service} ${incident.title} ${alerts.map((a) => a.annotations.description ?? "").join(" ")}`.slice(0, 1000);
  const [past, runbooks] = await Promise.all([
    searchPastIncidents(query).catch(() => []),
    searchRunbooks(query).catch(() => []),
  ]);

  const hub = await McpHub.connect(MCP_SERVERS);
  if (hub.unavailable.length) {
    await appendEvent({
      incidentId,
      kind: "note",
      actor: "agent",
      title: "Some tools are unavailable",
      body: hub.unavailable.map((u) => `${u.server}: ${u.error}`).join("\n"),
    });
  }

  const mcpTools: Anthropic.Beta.Messages.BetaTool[] = hub.readOnlyTools().map((t) => ({
    name: t.tool.name,
    description: (t.tool.description ?? t.tool.title ?? t.tool.name).slice(0, 1024),
    input_schema: t.tool.inputSchema as Anthropic.Beta.Messages.BetaTool.InputSchema,
    eager_input_streaming: true,
  }));
  const tools = [...mcpTools, ...LOCAL_TOOLS];

  const messages: Msg[] = [{ role: "user", content: buildIncidentBrief(incident, alerts, past, runbooks) }];
  const result: InvestigationResult = { concluded: false, proposals: [] };
  let currentHypothesis: string | null = null;
  const hypotheses = new Set<string>();
  let jsonRetries = 0;

  const usage = async (u: Anthropic.Beta.Messages.BetaUsage) => {
    await db
      .update(schema.incidents)
      .set({
        llmInputTokens: sql`${schema.incidents.llmInputTokens} + ${u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)}`,
        llmOutputTokens: sql`${schema.incidents.llmOutputTokens} + ${u.output_tokens}`,
      })
      .where(eq(schema.incidents.id, incidentId));
  };

  async function stopReason(): Promise<string | null> {
    if ((await getSettings()).killSwitch) return "Kill switch is on";
    if (await redis().get(haltKey(incidentId))) return "Halted by an engineer";
    return null;
  }

  // ---------- local tools ----------
  async function runLocal(name: LocalToolName, raw: unknown): Promise<string> {
    const parsed = LocalInputs[name].safeParse(raw);
    if (!parsed.success) throw new InputError(parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));

    switch (name) {
      case "search_past_incidents": {
        const rows = await searchPastIncidents((parsed.data as { query: string }).query, 5);
        return rows.length ? rows.map((r) => `#${r.number} ${r.title} (${r.service}): ${r.rootCause ?? "no root cause recorded"}`).join("\n") : "No similar past incidents.";
      }
      case "search_runbooks": {
        const rows = await searchRunbooks((parsed.data as { query: string }).query, 3);
        return rows.length ? rows.map((r) => `## ${r.title}\n${r.content.slice(0, 3000)}`).join("\n\n") : "No matching runbooks.";
      }
      case "record_hypothesis": {
        const d = parsed.data as { statement: string; likelihood: string };
        const ev = await appendEvent({ incidentId, kind: "hypothesis", actor: "agent", title: d.statement, data: { likelihood: d.likelihood } });
        hypotheses.add(ev.id);
        currentHypothesis = ev.id;
        return `Recorded. hypothesis_id=${ev.id}`;
      }
      case "record_finding": {
        const d = parsed.data as { hypothesis_id: string; verdict: string; summary: string; evidence: string };
        if (!hypotheses.has(d.hypothesis_id)) throw new InputError(`Unknown hypothesis_id. Known: ${[...hypotheses].join(", ") || "none yet"}`);
        currentHypothesis = d.hypothesis_id;
        await appendEvent({ incidentId, kind: "finding", actor: "agent", title: d.summary, body: d.evidence || null, parentId: d.hypothesis_id, data: { verdict: d.verdict } });
        return "Recorded.";
      }
      case "propose_remediation": {
        const d = parsed.data as import("zod").infer<(typeof LocalInputs)["propose_remediation"]>;
        if (result.proposals.length >= MAX_PROPOSALS) throw new InputError(`At most ${MAX_PROPOSALS} proposals per incident.`);
        if (d.hypothesis_id && !hypotheses.has(d.hypothesis_id)) throw new InputError("Unknown hypothesis_id.");
        const kind = d.kind as ActionKind;
        const params = actionParams(d);
        const risk = effectiveRisk(kind, d.risk);
        const [action] = await db
          .insert(schema.actions)
          .values({ incidentId, kind, params, rationale: d.rationale, risk, hypothesisEventId: d.hypothesis_id ?? currentHypothesis })
          .returning();
        result.proposals.push({ id: action!.id, risk });
        await appendEvent({
          incidentId,
          kind: "action_proposed",
          actor: "agent",
          title: describeAction(kind, params),
          body: d.rationale,
          parentId: d.hypothesis_id ?? currentHypothesis,
          data: { actionId: action!.id, kind, params, risk, requestedRisk: d.risk },
        });
        return `Proposal recorded (risk=${risk}${risk !== d.risk ? `, raised from ${d.risk} by policy` : ""}). It runs only after approval.`;
      }
      case "submit_conclusion": {
        const d = parsed.data as { root_cause: string; summary: string; confidence: number; hypothesis_id?: string };
        await db
          .update(schema.incidents)
          .set({ rootCause: d.root_cause, summary: d.summary, confidence: d.confidence, updatedAt: new Date() })
          .where(eq(schema.incidents.id, incidentId));
        await appendEvent({
          incidentId,
          kind: "conclusion",
          actor: "agent",
          title: d.root_cause,
          body: d.summary,
          parentId: d.hypothesis_id && hypotheses.has(d.hypothesis_id) ? d.hypothesis_id : currentHypothesis,
          data: { confidence: d.confidence },
        });
        result.concluded = true;
        return "Conclusion recorded.";
      }
    }
  }

  async function runTool(block: ToolUse): Promise<ToolResult> {
    const started = Date.now();
    const input = (block.input ?? {}) as Record<string, unknown>;
    let output: string;
    let isError = false;
    try {
      if (block.name in LocalInputs) {
        output = await runLocal(block.name as LocalToolName, input);
      } else if (hub.tools.has(block.name) && hub.tools.get(block.name)!.tool.annotations?.readOnlyHint === true) {
        const r = await hub.call(block.name, input);
        output = r.text;
        isError = r.isError;
        await appendEvent({
          incidentId,
          kind: "tool_call",
          actor: "agent",
          title: block.name,
          body: JSON.stringify(input),
          parentId: currentHypothesis,
          data: { server: hub.tools.get(block.name)!.server, ok: !isError, durationMs: Date.now() - started, output: output.slice(0, 4000) },
        });
      } else {
        // Includes write tools: the agent can never call them directly.
        output = `Tool ${block.name} is not available to the investigation agent.`;
        isError = true;
      }
    } catch (err) {
      output = err instanceof InputError ? `INVALID_INPUT: ${err.message}` : `Tool failed: ${err instanceof Error ? err.message : String(err)}`;
      isError = true;
    }
    void recordToolCall({
      incident_id: incidentId,
      tool: block.name,
      ok: isError ? 0 : 1,
      duration_ms: Date.now() - started,
      input_bytes: JSON.stringify(input).length,
      output_bytes: output.length,
    });
    return { type: "tool_result", tool_use_id: block.id, content: output || "(empty)", is_error: isError };
  }

  try {
    for (let turn = 0; turn < env.MAX_AGENT_TURNS; turn++) {
      const stop = await stopReason();
      if (stop) {
        await appendEvent({ incidentId, kind: "note", actor: "system", title: `Investigation stopped: ${stop}` });
        break;
      }
      hooks.heartbeat({ turn });

      const stream = anthropic.beta.messages.stream({
        model: env.AGENT_MODEL,
        max_tokens: 32000,
        system: SYSTEM_PROMPT,
        tools,
        messages,
        thinking: { type: "adaptive" },
        output_config: { effort: env.AGENT_EFFORT },
        // Cache the growing prefix: tools + system + the conversation so far.
        cache_control: { type: "ephemeral" },
        // If a safety classifier declines, the API retries the turn on a fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });

      let message: Anthropic.Beta.Messages.BetaMessage;
      try {
        message = await stream.finalMessage();
        jsonRetries = 0;
      } catch (err) {
        // Unparseable streamed tool input or a dropped stream: re-issue the turn. API errors propagate.
        if (err instanceof Anthropic.APIError || jsonRetries++ >= 2) throw err;
        continue;
      }
      await usage(message.usage);

      if (message.stop_reason === "refusal") {
        await appendEvent({ incidentId, kind: "note", actor: "system", title: "The model declined to continue this investigation." });
        break;
      }
      if (message.stop_reason === "pause_turn") {
        messages.push({ role: "assistant", content: message.content });
        continue;
      }

      const narration = message.content
        .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
        .map((b) => b.text.trim())
        .filter(Boolean)
        .join("\n");
      if (narration) await appendEvent({ incidentId, kind: "note", actor: "agent", title: narration.slice(0, 200), body: narration.length > 200 ? narration : null, parentId: currentHypothesis });

      const toolUses = message.content.filter((b): b is ToolUse => b.type === "tool_use");
      if (!toolUses.length) break;
      messages.push({ role: "assistant", content: message.content });

      // A tool input cut off at max_tokens may parse as a valid partial object: never run it.
      if (message.stop_reason === "max_tokens") {
        messages.push({
          role: "user",
          content: toolUses.map((t) => ({ type: "tool_result" as const, tool_use_id: t.id, is_error: true, content: "Output was truncated (max_tokens). Retry with a shorter call." })),
        });
        continue;
      }

      const results: (ToolResult | Anthropic.Beta.Messages.BetaTextBlockParam)[] = [];
      for (const block of toolUses) results.push(await runTool(block));
      if (result.concluded) break;
      if (turn === env.MAX_AGENT_TURNS - 3) {
        results.push({ type: "text", text: "You have 2 steps left. Propose a fix if the evidence supports one, then call submit_conclusion." });
      }
      messages.push({ role: "user", content: results });
    }

    if (!result.concluded) {
      await appendEvent({ incidentId, kind: "note", actor: "agent", title: "Investigation ended without a conclusion. A human needs to take over." });
    }
  } finally {
    await hub.close();
  }

  // Proposals that are still open (in case this activity was retried after recording some).
  const open = await db
    .select({ id: schema.actions.id, risk: schema.actions.risk })
    .from(schema.actions)
    .where(and(eq(schema.actions.incidentId, incidentId), eq(schema.actions.status, "proposed")))
    .orderBy(asc(schema.actions.createdAt));
  return { concluded: result.concluded, proposals: open };
}

class InputError extends Error {}
