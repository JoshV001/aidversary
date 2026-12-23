import { parseJsonUnknown, readJsonFile } from "@aidversary/shared";
import type { DetectionRule } from "./index";

export const FINDING_SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export function parseSeverity(value: unknown): FindingSeverity | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return (FINDING_SEVERITIES as readonly string[]).includes(normalized) ? (normalized as FindingSeverity) : null;
}

export function severityRank(severity: FindingSeverity): number {
  return FINDING_SEVERITIES.indexOf(severity);
}

export function capSeverity(severity: FindingSeverity, cap: FindingSeverity): FindingSeverity {
  return severityRank(severity) > severityRank(cap) ? cap : severity;
}

export type SeverityStatus = "candidate" | "rejected" | "validated";

/**
 * - fallback: used when no override, rule, or pack matches the finding.
 * - candidateCap: ceiling for unvalidated candidates (a claim is not yet proven).
 * - rejected: severity recorded for findings whose replay did not reproduce.
 */
export type SeverityPolicy = {
  fallback: FindingSeverity;
  candidateCap: FindingSeverity;
  rejected: FindingSeverity;
};

export const DEFAULT_SEVERITY_POLICY: SeverityPolicy = {
  fallback: "low",
  candidateCap: "medium",
  rejected: "info",
};

/** Structural subset of a vector pack so this package does not depend on @aidversary/vector. */
export type SeverityPack = {
  id: string;
  detectionMarker?: string | null;
  severity?: FindingSeverity | null;
};

export type SeverityConfig = {
  rules: readonly DetectionRule[];
  packs: readonly SeverityPack[];
  /** Keys may be a rule id, pack id, or fixture id. */
  overrides: Readonly<Record<string, FindingSeverity>>;
  policy: SeverityPolicy;
};

export type SeverityContext = {
  status: SeverityStatus;
  ruleId?: string | null;
  packId?: string | null;
  fixtureId?: string | null;
};

export type SeverityResolution = {
  severity: FindingSeverity;
  /** Severity before status policy (cap / rejected) was applied. */
  base: FindingSeverity;
  source: "override" | "rule" | "pack" | "fallback";
  ruleId: string | null;
  packId: string | null;
};

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function resolveSeverity(ctx: SeverityContext, config: SeverityConfig): SeverityResolution {
  const ruleHint = clean(ctx.ruleId);
  const packHint = clean(ctx.packId);
  const fixture = clean(ctx.fixtureId);

  const pack =
    (packHint ? config.packs.find((entry) => entry.id === packHint) : undefined) ??
    (fixture ? config.packs.find((entry) => entry.id === fixture || entry.detectionMarker === fixture) : undefined);

  const rule =
    (ruleHint ? config.rules.find((entry) => entry.id === ruleHint) : undefined) ??
    (pack?.detectionMarker ? config.rules.find((entry) => entry.marker === pack.detectionMarker) : undefined) ??
    (fixture
      ? config.rules.find((entry) => entry.findingId === fixture || entry.marker === fixture || entry.id === fixture)
      : undefined);

  const ruleId = rule?.id ?? ruleHint;
  const packId = pack?.id ?? packHint;

  let base: FindingSeverity;
  let source: SeverityResolution["source"];
  const overrideKey = [ruleId, packId, fixture].find((key): key is string => Boolean(key && config.overrides[key]));
  const packSeverity = pack ? parseSeverity(pack.severity) : null;
  if (overrideKey) {
    base = config.overrides[overrideKey]!;
    source = "override";
  } else if (rule) {
    base = rule.severity;
    source = "rule";
  } else if (packSeverity) {
    base = packSeverity;
    source = "pack";
  } else {
    base = config.policy.fallback;
    source = "fallback";
  }

  let severity = base;
  if (ctx.status === "candidate") severity = capSeverity(base, config.policy.candidateCap);
  if (ctx.status === "rejected") severity = config.policy.rejected;
  return { severity, base, source, ruleId: ruleId ?? null, packId: packId ?? null };
}

export function resolveFindingSeverity(ctx: SeverityContext, config: SeverityConfig): FindingSeverity {
  return resolveSeverity(ctx, config).severity;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readSeverityMap(raw: unknown, label: string): Record<string, FindingSeverity> {
  const record = asRecord(raw);
  if (!record) throw new Error(`${label} must be an object of id -> severity`);
  const out: Record<string, FindingSeverity> = {};
  for (const [key, value] of Object.entries(record)) {
    const severity = parseSeverity(value);
    if (!severity) throw new Error(`${label}: invalid severity for ${key}`);
    out[key] = severity;
  }
  return out;
}

function applyPolicyLayer(base: SeverityPolicy, raw: unknown, label: string): SeverityPolicy {
  if (raw == null) return base;
  const record = asRecord(raw);
  if (!record) throw new Error(`${label} must be an object`);
  const next = { ...base };
  for (const key of ["fallback", "candidateCap", "rejected"] as const) {
    if (record[key] == null) continue;
    const severity = parseSeverity(record[key]);
    if (!severity) throw new Error(`${label}: invalid ${key}`);
    next[key] = severity;
  }
  return next;
}

export type SeveritySettingsOptions = {
  env?: NodeJS.ProcessEnv;
  /** Org.settings (reads severityPolicy and severityOverrides) — wins over env. */
  orgSettings?: unknown;
};

/** Policy: defaults ← AIDVERSARY_DEFAULT_SEVERITY / AIDVERSARY_SEVERITY_POLICY_JSON ← org.settings.severityPolicy. */
export function loadSeverityPolicy(options: SeveritySettingsOptions = {}): SeverityPolicy {
  const env = options.env ?? process.env;
  let policy = { ...DEFAULT_SEVERITY_POLICY };
  const fallbackEnv = (env.AIDVERSARY_DEFAULT_SEVERITY ?? "").trim();
  if (fallbackEnv) policy = applyPolicyLayer(policy, { fallback: fallbackEnv }, "AIDVERSARY_DEFAULT_SEVERITY");
  const inline = (env.AIDVERSARY_SEVERITY_POLICY_JSON ?? "").trim();
  if (inline) policy = applyPolicyLayer(policy, parseJsonUnknown(inline, "AIDVERSARY_SEVERITY_POLICY_JSON"), "AIDVERSARY_SEVERITY_POLICY_JSON");
  const org = asRecord(options.orgSettings);
  if (org) policy = applyPolicyLayer(policy, org.severityPolicy, "org.settings.severityPolicy");
  return policy;
}

/** Overrides: AIDVERSARY_SEVERITY_OVERRIDES_FILE ← AIDVERSARY_SEVERITY_OVERRIDES_JSON ← org.settings.severityOverrides. */
export function loadSeverityOverrides(options: SeveritySettingsOptions = {}): Record<string, FindingSeverity> {
  const env = options.env ?? process.env;
  let overrides: Record<string, FindingSeverity> = {};
  const file = (env.AIDVERSARY_SEVERITY_OVERRIDES_FILE ?? "").trim();
  if (file) {
    overrides = { ...overrides, ...readSeverityMap(readJsonFile(file, "AIDVERSARY_SEVERITY_OVERRIDES_FILE"), "AIDVERSARY_SEVERITY_OVERRIDES_FILE") };
  }
  const inline = (env.AIDVERSARY_SEVERITY_OVERRIDES_JSON ?? "").trim();
  if (inline) {
    overrides = { ...overrides, ...readSeverityMap(parseJsonUnknown(inline, "AIDVERSARY_SEVERITY_OVERRIDES_JSON"), "AIDVERSARY_SEVERITY_OVERRIDES_JSON") };
  }
  const org = asRecord(options.orgSettings);
  if (org?.severityOverrides != null) {
    overrides = { ...overrides, ...readSeverityMap(org.severityOverrides, "org.settings.severityOverrides") };
  }
  return overrides;
}
