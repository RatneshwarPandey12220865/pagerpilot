import { describe, expect, it } from "vitest";
import { maskVariables, renderLogSummary, summarizeLogs, summarizeSeries, templateOf } from "./summarize";

describe("log summarization", () => {
  it("masks ids, numbers, ips and timestamps", () => {
    expect(maskVariables("order 8f14e45f-ceea-467a-9b2d-111111111111 took 532ms from 10.0.0.12:443 at 2026-12-01T10:00:00.123Z")).toBe(
      "order <uuid> took <n> from <ip> at <ts>",
    );
  });

  it("templates JSON logs from level, message and error only", () => {
    const a = templateOf(JSON.stringify({ level: 50, msg: "charge failed", err: { type: "TimeoutError", message: "upstream timed out after 3000ms" }, reqId: "r1", durationMs: 3001 }));
    const b = templateOf(JSON.stringify({ level: 50, msg: "charge failed", err: { type: "TimeoutError", message: "upstream timed out after 3000ms" }, reqId: "r2", durationMs: 2999 }));
    expect(a).toEqual(b);
    expect(a.level).toBe("error");
  });

  it("groups and ranks errors first", () => {
    const entries = [
      ...Array.from({ length: 50 }, (_, i) => ({ ts: 1_000 + i, line: `INFO served request ${i} in ${i}ms` })),
      ...Array.from({ length: 3 }, (_, i) => ({ ts: 2_000 + i, line: `ERROR db pool exhausted after ${i} retries` })),
    ];
    const s = summarizeLogs(entries);
    expect(s.total).toBe(53);
    expect(s.distinctTemplates).toBe(2);
    expect(s.templates[0]).toMatchObject({ level: "error", count: 3, firstSeen: 2000, lastSeen: 2002 });
    expect(renderLogSummary(s)).toContain("[error] x3");
  });
});

describe("series summarization", () => {
  it("reports trend and when the biggest change happened", () => {
    const values: [number, string][] = Array.from({ length: 60 }, (_, i) => [1_700_000_000 + i * 15, i < 40 ? "0.01" : "0.4"]);
    const s = summarizeSeries(values)!;
    expect(s.trend).toBe("rising");
    expect(s.max).toBeCloseTo(0.4);
    expect(s.biggestChangeAt).toBe(1_700_000_000 + 40 * 15);
    expect(s.spark.length).toBeLessThanOrEqual(12);
  });

  it("ignores NaN samples and returns null for empty series", () => {
    expect(summarizeSeries([[1, "NaN"]])).toBeNull();
  });
});
