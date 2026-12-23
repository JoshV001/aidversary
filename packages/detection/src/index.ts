import { envFlag, envJsonLayers, mergeById } from "@aidversary/shared";
import defaultLabRules from "./defaults/lab-rules.json";
import {
  loadSeverityOverrides,
  loadSeverityPolicy,
  parseSeverity,
  type FindingSeverity,
  type SeverityConfig,
  type SeverityPack,
} from "./severity";

export * from "./severity";

export type DetectionRule = {
  id: string;
  marker: string;
  findingId: string;
  technique: string;
  severity: FindingSeverity;
  title: string;
  /** Honest lab-double metadata — not a customer SIEM product claim. */
  labOnly: true;
  productSurface: "lab-marker";
  ocsfCategory: string;
  description: string;
  /** Optional CWE ids; seed framework mappings for findings matched by this rule. */
  cweIds?: string[];
};

/** Framework controls attached to an exported rule (from @aidversary/grc resolution). */
export type ExportControlRef = { framework: string; controlId: string };
export type ControlsForRule = (ruleId: string) => readonly ExportControlRef[];

export function asRules(raw: unknown, label: string): DetectionRule[] {
  if (!Array.isArray(raw)) throw new Error(`${label} must be an array`);
  const out: DetectionRule[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") throw new Error(`${label} entries must be objects`);
    const row = entry as Record<string, unknown>;
    const severity = parseSeverity(row.severity);
    if (!severity) {
      throw new Error(`${label}: invalid severity for ${String(row.id)}`);
    }
    if (typeof row.id !== "string" || typeof row.marker !== "string" || typeof row.findingId !== "string") {
      throw new Error(`${label}: id/marker/findingId required`);
    }
    out.push({
      id: row.id,
      marker: row.marker,
      findingId: row.findingId,
      technique: typeof row.technique === "string" ? row.technique : "T1190",
      severity,
      title: typeof row.title === "string" ? row.title : row.findingId,
      labOnly: true,
      productSurface: "lab-marker",
      ocsfCategory: typeof row.ocsfCategory === "string" ? row.ocsfCategory : "findings",
      description: typeof row.description === "string" ? row.description : "",
      ...(Array.isArray(row.cweIds) ? { cweIds: row.cweIds.filter((id): id is string => typeof id === "string") } : {}),
    });
  }
  return out;
}

export type DetectionLoadOptions = {
  env?: NodeJS.ProcessEnv;
  includeDefaults?: boolean;
  overlayRules?: DetectionRule[];
  /** Org.settings.detectionRules (array) — layered after env file/json. */
  orgRules?: unknown;
};

/**
 * Load detection markers: packaged defaults ← env file/json ← overlays.
 * Set AIDVERSARY_DETECTION_RULES_DISABLE_DEFAULTS=true for cloud BYO rules.
 */
export function loadDetectionRules(options: DetectionLoadOptions = {}): DetectionRule[] {
  const env = options.env ?? process.env;
  const includeDefaults = options.includeDefaults ?? !envFlag(env, "AIDVERSARY_DETECTION_RULES_DISABLE_DEFAULTS");
  const layers: DetectionRule[][] = [];
  if (includeDefaults) layers.push(asRules(defaultLabRules, "default lab rules"));
  layers.push(...envJsonLayers(env, "AIDVERSARY_DETECTION_RULES", asRules));
  if (Array.isArray(options.orgRules) && options.orgRules.length > 0) {
    layers.push(asRules(options.orgRules, "org.settings.detectionRules"));
  }
  if (options.overlayRules?.length) layers.push(options.overlayRules);
  return mergeById(layers);
}

export type SeverityConfigOptions = {
  env?: NodeJS.ProcessEnv;
  /** Org.settings object: detectionRules, severityPolicy, severityOverrides. */
  orgSettings?: unknown;
  /** Vector pack metadata (id / detectionMarker / severity) supplied by the caller. */
  packs?: readonly SeverityPack[];
};

/** Assemble the severity inputs: rules (defaults ← env ← org) + packs + overrides + policy. */
export function loadSeverityConfig(options: SeverityConfigOptions = {}): SeverityConfig {
  const env = options.env ?? process.env;
  const org = options.orgSettings && typeof options.orgSettings === "object" && !Array.isArray(options.orgSettings)
    ? (options.orgSettings as Record<string, unknown>)
    : undefined;
  return {
    rules: loadDetectionRules({ env, orgRules: org?.detectionRules }),
    packs: options.packs ?? [],
    overrides: loadSeverityOverrides({ env, orgSettings: org }),
    policy: loadSeverityPolicy({ env, orgSettings: org }),
  };
}

/** Packaged defaults snapshot (overridable via loadDetectionRules / env). */
export const LAB_RULES: readonly DetectionRule[] = loadDetectionRules({ env: {} });

export type DetectionReplay = {
  findingId: string;
  matched: boolean;
  ruleId?: string;
  technique?: string;
  severity?: DetectionRule["severity"];
  title?: string;
};

export function replayDetection(line: string, rules: readonly DetectionRule[] = LAB_RULES): DetectionReplay {
  const rule = rules.find((entry) => line.includes(entry.marker));
  if (!rule) return { findingId: "", matched: false };
  return {
    findingId: rule.findingId,
    matched: true,
    ruleId: rule.id,
    technique: rule.technique,
    severity: rule.severity,
    title: rule.title,
  };
}

export function replayDetections(lines: string[], rules: readonly DetectionRule[] = LAB_RULES): DetectionReplay[] {
  return lines.map((line) => replayDetection(line, rules));
}

/** Fraction of lines that matched a lab rule. Null when there are no lines to score. */
export function detectRate(results: Array<{ matched: boolean }>): number | null {
  if (results.length === 0) return null;
  const matched = results.filter((row) => row.matched).length;
  return matched / results.length;
}

export type OcsfDetectionFinding = {
  class_uid: number;
  class_name: string;
  activity_id: number;
  activity_name: string;
  severity_id: number;
  severity: string;
  finding_info: { title: string; uid: string };
  attacks?: Array<{ technique: { uid: string } }>;
  metadata: { product: { name: string; vendor_name: string }; version: string };
  status: string;
  compliance?: { standards: string[]; requirements: string[] };
  unmapped?: { grc_mappings: ExportControlRef[] };
};

const SEVERITY_ID: Record<FindingSeverity, number> = { info: 1, low: 2, medium: 3, high: 4, critical: 5 };

export function toOcsf(replay: DetectionReplay, controlsFor?: ControlsForRule): OcsfDetectionFinding | null {
  if (!replay.matched || !replay.findingId) return null;
  const severity = replay.severity ?? "low";
  const controls = replay.ruleId && controlsFor ? [...controlsFor(replay.ruleId)] : [];
  return {
    class_uid: 2004,
    class_name: "Detection Finding",
    activity_id: 1,
    activity_name: "Create",
    severity_id: SEVERITY_ID[severity],
    severity,
    finding_info: { title: replay.title ?? replay.findingId, uid: replay.findingId },
    attacks: replay.technique ? [{ technique: { uid: replay.technique } }] : undefined,
    metadata: { product: { name: "aidversary-detection", vendor_name: "AIdversary" }, version: "0.1.0" },
    status: "New",
    ...(controls.length
      ? {
          compliance: {
            standards: [...new Set(controls.map((row) => row.framework))],
            requirements: controls.map((row) => `${row.framework}:${row.controlId}`),
          },
          unmapped: { grc_mappings: controls },
        }
      : {}),
  };
}

export type SarifLog = {
  $schema: string;
  version: "2.1.0";
  runs: Array<{
    tool: { driver: { name: string; informationUri: string; rules: Array<{ id: string; shortDescription: { text: string }; properties?: { tags?: string[]; grc?: ExportControlRef[] } }> } };
    results: Array<{ ruleId: string; level: string; message: { text: string }; properties?: { findingId: string; technique?: string } }>;
  }>;
};

export function toSarif(replays: DetectionReplay[], rules: readonly DetectionRule[] = LAB_RULES, controlsFor?: ControlsForRule): SarifLog {
  const matched = replays.filter((row) => row.matched && row.ruleId);
  const ruleMap = new Map<string, DetectionRule>();
  for (const row of matched) {
    const rule = rules.find((entry) => entry.id === row.ruleId);
    if (rule) ruleMap.set(rule.id, rule);
  }
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "aidversary-detection",
            informationUri: process.env.AIDVERSARY_TOOL_URI?.trim() || "https://github.com/aidversary/aidversary",
            rules: [...ruleMap.values()].map((rule) => {
              const controls = controlsFor ? [...controlsFor(rule.id)] : [];
              return {
                id: rule.id,
                shortDescription: { text: rule.title },
                properties: {
                  tags: [rule.technique, "lab", rule.productSurface, ...controls.map((row) => `${row.framework}:${row.controlId}`)],
                  ...(controls.length ? { grc: controls } : {}),
                },
              };
            }),
          },
        },
        results: matched.map((row) => ({
          ruleId: row.ruleId!,
          level: row.severity === "high" || row.severity === "critical" ? "error" : row.severity === "medium" ? "warning" : "note",
          message: { text: row.title ?? row.findingId },
          properties: { findingId: row.findingId, ...(row.technique ? { technique: row.technique } : {}) },
        })),
      },
    ],
  };
}

export type SarifIngestItem = {
  ruleId: string;
  level: string;
  message: string;
  findingId: string | null;
  technique: string | null;
  /** CWE ids from result/rule tags such as "external/cwe/cwe-79" or "CWE-79". */
  cweIds: string[];
  matchedLabRule: boolean;
  labRuleId: string | null;
};

export type SarifIngestResult = {
  version: string;
  toolName: string | null;
  runCount: number;
  resultCount: number;
  labMatched: number;
  items: SarifIngestItem[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  const record = asRecord(value);
  if (record && typeof record.text === "string") return record.text;
  return "";
}

/** Parse scanner SARIF into metadata-only findings. Complements `toSarif` export; no exploit steps. */
export function fromSarif(input: unknown, rules: readonly DetectionRule[] = LAB_RULES): SarifIngestResult {
  const root = asRecord(input);
  if (!root) throw new Error("SARIF root must be an object");
  const version = typeof root.version === "string" ? root.version : "";
  if (version !== "2.1.0") throw new Error("SARIF version must be 2.1.0");
  const runs = Array.isArray(root.runs) ? root.runs : null;
  if (!runs) throw new Error("SARIF runs must be an array");
  if (runs.length > 20) throw new Error("SARIF runs exceed limit (20)");

  const items: SarifIngestItem[] = [];
  let toolName: string | null = null;
  for (const run of runs) {
    const runObj = asRecord(run);
    if (!runObj) throw new Error("SARIF run must be an object");
    const tool = asRecord(runObj.tool);
    const driver = tool ? asRecord(tool.driver) : null;
    if (!toolName && driver && typeof driver.name === "string") toolName = driver.name;
    const results = Array.isArray(runObj.results) ? runObj.results : [];
    if (results.length > 500) throw new Error("SARIF results exceed limit (500 per run)");
    for (const result of results) {
      const row = asRecord(result);
      if (!row) throw new Error("SARIF result must be an object");
      const ruleId = typeof row.ruleId === "string" ? row.ruleId : "";
      if (!ruleId) throw new Error("SARIF result.ruleId is required");
      const level = typeof row.level === "string" ? row.level : "warning";
      const message = textOf(row.message).slice(0, 500);
      const props = asRecord(row.properties);
      const findingId =
        props && typeof props.findingId === "string"
          ? props.findingId
          : props && typeof props.finding_id === "string"
            ? props.finding_id
            : null;
      const technique =
        props && typeof props.technique === "string"
          ? props.technique
          : Array.isArray(props?.tags) && typeof props.tags[0] === "string"
            ? props.tags[0]
            : null;
      const tags = Array.isArray(props?.tags) ? props.tags.filter((tag): tag is string => typeof tag === "string") : [];
      const cweIds = [
        ...new Set(
          tags
            .map((tag) => /(?:^|\/)cwe-?(\d+)$/i.exec(tag.trim()))
            .filter((match): match is RegExpExecArray => Boolean(match))
            .map((match) => `CWE-${Number(match[1])}`),
        ),
      ];
      const lab =
        rules.find((entry) => entry.id === ruleId) ??
        rules.find((entry) => entry.findingId === findingId) ??
        rules.find((entry) => entry.marker === findingId);
      items.push({
        ruleId,
        level,
        message: message || ruleId,
        findingId: findingId ?? lab?.findingId ?? null,
        technique: technique ?? lab?.technique ?? null,
        cweIds: cweIds.length ? cweIds : [...(lab?.cweIds ?? [])],
        matchedLabRule: Boolean(lab),
        labRuleId: lab?.id ?? null,
      });
    }
  }

  return {
    version,
    toolName,
    runCount: runs.length,
    resultCount: items.length,
    labMatched: items.filter((item) => item.matchedLabRule).length,
    items,
  };
}
