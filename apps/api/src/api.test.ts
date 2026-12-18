import { describe as suite, expect, it } from "vitest";
import { describe } from "./decisions";
import { HttpError, requireRole } from "./lib";

const req = (role: "admin" | "responder" | "viewer") => ({ user: { role } }) as never;

suite("roles", () => {
  it("allows equal or higher roles", async () => {
    await expect(requireRole("responder")(req("admin"), {} as never)).resolves.toBeUndefined();
    await expect(requireRole("responder")(req("responder"), {} as never)).resolves.toBeUndefined();
  });

  it("rejects lower roles with 403", async () => {
    await expect(requireRole("responder")(req("viewer"), {} as never)).rejects.toMatchObject({ statusCode: 403 });
    await expect(requireRole("admin")(req("responder"), {} as never)).rejects.toBeInstanceOf(HttpError);
  });
});

suite("action descriptions", () => {
  it("reads like an instruction a human can approve", () => {
    expect(describe("scale_service", { service: "inventory", replicas: 6 })).toBe("Scale inventory to 6 replicas");
    expect(describe("toggle_feature_flag", { service: "checkout", flag: "new-pricing", enabled: false })).toBe('Turn off flag "new-pricing" on checkout');
  });
});
