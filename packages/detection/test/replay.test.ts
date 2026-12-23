import { describe, expect, it } from "vitest";
import { detectRate, fromSarif, replayDetection, replayDetections, toOcsf, toSarif } from "../src/index";

describe("phase 6 artifacts", () => {
  it("replays a lab marker and ignores an unknown line", () => {
    expect(replayDetection("lab marker juice-shop-root observed")).toEqual({
      findingId: "juice-shop-root",
      matched: true,
      ruleId: "rule-juice-shop-root",
      technique: "T1190",
      severity: "high",
      title: "Lab Juice Shop root observation",
    });
    expect(replayDetection("lab marker directory-bind observed").findingId).toBe("directory-bind");
    expect(replayDetection("juice-shop-score-board hit").ruleId).toBe("rule-juice-shop-score-board");
    expect(replayDetection("directory-group-search observed").findingId).toBe("directory-group-search");
    expect(replayDetection("identity-root-dse probe").technique).toBe("T1087");
    expect(replayDetection("nothing here").matched).toBe(false);
  });

  it("scores detectRate and exports OCSF plus SARIF without exploit steps", () => {
    const results = replayDetections(["juice-shop-root", "noise", "directory-bind"]);
    expect(detectRate(results)).toBeCloseTo(2 / 3);
    expect(detectRate([])).toBeNull();
    const ocsf = toOcsf(results[0]!);
    expect(ocsf?.class_name).toBe("Detection Finding");
    expect(ocsf?.finding_info.uid).toBe("juice-shop-root");
    expect(JSON.stringify(ocsf)).not.toMatch(/curl |exploit step|payload=/i);
    const sarif = toSarif(results);
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0]?.results).toHaveLength(2);
    expect(JSON.stringify(sarif)).not.toMatch(/playbook|step-by-step/i);
    expect(toOcsf({ findingId: "", matched: false })).toBeNull();
  });

  it("ingests SARIF produced by toSarif and rejects bad versions", () => {
    const exported = toSarif(replayDetections(["juice-shop-root", "directory-bind"]));
    const ingested = fromSarif(exported);
    expect(ingested.version).toBe("2.1.0");
    expect(ingested.toolName).toBe("aidversary-detection");
    expect(ingested.resultCount).toBe(2);
    expect(ingested.labMatched).toBe(2);
    expect(ingested.items[0]?.matchedLabRule).toBe(true);
    expect(JSON.stringify(ingested)).not.toMatch(/playbook|step-by-step/i);
    expect(() => fromSarif({ version: "2.0.0", runs: [] })).toThrow(/2\.1\.0/);
    expect(() => fromSarif(null)).toThrow(/object/);
  });
});

describe("framework annotations", () => {
  const controlsFor = (ruleId: string) => (ruleId === "rule-dvwa-http" ? [{ framework: "cwe", controlId: "CWE-1188" }] : []);

  it("adds framework controls to SARIF rule properties and OCSF compliance", () => {
    const results = replayDetections(["GET dvwa-http /"]);
    const sarif = toSarif(results, undefined, controlsFor);
    const rule = sarif.runs[0]!.tool.driver.rules[0]!;
    expect(rule.properties?.grc).toEqual([{ framework: "cwe", controlId: "CWE-1188" }]);
    expect(rule.properties?.tags).toContain("cwe:CWE-1188");
    const ocsf = toOcsf(results[0]!, controlsFor);
    expect(ocsf?.compliance?.requirements).toEqual(["cwe:CWE-1188"]);
    expect(toOcsf(results[0]!)?.compliance).toBeUndefined();
  });

  it("reads CWE ids from SARIF result tags on ingest", () => {
    const ingested = fromSarif({
      version: "2.1.0",
      runs: [{ tool: { driver: { name: "scanner" } }, results: [{ ruleId: "js/sql-injection", properties: { tags: ["security", "external/cwe/cwe-089", "CWE-564"] } }] }],
    });
    expect(ingested.items[0]?.cweIds).toEqual(["CWE-89", "CWE-564"]);
  });
});
