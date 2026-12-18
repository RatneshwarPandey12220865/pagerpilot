import { condition, defineQuery, defineSignal, proxyActivities, setHandler } from "@temporalio/workflow";
// Type-only import: workflow code runs in Temporal's deterministic sandbox and must not load activity code.
import type * as activities from "./activities";

/** Signal and query names. Must match WORKFLOW in @pagerpilot/core (checked by a unit test). */
export const NAMES = { workflow: "incidentWorkflow", decision: "decision", resolved: "resolved", halt: "halt", state: "state" } as const;

export interface IncidentWorkflowInput {
  incidentId: string;
  approvalTimeoutMs: number;
  resolutionTimeoutMs: number;
}

export interface IncidentWorkflowState {
  phase: "investigating" | "awaiting_approval" | "mitigating" | "verifying" | "monitoring" | "resolved" | "escalated" | "halted";
  proposals: string[];
  decisions: Record<string, "approved" | "rejected">;
  resolved: boolean;
  halted: boolean;
}

export const decisionSignal = defineSignal<[{ actionId: string; approved: boolean; by: string }]>(NAMES.decision);
export const resolvedSignal = defineSignal<[{ by: string }]>(NAMES.resolved);
export const haltSignal = defineSignal<[{ by: string }]>(NAMES.halt);
export const stateQuery = defineQuery<IncidentWorkflowState>(NAMES.state);

const quick = proxyActivities<typeof activities>({ startToCloseTimeout: "2 minutes", retry: { maximumAttempts: 5, initialInterval: "2 seconds" } });
const agent = proxyActivities<typeof activities>({ startToCloseTimeout: "30 minutes", heartbeatTimeout: "2 minutes", retry: { maximumAttempts: 2 } });
// A production change must never run twice by accident: no retries.
const remediation = proxyActivities<typeof activities>({ startToCloseTimeout: "10 minutes", retry: { maximumAttempts: 1 } });
const verify = proxyActivities<typeof activities>({ startToCloseTimeout: "12 minutes", heartbeatTimeout: "1 minute", retry: { maximumAttempts: 2 } });
const writer = proxyActivities<typeof activities>({ startToCloseTimeout: "10 minutes", retry: { maximumAttempts: 3 } });

/**
 * One durable workflow per incident:
 *   investigate -> for each proposal: policy check -> (wait for approval) -> execute -> verify
 *   -> wait for resolution -> postmortem -> remember.
 * Approvals can arrive minutes or hours later; Temporal keeps the state through restarts and deploys.
 */
export async function incidentWorkflow(input: IncidentWorkflowInput): Promise<IncidentWorkflowState> {
  const { incidentId } = input;
  const state: IncidentWorkflowState = { phase: "investigating", proposals: [], decisions: {}, resolved: false, halted: false };

  setHandler(decisionSignal, ({ actionId, approved }) => {
    state.decisions[actionId] = approved ? "approved" : "rejected";
  });
  setHandler(resolvedSignal, () => {
    state.resolved = true;
  });
  setHandler(haltSignal, () => {
    state.halted = true;
  });
  setHandler(stateQuery, () => state);

  await quick.setStatus(incidentId, "investigating", "agent");
  let proposals: { id: string; risk: "low" | "medium" | "high" }[] = [];
  try {
    proposals = (await agent.investigate(incidentId)).proposals;
  } catch (err) {
    await quick.note(incidentId, "The investigation failed. A human needs to take over.", err instanceof Error ? err.message : String(err));
  }
  state.proposals = proposals.map((p) => p.id);

  let executed = false;
  for (const p of proposals) {
    if (state.resolved || state.halted) break;
    const policy = await quick.getPolicy();
    if (policy.killSwitch) {
      await quick.markActionBlocked(p.id, "Kill switch is on");
      continue;
    }
    if (policy.autonomy === "observe") continue; // proposals stay on the timeline as suggestions

    let approved: boolean;
    if (policy.autonomy === "auto_low_risk" && p.risk === "low") {
      await quick.autoApprove(p.id);
      approved = true;
    } else {
      state.phase = "awaiting_approval";
      await quick.setStatus(incidentId, "awaiting_approval", "agent");
      await quick.requestApproval(incidentId, p.id);
      const decided = await condition(() => p.id in state.decisions || state.resolved || state.halted, input.approvalTimeoutMs);
      if (!decided) {
        await quick.expireAction(p.id);
        continue;
      }
      if (!(p.id in state.decisions)) break; // resolved or halted while waiting
      approved = state.decisions[p.id] === "approved";
    }
    if (!approved) continue;

    state.phase = "mitigating";
    await quick.setStatus(incidentId, "mitigating", "agent");
    const ok = await remediation.executeAction(p.id);
    if (!ok) continue;
    executed = true;
    state.phase = "verifying";
    await quick.setStatus(incidentId, "monitoring", "agent");
    if (await verify.verifyRecovery(incidentId)) {
      state.resolved = true;
      break;
    }
  }

  if (!state.resolved && !state.halted) {
    // Nothing fixed it (or nothing was proposed): hand over to humans and wait for them.
    state.phase = executed ? "monitoring" : "escalated";
    await quick.setStatus(incidentId, executed ? "monitoring" : "escalated", "agent");
    await condition(() => state.resolved || state.halted, input.resolutionTimeoutMs);
  }

  if (state.halted && !state.resolved) {
    state.phase = "halted";
    await quick.note(incidentId, "Agent halted. Engineers own this incident now.");
    await quick.setStatus(incidentId, "escalated", "system");
    return state;
  }
  if (!state.resolved) {
    state.phase = "escalated";
    await quick.note(incidentId, "Still unresolved after the resolution timeout. The agent has stopped following this incident.");
    await quick.setStatus(incidentId, "escalated", "system");
    return state;
  }

  state.phase = "resolved";
  await quick.setStatus(incidentId, "resolved", "system");
  await writer.writePostmortem(incidentId);
  await writer.rememberResolvedIncident(incidentId);
  return state;
}
