import type Anthropic from "@anthropic-ai/sdk";
import type { ActionKind, Risk } from "@pagerpilot/core";
import { z } from "zod";

type Tool = Anthropic.Beta.Messages.BetaTool;

/** Tools the agent uses to think out loud in a structured way, recall the past and propose fixes. */
export const LocalInputs = {
  search_past_incidents: z.object({ query: z.string().min(3) }),
  search_runbooks: z.object({ query: z.string().min(3) }),
  record_hypothesis: z.object({
    statement: z.string().min(5).max(400),
    likelihood: z.enum(["low", "medium", "high"]),
  }),
  record_finding: z.object({
    hypothesis_id: z.string().uuid(),
    verdict: z.enum(["supports", "refutes", "neutral"]),
    summary: z.string().min(5).max(600),
    evidence: z.string().max(2000).default(""),
  }),
  propose_remediation: z
    .object({
      kind: z.enum(["restart_service", "rollback_deploy", "scale_service", "toggle_feature_flag"]),
      service: z.string().min(1),
      replicas: z.number().int().min(1).max(50).optional(),
      flag: z.string().min(1).optional(),
      enabled: z.boolean().optional(),
      rationale: z.string().min(10).max(1500),
      risk: z.enum(["low", "medium", "high"]),
      hypothesis_id: z.string().uuid().optional(),
    })
    .superRefine((v, ctx) => {
      if (v.kind === "scale_service" && v.replicas === undefined) ctx.addIssue({ code: "custom", message: "scale_service needs replicas" });
      if (v.kind === "toggle_feature_flag" && (v.flag === undefined || v.enabled === undefined))
        ctx.addIssue({ code: "custom", message: "toggle_feature_flag needs flag and enabled" });
    }),
  submit_conclusion: z.object({
    root_cause: z.string().min(5).max(1000),
    summary: z.string().min(10).max(2000),
    confidence: z.number().min(0).max(1),
    hypothesis_id: z.string().uuid().optional(),
  }),
} as const;

export type LocalToolName = keyof typeof LocalInputs;

/**
 * Policy floor on risk, whatever the model says. Auto-approval only ever applies to
 * "low", so a rollback (which ships different code) always needs a human.
 */
const RISK_FLOOR: Record<ActionKind, Risk> = {
  restart_service: "low",
  scale_service: "low",
  toggle_feature_flag: "medium",
  rollback_deploy: "medium",
};
const RISK_ORDER: Risk[] = ["low", "medium", "high"];
export function effectiveRisk(kind: ActionKind, proposed: Risk): Risk {
  return RISK_ORDER[Math.max(RISK_ORDER.indexOf(proposed), RISK_ORDER.indexOf(RISK_FLOOR[kind]))]!;
}

export function actionParams(input: z.infer<(typeof LocalInputs)["propose_remediation"]>): Record<string, unknown> {
  const params: Record<string, unknown> = { service: input.service };
  if (input.kind === "scale_service") params.replicas = input.replicas;
  if (input.kind === "toggle_feature_flag") Object.assign(params, { flag: input.flag, enabled: input.enabled });
  return params;
}

export function describeAction(kind: ActionKind, params: Record<string, unknown>): string {
  const s = String(params.service ?? "");
  switch (kind) {
    case "restart_service":
      return `Restart ${s}`;
    case "rollback_deploy":
      return `Roll back ${s} to the previous version`;
    case "scale_service":
      return `Scale ${s} to ${String(params.replicas)} replicas`;
    case "toggle_feature_flag":
      return `Turn ${params.enabled ? "on" : "off"} flag "${String(params.flag)}" on ${s}`;
  }
}

export const LOCAL_TOOLS: Tool[] = [
  {
    name: "search_past_incidents",
    description: "Find resolved incidents similar to a description, with their root cause. Check this early: repeats are common.",
    eager_input_streaming: true,
    input_schema: { type: "object", properties: { query: { type: "string", description: "Symptoms, service and error text" } }, required: ["query"] },
  },
  {
    name: "search_runbooks",
    description: "Search the team's runbooks for procedures that match the symptoms.",
    eager_input_streaming: true,
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "record_hypothesis",
    description: "Record a candidate root cause before testing it. Returns a hypothesis_id to cite in findings and proposals.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        statement: { type: "string", description: "One falsifiable sentence, e.g. 'The 14:02 payments deploy introduced a null-pointer bug in charge()'" },
        likelihood: { type: "string", enum: ["low", "medium", "high"] },
      },
      required: ["statement", "likelihood"],
    },
  },
  {
    name: "record_finding",
    description: "Record evidence for or against a hypothesis. Quote the decisive numbers or log lines in `evidence`.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        hypothesis_id: { type: "string" },
        verdict: { type: "string", enum: ["supports", "refutes", "neutral"] },
        summary: { type: "string" },
        evidence: { type: "string" },
      },
      required: ["hypothesis_id", "verdict", "summary"],
    },
  },
  {
    name: "propose_remediation",
    description:
      "Propose ONE remediation for human approval (max 3 per incident). Nothing runs until approved. Prefer the smallest reversible fix that addresses the root cause. scale_service needs replicas; toggle_feature_flag needs flag and enabled.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["restart_service", "rollback_deploy", "scale_service", "toggle_feature_flag"] },
        service: { type: "string" },
        replicas: { type: "integer" },
        flag: { type: "string" },
        enabled: { type: "boolean" },
        rationale: { type: "string", description: "Why this fixes the root cause, and what you expect to see after" },
        risk: { type: "string", enum: ["low", "medium", "high"] },
        hypothesis_id: { type: "string" },
      },
      required: ["kind", "service", "rationale", "risk"],
    },
  },
  {
    name: "submit_conclusion",
    description: "Finish the investigation. Call exactly once, after any proposals. Use low confidence and no proposal when evidence is inconclusive.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        root_cause: { type: "string" },
        summary: { type: "string", description: "What happened, the evidence, and what you recommend, for the on-call human" },
        confidence: { type: "number", description: "0 to 1" },
        hypothesis_id: { type: "string" },
      },
      required: ["root_cause", "summary", "confidence"],
    },
  },
];
