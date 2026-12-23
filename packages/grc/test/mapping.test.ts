import { describe, expect, it } from "vitest";
import {
  computeCoverage,
  coverageCsv,
  findingsToOcsf,
  findingsToSarif,
  loadFrameworkRegistry,
  loadMappingTable,
  mappingsCsv,
  maxDepthFromEnv,
  resolveMappings,
  seedKeys,
  toCsv,
  validateMappingTable,
  type ExportFinding,
  type MappingContext,
} from "../src/index";

const REQUIRED = [
  "nist-csf-2.0",
  "nist-800-53-r5",
  "mitre-attack",
  "mitre-atlas",
  "owasp-top10-2021",
  "owasp-llm-top10-2025",
  "owasp-api-top10-2023",
  "cwe",
  "capec",
  "iso-27001-2022",
  "pci-dss-4.0",
  "soc2-tsc",
  "cis-controls-v8",
];

const rules = [
  { id: "rule-web", marker: "web-root", findingId: "web-root", technique: "T1190" },
  { id: "rule-dir", marker: "dir-bind", findingId: "dir-bind", technique: "T1078" },
];
const packs = [
  { id: "web-root", kind: "web", detectionMarker: "web-root" },
  { id: "dir-anon", kind: "directory", detectionMarker: "dir-bind", cweIds: ["CWE-306"] },
];

function ctx(env: NodeJS.ProcessEnv = {}, orgSettings?: unknown): MappingContext {
  return {
    registry: loadFrameworkRegistry({ env, orgSettings }),
    table: loadMappingTable({ env, orgSettings }),
    rules,
    packs,
  };
}

function has(list: Array<{ framework: string; controlId: string }>, framework: string, controlId: string) {
  return list.some((row) => row.framework === framework && row.controlId === controlId);
}

describe("framework registry", () => {
  it("ships every required framework with unique control ids", () => {
    const registry = loadFrameworkRegistry({ env: {} });
    const ids = registry.frameworks.map((framework) => framework.id);
    for (const id of REQUIRED) expect(ids).toContain(id);
    for (const framework of registry.frameworks) {
      const controlIds = framework.controls.map((control) => control.id);
      expect(new Set(controlIds).size, framework.id).toBe(controlIds.length);
      expect(controlIds.length, framework.id).toBeGreaterThan(0);
    }
    expect(registry.get("iso-27001-2022")?.controls).toHaveLength(93);
    expect(registry.get("owasp-top10-2021")?.coverage).toBe("complete");
  });

  it("accepts open taxonomy ids by pattern but rejects unknown catalog ids", () => {
    const registry = loadFrameworkRegistry({ env: {} });
    expect(registry.accepts("cwe", "CWE-99999")).toBe(true);
    expect(registry.accepts("mitre-attack", "T1003.001")).toBe(true);
    expect(registry.accepts("owasp-top10-2021", "A11:2021")).toBe(false);
    expect(registry.accepts("nope", "x")).toBe(false);
  });

  it("layers env and org overlays: add framework, merge controls, disable", () => {
    const env = {
      AIDVERSARY_GRC_FRAMEWORKS_JSON: JSON.stringify([
        { id: "acme-policy", name: "ACME Policy", controls: [{ id: "ACME-1", title: "Patch in 30 days" }] },
        { id: "pci-dss-4.0", controls: [{ id: "11.4.1", title: "Pen test methodology" }] },
      ]),
      AIDVERSARY_GRC_DISABLED_FRAMEWORKS: "hipaa-security-rule",
    };
    const registry = loadFrameworkRegistry({ env, orgSettings: { grcFrameworks: [{ id: "soc2-tsc", enabled: false }] } });
    expect(registry.get("acme-policy")?.controls[0]?.id).toBe("ACME-1");
    expect(registry.control("pci-dss-4.0", "11.4.1")?.title).toBe("Pen test methodology");
    expect(registry.control("pci-dss-4.0", "11.4")).toBeTruthy();
    expect(registry.get("hipaa-security-rule")).toBeUndefined();
    expect(registry.get("soc2-tsc")).toBeUndefined();
    expect(loadFrameworkRegistry({ env: { AIDVERSARY_GRC_FRAMEWORKS_DISABLE_DEFAULTS: "true" } }).frameworks).toHaveLength(0);
    expect(() => loadFrameworkRegistry({ env: { AIDVERSARY_GRC_FRAMEWORKS_JSON: "[{\"id\":\"Bad Id\"}]" } })).toThrow(/lowercase id/);
  });
});

describe("mapping table and resolver", () => {
  it("packaged crosswalk only references registered controls", () => {
    const c = ctx();
    expect(validateMappingTable(c.table, c.registry)).toEqual([]);
  });

  it("seeds from rule, pack, kind, fixture, CWE and ATT&CK ids", () => {
    const keys = seedKeys({ fixtureId: "dir-bind", cweIds: ["cwe-89"], attackTechniques: ["T1110", "AML.T0051"] }, { rules, packs });
    expect(keys).toEqual(expect.arrayContaining(["any", "rule:rule-dir", "pack:dir-anon", "kind:directory", "fixture:dir-bind", "attack:T1078", "cwe:CWE-306", "cwe:CWE-89", "attack:T1110", "atlas:AML.T0051"]));
  });

  it("propagates through CWE / CAPEC / ATT&CK taxonomies and records the basis path", () => {
    const resolved = resolveMappings({ cweIds: ["CWE-89"] }, ctx());
    expect(has(resolved, "cwe", "CWE-89")).toBe(true);
    expect(has(resolved, "owasp-top10-2021", "A03:2021")).toBe(true);
    expect(has(resolved, "capec", "CAPEC-66")).toBe(true);
    expect(has(resolved, "pci-dss-4.0", "6.2.4")).toBe(true);
    expect(resolved.find((row) => row.controlId === "A03:2021")?.basis).toEqual(["cwe:CWE-89"]);

    const pack = resolveMappings({ packId: "dir-anon" }, ctx());
    expect(has(pack, "mitre-attack", "T1078")).toBe(true);
    expect(has(pack, "owasp-top10-2021", "A07:2021")).toBe(true);
    expect(has(pack, "nist-800-53-r5", "AC-2")).toBe(true);
    expect(pack.find((row) => row.controlId === "AC-2")?.basis).toEqual(["attack:T1078"]);
  });

  it("follows the packaged lab rules end to end", () => {
    const c = { ...ctx(), rules: [{ id: "rule-dvwa-http", marker: "dvwa-http", findingId: "dvwa-http", technique: "T1190" }] };
    const resolved = resolveMappings({ fixtureId: "dvwa-http" }, c);
    expect(has(resolved, "cwe", "CWE-1188")).toBe(true);
    expect(has(resolved, "owasp-top10-2021", "A05:2021")).toBe(true);
    expect(has(resolved, "iso-27001-2022", "A.8.9")).toBe(true);
    expect(has(resolved, "nist-csf-2.0", "ID.RA-01")).toBe(true);
    expect(resolved.find((row) => row.controlId === "A05:2021")?.basis).toEqual(["rule:rule-dvwa-http", "cwe:CWE-1188"]);
  });

  it("maps LLM weaknesses to OWASP LLM, ATLAS and AI RMF", () => {
    const resolved = resolveMappings({ attackTechniques: ["AML.T0051.001"] }, ctx());
    expect(has(resolved, "mitre-atlas", "AML.T0051.001")).toBe(true);
    expect(has(resolved, "owasp-llm-top10-2025", "LLM01:2025")).toBe(true);
    expect(has(resolved, "cwe", "CWE-1427")).toBe(true);
    expect(has(resolved, "nist-ai-rmf-1.0", "MEASURE 2.7")).toBe(true);
  });

  it("respects maxDepth and terminates on cycles", () => {
    const shallow = resolveMappings({ cweIds: ["CWE-1188"] }, { ...ctx(), maxDepth: 0 });
    expect(has(shallow, "capec", "CAPEC-70")).toBe(true);
    expect(has(shallow, "mitre-attack", "T1078")).toBe(false);
    expect(has(resolveMappings({ cweIds: ["CWE-1188"] }, ctx()), "mitre-attack", "T1078")).toBe(true);
    expect(maxDepthFromEnv({ AIDVERSARY_GRC_MAX_DEPTH: "2" })).toBe(2);
    expect(maxDepthFromEnv({ AIDVERSARY_GRC_MAX_DEPTH: "99" })).toBe(4);
  });

  it("org overlays add, remove and replace mapping targets", () => {
    const orgSettings = {
      grcFrameworks: [{ id: "acme", name: "ACME", controls: [{ id: "WEB-1", title: "WAF in front of apps" }] }],
      grcMappings: [
        { key: "attack:T1190", targets: { acme: ["WEB-1"] }, remove: { "pci-dss-4.0": ["6.4"] } },
        { key: "any", replace: true, targets: { "nist-csf-2.0": ["ID.IM-02"] } },
      ],
    };
    const resolved = resolveMappings({ attackTechniques: ["T1190"] }, ctx({}, orgSettings));
    expect(has(resolved, "acme", "WEB-1")).toBe(true);
    expect(has(resolved, "pci-dss-4.0", "6.4")).toBe(false);
    expect(has(resolved, "pci-dss-4.0", "11.3")).toBe(true);
    expect(has(resolved, "nist-csf-2.0", "ID.IM-02")).toBe(true);
    expect(has(resolved, "nist-csf-2.0", "ID.RA-01")).toBe(false);
    const envOnly = loadMappingTable({ env: { AIDVERSARY_GRC_MAPPINGS_JSON: JSON.stringify({ mappings: [{ key: "fixture:x", targets: { cwe: ["CWE-79"] } }] }) } });
    expect(envOnly.entries.get("fixture:x")?.targets.cwe).toEqual(["CWE-79"]);
    expect(() => loadMappingTable({ env: { AIDVERSARY_GRC_MAPPINGS_JSON: "{}" } })).toThrow(/array/);
  });

  it("drops targets of disabled frameworks", () => {
    const resolved = resolveMappings({ cweIds: ["CWE-89"] }, ctx({ AIDVERSARY_GRC_DISABLED_FRAMEWORKS: "owasp-top10-2021,capec" }));
    expect(resolved.some((row) => row.framework === "owasp-top10-2021" || row.framework === "capec")).toBe(false);
    expect(has(resolved, "pci-dss-4.0", "6.2.4")).toBe(true);
  });
});

const findings: ExportFinding[] = [
  {
    id: "f1",
    missionId: "m1",
    title: "=SUM(dvwa)",
    summary: "Replayed lab observation.",
    status: "validated",
    severity: "critical",
    cweIds: ["CWE-1188"],
    attackTechniques: ["T1190"],
    createdAt: "2026-12-09T00:00:00.000Z",
    mappings: [
      { framework: "owasp-top10-2021", controlId: "A05:2021", source: "auto", basis: ["cwe:CWE-1188"] },
      { framework: "owasp-top10-2021", controlId: "A06:2021", source: "manual", basis: ["manual"] },
      { framework: "cwe", controlId: "CWE-1188", source: "auto", basis: ["cwe:CWE-1188"] },
    ],
  },
  { id: "f2", missionId: "m1", title: "closed", status: "closed", severity: "high", mappings: [{ framework: "owasp-top10-2021", controlId: "A06:2021", source: "auto" }] },
  { id: "f3", missionId: "m1", title: "rejected", status: "rejected", severity: "info", mappings: [{ framework: "owasp-top10-2021", controlId: "A01:2021", source: "auto" }] },
  { id: "f4", missionId: "m1", title: "candidate", status: "candidate", severity: "medium", mappings: [{ framework: "owasp-top10-2021", controlId: "A07:2021", source: "auto" }] },
];

describe("coverage and exports", () => {
  const registry = loadFrameworkRegistry({ env: {} });
  const owasp = registry.get("owasp-top10-2021")!;

  it("computes per-control status, ignoring rejected findings", () => {
    const report = computeCoverage({ framework: owasp, findings, generatedAt: "t" });
    const byId = Object.fromEntries(report.controls.map((control) => [control.id, control]));
    expect(byId["A05:2021"]?.status).toBe("failing");
    expect(byId["A06:2021"]?.status).toBe("failing");
    expect(byId["A06:2021"]?.findingCount).toBe(2);
    expect(byId["A06:2021"]?.maxSeverity).toBe("critical");
    expect(byId["A07:2021"]?.status).toBe("candidate");
    expect(byId["A01:2021"]?.status).toBe("untested");
    expect(report.totals).toMatchObject({ controls: 10, exercised: 3, failing: 2, candidate: 1, untested: 7, findings: 3 });
    expect(report.disclaimer).toMatch(/do not certify/);
    const passing = computeCoverage({ framework: owasp, findings: [findings[1]!] });
    expect(passing.controls.find((control) => control.id === "A06:2021")?.status).toBe("passing");
  });

  it("writes CSV with escaping and formula neutralization", () => {
    expect(toCsv(["a"], [["x,y"], ['q"t'], ["=1+1"]])).toBe('a\n"x,y"\n"q""t"\n\'=1+1\n');
    const coverage = coverageCsv(computeCoverage({ framework: owasp, findings }));
    expect(coverage.split("\n")[0]).toContain("control_id");
    expect(coverage).toContain("A05:2021");
    const rows = mappingsCsv(findings, "cwe").trim().split("\n");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain("'=SUM(dvwa)");
    expect(rows[1]).toContain("cwe:CWE-1188");
  });

  it("emits SARIF taxonomies with result.taxa and OCSF compliance", () => {
    const sarif = findingsToSarif(findings.slice(0, 1), registry, { name: "aidversary", version: "0.1.0", informationUri: null });
    const run = sarif.runs[0]!;
    expect(run.taxonomies.map((taxonomy) => taxonomy.name).sort()).toEqual(["cwe", "owasp-top10-2021"]);
    expect(run.taxonomies.find((t) => t.name === "owasp-top10-2021")?.taxa.map((t) => t.id)).toEqual(["A05:2021", "A06:2021"]);
    expect(run.results[0]?.taxa).toContainEqual({ id: "A05:2021", toolComponent: { name: "owasp-top10-2021" } });
    expect(run.results[0]?.properties.grc).toHaveLength(3);
    expect(run.results[0]?.level).toBe("error");
    expect("informationUri" in run.tool.driver).toBe(false);

    const [ocsf] = findingsToOcsf(findings.slice(0, 1), registry, { name: "aidversary", version: "0.1.0", informationUri: null });
    expect(ocsf?.class_uid).toBe(2002);
    expect(ocsf?.compliance.requirements).toContain("owasp-top10-2021:A05:2021");
    expect(ocsf?.compliance.standards).toContain("OWASP Top 10");
    expect(ocsf?.compliance.status).toBe("Fail");
    expect(ocsf?.unmapped.grc_mappings).toHaveLength(3);
  });
});
