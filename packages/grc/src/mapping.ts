import { envJsonLayers } from "@aidversary/shared";
import defaultMappings from "./defaults/mappings.json";
import type { FrameworkRegistry, GrcSettingsOptions } from "./registry";

/** framework id -> control ids */
export type MappingTargets = Record<string, string[]>;

export type MappingEntry = {
  key: string;
  targets: MappingTargets;
  implies: string[];
  rationale: string | null;
};

/** Overlay entry: merges into the same key unless `replace`; `remove` drops specific targets. */
export type MappingOverlay = {
  key: string;
  targets?: MappingTargets;
  implies?: string[];
  rationale?: string;
  replace?: boolean;
  remove?: MappingTargets;
};

export type MappingTable = { version: string; entries: Map<string, MappingEntry> };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asTargets(raw: unknown, label: string): MappingTargets {
  if (raw == null) return {};
  const record = asRecord(raw);
  if (!record) throw new Error(`${label} must be an object of framework -> control ids`);
  const out: MappingTargets = {};
  for (const [framework, ids] of Object.entries(record)) {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !id.trim())) {
      throw new Error(`${label}.${framework} must be an array of control ids`);
    }
    out[framework] = (ids as string[]).map((id) => id.trim());
  }
  return out;
}

export function asMappingOverlays(raw: unknown, label: string): MappingOverlay[] {
  const record = asRecord(raw);
  const list = Array.isArray(raw) ? raw : Array.isArray(record?.mappings) ? (record!.mappings as unknown[]) : null;
  if (!list) throw new Error(`${label} must be an array or { mappings: [] }`);
  return list.map((entry, index) => {
    const row = asRecord(entry);
    const key = typeof row?.key === "string" ? row.key.trim() : "";
    if (!row || !key) throw new Error(`${label}[${index}] needs a key`);
    const implies = row.implies;
    if (implies != null && (!Array.isArray(implies) || implies.some((item) => typeof item !== "string"))) {
      throw new Error(`${label}[${index}].implies must be an array of keys`);
    }
    return {
      key,
      ...(row.targets != null ? { targets: asTargets(row.targets, `${label}[${index}].targets`) } : {}),
      ...(implies ? { implies: implies as string[] } : {}),
      ...(typeof row.rationale === "string" ? { rationale: row.rationale } : {}),
      ...(row.replace === true ? { replace: true } : {}),
      ...(row.remove != null ? { remove: asTargets(row.remove, `${label}[${index}].remove`) } : {}),
    };
  });
}

function union(a: string[] = [], b: string[] = []): string[] {
  return [...new Set([...a, ...b])];
}

function applyMappingOverlay(base: MappingEntry | undefined, overlay: MappingOverlay): MappingEntry {
  const start: MappingEntry = overlay.replace || !base ? { key: overlay.key, targets: {}, implies: [], rationale: null } : base;
  const targets: MappingTargets = { ...start.targets };
  for (const [framework, ids] of Object.entries(overlay.targets ?? {})) targets[framework] = union(targets[framework], ids);
  for (const [framework, ids] of Object.entries(overlay.remove ?? {})) {
    const drop = new Set(ids);
    targets[framework] = (targets[framework] ?? []).filter((id) => !drop.has(id));
    if (targets[framework].length === 0) delete targets[framework];
  }
  return {
    key: overlay.key,
    targets,
    implies: union(start.implies, overlay.implies),
    rationale: overlay.rationale ?? start.rationale,
  };
}

/** Mapping table: packaged crosswalk ← AIDVERSARY_GRC_MAPPINGS_FILE/_JSON ← org.settings.grcMappings. */
export function loadMappingTable(options: GrcSettingsOptions & { includeDefaults?: boolean } = {}): MappingTable {
  const env = options.env ?? process.env;
  const org = asRecord(options.orgSettings);
  const layers: MappingOverlay[][] = [];
  const includeDefaults = options.includeDefaults ?? !["1", "true", "yes"].includes((env.AIDVERSARY_GRC_MAPPINGS_DISABLE_DEFAULTS ?? "").trim().toLowerCase());
  if (includeDefaults) layers.push(asMappingOverlays(defaultMappings, "default mappings"));
  layers.push(...envJsonLayers(env, "AIDVERSARY_GRC_MAPPINGS", asMappingOverlays));
  if (org?.grcMappings != null) layers.push(asMappingOverlays(org.grcMappings, "org.settings.grcMappings"));
  const entries = new Map<string, MappingEntry>();
  for (const layer of layers) {
    for (const overlay of layer) entries.set(overlay.key, applyMappingOverlay(entries.get(overlay.key), overlay));
  }
  return { version: (defaultMappings as { version: string }).version, entries };
}

/** Structural subsets so this package does not depend on detection / vector. */
export type MappingRule = { id: string; marker?: string; findingId?: string; technique?: string | null; cweIds?: readonly string[] };
export type MappingPack = { id: string; kind?: string | null; detectionMarker?: string | null; cweIds?: readonly string[] };

export type MappingSubject = {
  ruleId?: string | null;
  packId?: string | null;
  /** Fixture / finding title used by the lab loop; matched against pack ids, markers and rule finding ids. */
  fixtureId?: string | null;
  cweIds?: readonly string[];
  attackTechniques?: readonly string[];
  /** Extra seed keys, e.g. "atlas:AML.T0051" from an imported scanner result. */
  keys?: readonly string[];
};

export type MappingContext = {
  registry: FrameworkRegistry;
  table: MappingTable;
  rules?: readonly MappingRule[];
  packs?: readonly MappingPack[];
  /** Hops followed from a seed key (implies and taxonomy propagation). */
  maxDepth?: number;
};

export type ResolvedMapping = {
  framework: string;
  controlId: string;
  /** Key path from the seed to the entry that produced this control. */
  basis: string[];
};

export const DEFAULT_MAX_DEPTH = 4;

export function maxDepthFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number.parseInt((env.AIDVERSARY_GRC_MAX_DEPTH ?? "").trim(), 10);
  return Number.isFinite(raw) && raw >= 0 && raw <= 16 ? raw : DEFAULT_MAX_DEPTH;
}

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Seed keys for a finding: rule, pack, pack kind, fixture, CWE / ATT&CK ids, extra keys, and `any`. */
export function seedKeys(subject: MappingSubject, ctx: Pick<MappingContext, "rules" | "packs">): string[] {
  const rules = ctx.rules ?? [];
  const packs = ctx.packs ?? [];
  const ruleHint = clean(subject.ruleId);
  const packHint = clean(subject.packId);
  const fixture = clean(subject.fixtureId);
  const pack =
    (packHint ? packs.find((entry) => entry.id === packHint) : undefined) ??
    (fixture ? packs.find((entry) => entry.id === fixture || entry.detectionMarker === fixture) : undefined);
  const rule =
    (ruleHint ? rules.find((entry) => entry.id === ruleHint) : undefined) ??
    (pack?.detectionMarker ? rules.find((entry) => entry.marker === pack.detectionMarker) : undefined) ??
    (fixture ? rules.find((entry) => entry.findingId === fixture || entry.marker === fixture || entry.id === fixture) : undefined);

  const keys: string[] = ["any"];
  const ruleId = rule?.id ?? ruleHint;
  if (ruleId) keys.push(`rule:${ruleId}`);
  const packId = pack?.id ?? packHint;
  if (packId) keys.push(`pack:${packId}`);
  if (pack?.kind) keys.push(`kind:${pack.kind}`);
  if (fixture) keys.push(`fixture:${fixture}`);
  if (rule?.technique) keys.push(`attack:${rule.technique}`);
  for (const id of [...(rule?.cweIds ?? []), ...(pack?.cweIds ?? []), ...(subject.cweIds ?? [])]) keys.push(`cwe:${id.trim().toUpperCase()}`);
  for (const id of subject.attackTechniques ?? []) {
    const trimmed = id.trim();
    keys.push(trimmed.toUpperCase().startsWith("AML.") ? `atlas:${trimmed}` : `attack:${trimmed.toUpperCase()}`);
  }
  for (const key of subject.keys ?? []) if (clean(key)) keys.push(key.trim());
  return [...new Set(keys)];
}

function splitKey(key: string): [string, string] | null {
  const at = key.indexOf(":");
  return at > 0 ? [key.slice(0, at), key.slice(at + 1)] : null;
}

/**
 * Resolve framework controls for a finding. Breadth-first from the seed keys: each mapping entry adds its
 * targets, follows `implies`, and a target in a taxonomy framework follows that taxonomy's key. The first
 * (shortest) path to a control is kept as its basis. Unregistered frameworks and unknown ids are skipped.
 */
export function resolveMappings(subject: MappingSubject, ctx: MappingContext): ResolvedMapping[] {
  const maxDepth = ctx.maxDepth ?? DEFAULT_MAX_DEPTH;
  const out = new Map<string, ResolvedMapping>();
  const add = (framework: string, controlId: string, basis: string[]) => {
    if (!ctx.registry.accepts(framework, controlId)) return false;
    const id = `${framework}\u0000${controlId}`;
    if (!out.has(id)) out.set(id, { framework, controlId, basis });
    return true;
  };
  const queue: Array<{ key: string; path: string[] }> = seedKeys(subject, ctx).map((key) => ({ key, path: [key] }));
  const seen = new Set(queue.map((item) => item.key));

  for (const item of queue) {
    const parts = splitKey(item.key);
    const taxonomy = parts ? ctx.registry.byKeyPrefix(parts[0]) : undefined;
    if (parts && taxonomy) add(taxonomy.id, parts[1], item.path);
    const entry = ctx.table.entries.get(item.key);
    if (!entry) continue;
    const next: string[] = [...entry.implies];
    for (const [framework, ids] of Object.entries(entry.targets)) {
      const prefix = ctx.registry.get(framework)?.keyPrefix;
      for (const controlId of ids) {
        if (add(framework, controlId, item.path) && prefix) next.push(`${prefix}:${controlId}`);
      }
    }
    if (item.path.length > maxDepth) continue;
    for (const key of next) {
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ key, path: [...item.path, key] });
    }
  }
  return [...out.values()].sort((a, b) => a.framework.localeCompare(b.framework) || a.controlId.localeCompare(b.controlId, undefined, { numeric: true }));
}

export type MappingProblem = { key: string; framework: string; controlId: string; reason: "unknown_framework" | "unknown_control" };

/** Lists mapping targets that the registry would drop (useful for overlay validation and tests). */
export function validateMappingTable(table: MappingTable, registry: FrameworkRegistry): MappingProblem[] {
  const problems: MappingProblem[] = [];
  for (const entry of table.entries.values()) {
    for (const [framework, ids] of Object.entries(entry.targets)) {
      for (const controlId of ids) {
        if (!registry.get(framework)) problems.push({ key: entry.key, framework, controlId, reason: "unknown_framework" });
        else if (!registry.accepts(framework, controlId)) problems.push({ key: entry.key, framework, controlId, reason: "unknown_control" });
      }
    }
  }
  return problems;
}
