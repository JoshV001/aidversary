import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEVERITY_POLICY,
  loadDetectionRules,
  loadSeverityConfig,
  loadSeverityOverrides,
  loadSeverityPolicy,
  resolveSeverity,
  toOcsf,
  toSarif,
  replayDetection,
} from "../src/index";

const defaults = () => loadSeverityConfig({ env: {} });

describe("data-driven severity", () => {
  it("rates packaged lab rules from data, with a spread of severities", () => {
    const config = defaults();
    const sev = (fixtureId: string) => resolveSeverity({ status: "validated", fixtureId }, config);
    expect(sev("dvwa-http")).toMatchObject({ severity: "critical", source: "rule", ruleId: "rule-dvwa-http" });
    expect(sev("juice-shop-root")).toMatchObject({ severity: "high", source: "rule" });
    expect(sev("directory-bind")).toMatchObject({ severity: "medium", source: "rule" });
    expect(sev("juice-shop-score-board").severity).toBe("low");
  });

  it("falls back to the policy fallback for unknown fixtures", () => {
    const config = defaults();
    expect(resolveSeverity({ status: "validated", fixtureId: "byo-host" }, config)).toMatchObject({
      severity: DEFAULT_SEVERITY_POLICY.fallback,
      source: "fallback",
    });
    const custom = loadSeverityConfig({ env: { AIDVERSARY_DEFAULT_SEVERITY: "medium" } });
    expect(resolveSeverity({ status: "validated", fixtureId: "byo-host" }, custom).severity).toBe("medium");
  });

  it("caps candidates, marks rejected findings, and keeps validated at rule severity", () => {
    const config = defaults();
    const at = (status: "candidate" | "rejected" | "validated") =>
      resolveSeverity({ status, fixtureId: "dvwa-http" }, config).severity;
    expect(at("validated")).toBe("critical");
    expect(at("candidate")).toBe("medium");
    expect(at("rejected")).toBe("info");
    const low = resolveSeverity({ status: "candidate", fixtureId: "juice-shop-score-board" }, config);
    expect(low.severity).toBe("low");
    const policy = loadSeverityConfig({ env: { AIDVERSARY_SEVERITY_POLICY_JSON: '{"candidateCap":"high","rejected":"low"}' } });
    expect(resolveSeverity({ status: "candidate", fixtureId: "dvwa-http" }, policy).severity).toBe("high");
    expect(resolveSeverity({ status: "rejected", fixtureId: "dvwa-http" }, policy).severity).toBe("low");
  });

  it("uses pack severity when no rule matches and prefers rule over pack", () => {
    const config = {
      ...defaults(),
      packs: [
        { id: "pack-only", detectionMarker: null, severity: "high" as const },
        { id: "juice-shop-root", detectionMarker: "juice-shop-root", severity: "info" as const },
      ],
    };
    expect(resolveSeverity({ status: "validated", packId: "pack-only" }, config)).toMatchObject({ severity: "high", source: "pack", packId: "pack-only" });
    expect(resolveSeverity({ status: "validated", packId: "juice-shop-root" }, config)).toMatchObject({ severity: "high", source: "rule" });
  });

  it("matches by explicit rule id before fixture id", () => {
    const config = defaults();
    const res = resolveSeverity({ status: "validated", ruleId: "rule-directory-bind", fixtureId: "juice-shop-root" }, config);
    expect(res).toMatchObject({ severity: "medium", ruleId: "rule-directory-bind" });
  });

  it("applies env and org overrides and BYO org rules", () => {
    const env = { AIDVERSARY_SEVERITY_OVERRIDES_JSON: '{"juice-shop-root":"low"}' };
    const envConfig = loadSeverityConfig({ env });
    expect(resolveSeverity({ status: "validated", fixtureId: "juice-shop-root" }, envConfig)).toMatchObject({ severity: "low", source: "override" });

    const orgSettings = {
      severityOverrides: { "juice-shop-root": "critical" },
      severityPolicy: { fallback: "info" },
      detectionRules: [{ id: "rule-byo", marker: "byo-app", findingId: "byo-app", severity: "high" }],
    };
    const orgConfig = loadSeverityConfig({ env, orgSettings });
    expect(resolveSeverity({ status: "validated", fixtureId: "juice-shop-root" }, orgConfig).severity).toBe("critical");
    expect(resolveSeverity({ status: "validated", fixtureId: "byo-app" }, orgConfig)).toMatchObject({ severity: "high", source: "rule", ruleId: "rule-byo" });
    expect(resolveSeverity({ status: "validated", fixtureId: "elsewhere" }, orgConfig).severity).toBe("info");
  });

  it("rejects invalid severity data", () => {
    expect(() => loadSeverityOverrides({ env: { AIDVERSARY_SEVERITY_OVERRIDES_JSON: '{"x":"urgent"}' } })).toThrow(/invalid severity/);
    expect(() => loadSeverityPolicy({ env: { AIDVERSARY_SEVERITY_POLICY_JSON: '{"fallback":"nope"}' } })).toThrow(/invalid fallback/);
    expect(() => loadDetectionRules({ env: {}, orgRules: [{ id: "a", marker: "a", findingId: "a", severity: "severe" }] })).toThrow(/invalid severity/);
  });

  it("exports critical to OCSF and SARIF", () => {
    const replay = replayDetection("dvwa-http observed");
    expect(replay.severity).toBe("critical");
    expect(toOcsf(replay)).toMatchObject({ severity: "critical", severity_id: 5 });
    expect(toSarif([replay]).runs[0]?.results[0]?.level).toBe("error");
  });
});
