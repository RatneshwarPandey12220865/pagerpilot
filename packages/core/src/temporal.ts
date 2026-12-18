import { Client, Connection } from "@temporalio/client";
import { env } from "./config";

/** Names shared by the API (client side) and the worker (workflow side). */
export const WORKFLOW = {
  incident: "incidentWorkflow",
  signals: { decision: "decision", resolved: "resolved", halt: "halt" },
  queries: { state: "state" },
} as const;

export interface IncidentWorkflowInput {
  incidentId: string;
  approvalTimeoutMs: number;
  resolutionTimeoutMs: number;
}

export interface DecisionSignal {
  actionId: string;
  approved: boolean;
  by: string;
}

export const incidentWorkflowId = (incidentId: string) => `incident-${incidentId}`;

let client: Promise<Client> | null = null;

export function temporal(): Promise<Client> {
  client ??= Connection.connect({ address: env.TEMPORAL_ADDRESS }).then((connection) => new Client({ connection, namespace: env.TEMPORAL_NAMESPACE }));
  return client;
}

export async function startIncidentWorkflow(incidentId: string) {
  const c = await temporal();
  const input: IncidentWorkflowInput = {
    incidentId,
    approvalTimeoutMs: env.APPROVAL_TIMEOUT_MINUTES * 60_000,
    resolutionTimeoutMs: env.RESOLUTION_TIMEOUT_MINUTES * 60_000,
  };
  await c.workflow.start(WORKFLOW.incident, {
    taskQueue: env.TEMPORAL_TASK_QUEUE,
    workflowId: incidentWorkflowId(incidentId),
    args: [input],
    workflowIdReusePolicy: "REJECT_DUPLICATE",
  });
  return incidentWorkflowId(incidentId);
}

export async function signalIncident(incidentId: string, signal: (typeof WORKFLOW.signals)[keyof typeof WORKFLOW.signals], ...args: unknown[]) {
  const c = await temporal();
  await c.workflow.getHandle(incidentWorkflowId(incidentId)).signal(signal, ...args);
}
