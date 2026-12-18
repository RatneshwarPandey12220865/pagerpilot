import { describe, expect, it } from "vitest";
import { decideGrouping, maxSeverity, normalizeAlertmanager, normalizeGeneric, normalizeSentry, toSeverity, type NormalizedAlert } from "./alerts";
import { hmacSha256Hex, safeEqual } from "./crypto";

const amPayload = {
  version: "4",
  status: "firing",
  commonLabels: { env: "prod" },
  alerts: [
    {
      status: "firing",
      labels: { alertname: "HighErrorRate", service: "payments", severity: "critical" },
      annotations: { summary: "5xx ratio above 5%" },
      startsAt: "2026-12-01T10:00:00Z",
      endsAt: "0001-01-01T00:00:00Z",
      fingerprint: "abc123",
    },
    {
      status: "resolved",
      labels: { alertname: "HighLatency", job: "checkout", severity: "warning" },
      annotations: {},
      startsAt: "2026-12-01T09:00:00Z",
      endsAt: "2026-12-01T09:30:00Z",
    },
  ],
};

describe("alert normalization", () => {
  it("maps Alertmanager alerts, merging common labels and falling back to job for the service", () => {
    const [a, b] = normalizeAlertmanager(amPayload);
    expect(a).toMatchObject({ source: "alertmanager", fingerprint: "abc123", status: "firing", severity: "critical", service: "payments" });
    expect(a!.title).toBe("HighErrorRate: 5xx ratio above 5%");
    expect(a!.labels.env).toBe("prod");
    expect(a!.endsAt).toBeNull();
    expect(b).toMatchObject({ status: "resolved", service: "checkout", severity: "warning" });
    expect(b!.fingerprint).toHaveLength(32); // derived when Alertmanager omits it
    expect(b!.endsAt?.toISOString()).toBe("2026-12-01T09:30:00.000Z");
  });

  it("rejects payloads that are not Alertmanager webhooks", () => {
    expect(() => normalizeAlertmanager({ hello: "world" })).toThrow(/alerts/);
  });

  it("maps Sentry issue webhooks", () => {
    const a = normalizeSentry({ action: "created", data: { issue: { id: "42", title: "TypeError: x is undefined", level: "error", project: { slug: "checkout" }, culprit: "cart.ts" } } });
    expect(a).toMatchObject({ fingerprint: "sentry:42", severity: "high", service: "checkout", status: "firing" });
    expect(normalizeSentry({ action: "resolved", data: { issue: { id: "42", project: { slug: "checkout" } } } }).status).toBe("resolved");
  });

  it("gives generic alerts a stable fingerprint", () => {
    const a = normalizeGeneric({ title: "Queue backlog", service: "worker" });
    const b = normalizeGeneric({ title: "Queue backlog", service: "worker", severity: "p1" });
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(b.severity).toBe("critical");
    expect(() => normalizeGeneric({ title: "no service" })).toThrow();
  });

  it("orders severities", () => {
    expect(toSeverity("PAGE")).toBe("critical");
    expect(toSeverity("nonsense")).toBe("info");
    expect(maxSeverity("warning", "critical")).toBe("critical");
    expect(maxSeverity("high", "info")).toBe("high");
  });
});

describe("grouping", () => {
  const now = new Date("2026-12-01T10:10:00Z");
  const alert = (over: Partial<NormalizedAlert> = {}): NormalizedAlert => ({
    source: "alertmanager",
    fingerprint: "f1",
    status: "firing",
    severity: "high",
    title: "t",
    service: "payments",
    labels: {},
    annotations: {},
    startsAt: now,
    endsAt: null,
    ...over,
  });
  const open = [
    { id: "old", service: "payments", createdAt: new Date("2026-12-01T08:00:00Z"), fingerprints: ["zzz"] },
    { id: "recent", service: "payments", createdAt: new Date("2026-12-01T10:00:00Z"), fingerprints: ["f9"] },
    { id: "other", service: "inventory", createdAt: new Date("2026-12-01T10:05:00Z"), fingerprints: ["f1"] },
  ];

  it("treats a repeat fingerprint as a duplicate, whatever the service", () => {
    expect(decideGrouping(alert(), open, now, 30)).toEqual({ type: "duplicate", incidentId: "other" });
  });

  it("attaches to the newest incident on the same service inside the window", () => {
    expect(decideGrouping(alert({ fingerprint: "new" }), open, now, 30)).toEqual({ type: "attach", incidentId: "recent" });
  });

  it("opens a new incident outside the window or on a quiet service", () => {
    expect(decideGrouping(alert({ fingerprint: "new" }), open, now, 5)).toEqual({ type: "create" });
    expect(decideGrouping(alert({ fingerprint: "new", service: "search" }), open, now, 30)).toEqual({ type: "create" });
  });
});

describe("crypto", () => {
  it("computes HMACs and compares in constant time", () => {
    const sig = hmacSha256Hex("secret", "v0:1:body");
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(safeEqual(sig, hmacSha256Hex("secret", "v0:1:body"))).toBe(true);
    expect(safeEqual(sig, hmacSha256Hex("other", "v0:1:body"))).toBe(false);
    expect(safeEqual("a", "ab")).toBe(false);
  });
});
