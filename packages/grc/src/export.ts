import type { CoverageReport, MappedFinding } from "./coverage";
import { MAPPING_DISCLAIMER } from "./coverage";
import type { FrameworkRegistry } from "./registry";

export type ExportMapping = { framework: string; controlId: string; source: string; basis?: string[] };
export type ExportFinding = Omit<MappedFinding, "mappings"> & {
  summary?: string;
  cweIds?: string[];
  attackTechniques?: string[];
  createdAt?: string;
  mappings: ExportMapping[];
};

export type ToolInfo = { name: string; version: string; informationUri: string | null };

/** Tool identity in exports; AIDVERSARY_TOOL_NAME / _VERSION / _URI override the packaged defaults. */
export function toolInfo(env: NodeJS.ProcessEnv = process.env): ToolInfo {
  return {
    name: env.AIDVERSARY_TOOL_NAME?.trim() || "aidversary",
    version: env.AIDVERSARY_TOOL_VERSION?.trim() || "0.1.0",
    informationUri: env.AIDVERSARY_TOOL_URI?.trim() || null,
  };
}

function csvCell(value: unknown): string {
  const text = value == null ? "" : Array.isArray(value) ? value.join(" ") : String(value);
  // Leading formula characters are neutralized so spreadsheets do not evaluate exported text.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}

/** One row per catalog / mapped control in a coverage report. */
export function coverageCsv(report: CoverageReport): string {
  return toCsv(
    ["framework", "framework_version", "control_id", "title", "group", "in_catalog", "status", "finding_count", "max_open_severity", "finding_ids"],
    report.controls.map((control) => [
      report.framework.id,
      report.framework.version,
      control.id,
      control.title,
      control.group,
      control.inCatalog,
      control.status,
      control.findingCount,
      control.maxSeverity,
      control.findings.map((finding) => finding.id),
    ]),
  );
}

/** One row per finding × mapped control, optionally narrowed to one framework. */
export function mappingsCsv(findings: ExportFinding[], framework?: string | null): string {
  const rows: unknown[][] = [];
  for (const finding of findings) {
    for (const mapping of finding.mappings) {
      if (framework && mapping.framework !== framework) continue;
      rows.push([
        finding.missionId,
        finding.id,
        finding.title,
        finding.status,
        finding.severity,
        mapping.framework,
        mapping.controlId,
        mapping.source,
        (mapping.basis ?? []).join(" > "),
      ]);
    }
  }
  return toCsv(["mission_id", "finding_id", "title", "status", "severity", "framework", "control_id", "source", "basis"], rows);
}

const SARIF_LEVEL: Record<string, string> = { critical: "error", high: "error", medium: "warning", low: "note", info: "note" };

function ruleIdFor(finding: ExportFinding): string {
  return finding.title.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "finding";
}

/** SARIF 2.1.0 with one taxonomy per mapped framework and result.taxa references. */
export function findingsToSarif(findings: ExportFinding[], registry: FrameworkRegistry, tool: ToolInfo = toolInfo()) {
  const frameworksUsed = new Map<string, Set<string>>();
  for (const finding of findings) {
    for (const mapping of finding.mappings) {
      const set = frameworksUsed.get(mapping.framework) ?? new Set<string>();
      set.add(mapping.controlId);
      frameworksUsed.set(mapping.framework, set);
    }
  }
  const taxonomies = [...frameworksUsed.entries()].map(([id, controls]) => {
    const framework = registry.get(id);
    return {
      name: id,
      fullName: framework?.name ?? id,
      version: framework?.version,
      ...(framework?.url ? { informationUri: framework.url } : {}),
      taxa: [...controls].sort().map((controlId) => ({
        id: controlId,
        shortDescription: { text: registry.control(id, controlId)?.title ?? controlId },
      })),
    };
  });
  const rules = new Map<string, { id: string; shortDescription: { text: string } }>();
  for (const finding of findings) rules.set(ruleIdFor(finding), { id: ruleIdFor(finding), shortDescription: { text: finding.title } });
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0" as const,
    runs: [
      {
        tool: {
          driver: {
            name: tool.name,
            version: tool.version,
            ...(tool.informationUri ? { informationUri: tool.informationUri } : {}),
            rules: [...rules.values()],
          },
        },
        taxonomies,
        results: findings.map((finding) => ({
          ruleId: ruleIdFor(finding),
          level: SARIF_LEVEL[finding.severity] ?? "warning",
          message: { text: finding.summary ? `${finding.title}: ${finding.summary}` : finding.title },
          taxa: finding.mappings.map((mapping) => ({ id: mapping.controlId, toolComponent: { name: mapping.framework } })),
          properties: {
            findingId: finding.id,
            missionId: finding.missionId,
            status: finding.status,
            severity: finding.severity,
            cweIds: finding.cweIds ?? [],
            attackTechniques: finding.attackTechniques ?? [],
            grc: finding.mappings,
            grcDisclaimer: MAPPING_DISCLAIMER,
          },
        })),
      },
    ],
  };
}

const OCSF_SEVERITY: Record<string, number> = { info: 1, low: 2, medium: 3, high: 4, critical: 5 };
const OCSF_STATUS: Record<string, { id: number; name: string }> = {
  candidate: { id: 1, name: "New" },
  validated: { id: 2, name: "In Progress" },
  closed: { id: 4, name: "Resolved" },
  rejected: { id: 3, name: "Suppressed" },
};

/** OCSF Vulnerability Finding (2002) per finding; framework controls in `compliance` and `unmapped.grc_mappings`. */
export function findingsToOcsf(findings: ExportFinding[], registry: FrameworkRegistry, tool: ToolInfo = toolInfo()) {
  return findings.map((finding) => {
    const status = OCSF_STATUS[finding.status] ?? { id: 99, name: finding.status };
    const standards = [...new Set(finding.mappings.map((mapping) => registry.get(mapping.framework)?.name ?? mapping.framework))];
    return {
      class_uid: 2002,
      class_name: "Vulnerability Finding",
      category_uid: 2,
      activity_id: 1,
      activity_name: "Create",
      type_uid: 200201,
      severity_id: OCSF_SEVERITY[finding.severity] ?? 0,
      severity: finding.severity,
      status_id: status.id,
      status: status.name,
      time: finding.createdAt ? Date.parse(finding.createdAt) : undefined,
      finding_info: { uid: finding.id, title: finding.title, desc: finding.summary },
      vulnerabilities: [
        {
          title: finding.title,
          severity: finding.severity,
          ...(finding.cweIds?.[0] ? { cwe: { uid: finding.cweIds[0] } } : {}),
        },
      ],
      attacks: (finding.attackTechniques ?? []).map((uid) => ({ technique: { uid } })),
      compliance: {
        standards,
        requirements: finding.mappings.map((mapping) => `${mapping.framework}:${mapping.controlId}`),
        status: finding.status === "closed" ? "Pass" : finding.status === "validated" ? "Fail" : "Unknown",
      },
      metadata: { product: { name: tool.name, vendor_name: "AIdversary" }, version: "1.1.0" },
      unmapped: { mission_id: finding.missionId, grc_mappings: finding.mappings, grc_disclaimer: MAPPING_DISCLAIMER },
    };
  });
}
