import { describe, expect, it } from "vitest";
import { loadSeverityConfig } from "@aidversary/detection";
import { assessClaim, type ClaimInput } from "../src/index";

const profile = { providerId: "ollama", model: "stub" } as never;

function harness(replayStatus: number, config = loadSeverityConfig({ env: {} })) {
  const saved: Array<Record<string, unknown>> = [];
  const deps = {
    gateway: async () => ({ meter: { profile: "red", providerId: "ollama", model: "stub", promptHash: "h" }, mode: "stub", text: "ok" }) as never,
    replay: async () => ({ status: replayStatus }),
    saveFinding: async (row: Record<string, unknown>) => void saved.push(row),
    saveChain: async () => undefined,
    saveProof: async () => undefined,
    redProfile: profile,
    validatorProfile: profile,
    severityConfig: config,
  };
  return { saved, deps };
}

const claim = (extra: Partial<ClaimInput> = {}): ClaimInput => ({
  missionId: "m1",
  orgId: "o1",
  redWorkerId: "red",
  validatorWorkerId: "validator",
  url: "http://example.invalid/",
  groundTruth: true,
  airGap: true,
  maxModelUsd: 1,
  spentUsd: 0,
  ...extra,
});

describe("assessClaim severity", () => {
  it("writes rule severity on validated findings and caps the candidate", async () => {
    const { saved, deps } = harness(200);
    const result = await assessClaim(claim({ fixtureId: "dvwa-http", ruleId: "rule-dvwa-http" }), deps);
    expect(result.status).toBe("validated");
    expect(saved.map((row) => [row.status, row.severity])).toEqual([
      ["candidate", "medium"],
      ["validated", "critical"],
    ]);
  });

  it("resolves from fixtureId when no rule id is passed", async () => {
    const { saved, deps } = harness(200);
    await assessClaim(claim({ fixtureId: "juice-shop-root" }), deps);
    expect(saved.at(-1)).toMatchObject({ status: "validated", severity: "high" });
  });

  it("marks rejected findings with the policy severity, not blanket low", async () => {
    const { saved, deps } = harness(0);
    const result = await assessClaim(claim({ fixtureId: "dvwa-http" }), deps);
    expect(result.status).toBe("rejected");
    expect(saved.at(-1)).toMatchObject({ status: "rejected", severity: "info" });
  });

  it("uses the generic fallback for unknown targets and honors org overrides", async () => {
    const unknown = harness(200);
    await assessClaim(claim({ fixtureId: "byo-host" }), unknown.deps);
    expect(unknown.saved.at(-1)).toMatchObject({ status: "validated", severity: "low" });

    const config = loadSeverityConfig({ env: {}, orgSettings: { severityOverrides: { "byo-host": "critical" } } });
    const overridden = harness(200, config);
    await assessClaim(claim({ fixtureId: "byo-host" }), overridden.deps);
    expect(overridden.saved.at(-1)).toMatchObject({ status: "validated", severity: "critical" });
  });
});
