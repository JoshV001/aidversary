import type { Framework, FrameworkRegistry } from "./registry";
import { frameworkSummary } from "./registry";

export const MAPPING_DISCLAIMER =
  "Framework mappings are advisory crosswalks for reviewer triage. They do not certify compliance with any framework.";

export type CoverageStatus = "failing" | "candidate" | "passing" | "untested";

export type MappedFinding = {
  id: string;
  missionId: string;
  title: string;
  status: string;
  severity: string;
  mappings: Array<{ framework: string; controlId: string; source: string }>;
};

export type CoverageControl = {
  id: string;
  title: string;
  group: string | null;
  inCatalog: boolean;
  status: CoverageStatus;
  findingCount: number;
  maxSeverity: string | null;
  findings: Array<{ id: string; missionId: string; title: string; status: string; severity: string; source: string }>;
};

export type CoverageReport = {
  framework: ReturnType<typeof frameworkSummary>;
  generatedAt: string;
  scope: { missionId: string | null };
  disclaimer: string;
  totals: Record<CoverageStatus, number> & { controls: number; exercised: number; findings: number };
  controls: CoverageControl[];
};

const SEVERITY_ORDER = ["info", "low", "medium", "high", "critical"];

function maxSeverity(values: string[]): string | null {
  let best: string | null = null;
  for (const value of values) {
    if (best === null || SEVERITY_ORDER.indexOf(value) > SEVERITY_ORDER.indexOf(best)) best = value;
  }
  return best;
}

/**
 * Control status from mapped findings (rejected findings never count):
 * any validated → failing; else any candidate → candidate; else any closed → passing; else untested.
 */
export function controlStatus(statuses: string[]): CoverageStatus {
  if (statuses.includes("validated")) return "failing";
  if (statuses.includes("candidate")) return "candidate";
  if (statuses.includes("closed")) return "passing";
  return "untested";
}

export function computeCoverage(input: {
  framework: Framework;
  findings: MappedFinding[];
  generatedAt?: string;
  missionId?: string | null;
}): CoverageReport {
  const { framework } = input;
  const byControl = new Map<string, CoverageControl["findings"]>();
  for (const finding of input.findings) {
    if (finding.status === "rejected") continue;
    for (const mapping of finding.mappings) {
      if (mapping.framework !== framework.id) continue;
      const list = byControl.get(mapping.controlId) ?? [];
      if (!list.some((row) => row.id === finding.id)) {
        list.push({ id: finding.id, missionId: finding.missionId, title: finding.title, status: finding.status, severity: finding.severity, source: mapping.source });
      }
      byControl.set(mapping.controlId, list);
    }
  }
  const row = (id: string, title: string, group: string | null, inCatalog: boolean): CoverageControl => {
    const findings = byControl.get(id) ?? [];
    return {
      id,
      title,
      group,
      inCatalog,
      status: controlStatus(findings.map((item) => item.status)),
      findingCount: findings.length,
      maxSeverity: maxSeverity(findings.filter((item) => item.status !== "closed").map((item) => item.severity)),
      findings,
    };
  };
  const catalogIds = new Set(framework.controls.map((control) => control.id));
  const controls = [
    ...framework.controls.map((control) => row(control.id, control.title, control.group ?? null, true)),
    ...[...byControl.keys()].filter((id) => !catalogIds.has(id)).sort().map((id) => row(id, id, null, false)),
  ];
  const totals = { controls: controls.length, exercised: 0, findings: 0, failing: 0, candidate: 0, passing: 0, untested: 0 };
  const findingIds = new Set<string>();
  for (const control of controls) {
    totals[control.status] += 1;
    if (control.status !== "untested") totals.exercised += 1;
    for (const finding of control.findings) findingIds.add(finding.id);
  }
  totals.findings = findingIds.size;
  return {
    framework: frameworkSummary(framework),
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    scope: { missionId: input.missionId ?? null },
    disclaimer: MAPPING_DISCLAIMER,
    totals,
    controls,
  };
}

/** One-line totals per registered framework (for the framework picker / board view). */
export function coverageSummaries(registry: FrameworkRegistry, findings: MappedFinding[], missionId?: string | null) {
  return registry.frameworks.map((framework) => {
    const report = computeCoverage({ framework, findings, missionId });
    return { framework: report.framework, totals: report.totals };
  });
}
