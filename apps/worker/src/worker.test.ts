import { WORKFLOW } from "@pagerpilot/core";
import { describe, expect, it } from "vitest";
import { actionParams, describeAction, effectiveRisk, LocalInputs } from "./agent/tools";
import { NAMES } from "./workflows";

describe("workflow contract", () => {
  it("uses the same names as the API client", () => {
    expect(NAMES.workflow).toBe(WORKFLOW.incident);
    expect(NAMES.decision).toBe(WORKFLOW.signals.decision);
    expect(NAMES.resolved).toBe(WORKFLOW.signals.resolved);
    expect(NAMES.halt).toBe(WORKFLOW.signals.halt);
    expect(NAMES.state).toBe(WORKFLOW.queries.state);
  });
});

describe("remediation policy", () => {
  it("never lets a rollback or flag change be low risk", () => {
    expect(effectiveRisk("rollback_deploy", "low")).toBe("medium");
    expect(effectiveRisk("toggle_feature_flag", "low")).toBe("medium");
    expect(effectiveRisk("restart_service", "low")).toBe("low");
    expect(effectiveRisk("scale_service", "high")).toBe("high");
  });

  it("validates kind-specific parameters", () => {
    const base = { service: "payments", rationale: "errors began with the 14:02 deploy", risk: "low" as const };
    expect(LocalInputs.propose_remediation.safeParse({ ...base, kind: "scale_service" }).success).toBe(false);
    expect(LocalInputs.propose_remediation.safeParse({ ...base, kind: "scale_service", replicas: 4 }).success).toBe(true);
    expect(LocalInputs.propose_remediation.safeParse({ ...base, kind: "toggle_feature_flag", flag: "new-pricing" }).success).toBe(false);
  });

  it("keeps only the parameters an action needs and describes it", () => {
    const input = LocalInputs.propose_remediation.parse({ kind: "toggle_feature_flag", service: "checkout", flag: "new-pricing", enabled: false, replicas: 9, rationale: "flag rollout matches error start", risk: "low" });
    const params = actionParams(input);
    expect(params).toEqual({ service: "checkout", flag: "new-pricing", enabled: false });
    expect(describeAction("toggle_feature_flag", params)).toBe('Turn off flag "new-pricing" on checkout');
    expect(describeAction("rollback_deploy", { service: "payments" })).toBe("Roll back payments to the previous version");
  });

  it("rejects malformed findings", () => {
    expect(LocalInputs.record_finding.safeParse({ hypothesis_id: "nope", verdict: "supports", summary: "x" }).success).toBe(false);
    expect(LocalInputs.submit_conclusion.safeParse({ root_cause: "bad deploy", summary: "the deploy broke charge()", confidence: 1.4 }).success).toBe(false);
  });
});
