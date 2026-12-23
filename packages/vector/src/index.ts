import { envFlag, envJsonLayers, mergeById } from "@aidversary/shared";
import defaultVectorPacks from "./defaults/vector-packs.json";

const PACK_SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type PackSeverity = (typeof PACK_SEVERITIES)[number];

/** Second-vector mission packs — software/lab catalog only (no AD/DC required). */

export type VectorPack = {
  id: string;
  name: string;
  kind: "directory" | "web" | "identity";
  phase: "P6";
  labOnly: true;
  defaultOff: boolean;
  detectionMarker: string | null;
  labTargetId: string | null;
  /** Default finding severity for this pack; null defers to detection rule / policy fallback. */
  severity: PackSeverity | null;
  summary: string;
  evidencePath: string;
  /** Optional CWE ids; seed framework mappings for findings from this pack. */
  cweIds?: string[];
};

function asPacks(raw: unknown, label: string): VectorPack[] {
  if (!Array.isArray(raw)) throw new Error(`${label} must be an array`);
  const out: VectorPack[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") throw new Error(`${label} entries must be objects`);
    const row = entry as Record<string, unknown>;
    const kind = row.kind;
    if (kind !== "directory" && kind !== "web" && kind !== "identity") {
      throw new Error(`${label}: invalid kind for ${String(row.id)}`);
    }
    if (typeof row.id !== "string" || typeof row.name !== "string") {
      throw new Error(`${label}: id/name required`);
    }
    const rawSeverity = row.severity;
    let severity: PackSeverity | null = null;
    if (rawSeverity != null) {
      const normalized = typeof rawSeverity === "string" ? rawSeverity.trim().toLowerCase() : "";
      if (!(PACK_SEVERITIES as readonly string[]).includes(normalized)) {
        throw new Error(`${label}: invalid severity for ${String(row.id)}`);
      }
      severity = normalized as PackSeverity;
    }
    out.push({
      id: row.id,
      name: row.name,
      kind,
      phase: "P6",
      labOnly: true,
      defaultOff: Boolean(row.defaultOff),
      detectionMarker: typeof row.detectionMarker === "string" ? row.detectionMarker : null,
      labTargetId: typeof row.labTargetId === "string" ? row.labTargetId : null,
      severity,
      summary: typeof row.summary === "string" ? row.summary : "",
      evidencePath: typeof row.evidencePath === "string" ? row.evidencePath : "",
      ...(Array.isArray(row.cweIds) ? { cweIds: row.cweIds.filter((id): id is string => typeof id === "string") } : {}),
    });
  }
  return out;
}

export type VectorLoadOptions = {
  env?: NodeJS.ProcessEnv;
  includeDefaults?: boolean;
  overlayPacks?: VectorPack[];
  /** Org.settings.vectorPacks (array) — layered after env file/json. */
  orgPacks?: unknown;
};

/**
 * Load vector packs: packaged defaults ← env file/json ← overlays.
 * Set AIDVERSARY_VECTOR_PACKS_DISABLE_DEFAULTS=true for cloud BYO packs.
 */
export function loadVectorPacks(options: VectorLoadOptions = {}): VectorPack[] {
  const env = options.env ?? process.env;
  const includeDefaults = options.includeDefaults ?? !envFlag(env, "AIDVERSARY_VECTOR_PACKS_DISABLE_DEFAULTS");
  const layers: VectorPack[][] = [];
  if (includeDefaults) layers.push(asPacks(defaultVectorPacks, "default vector packs"));
  layers.push(...envJsonLayers(env, "AIDVERSARY_VECTOR_PACKS", asPacks));
  if (Array.isArray(options.orgPacks) && options.orgPacks.length > 0) {
    layers.push(asPacks(options.orgPacks, "org.settings.vectorPacks"));
  }
  if (options.overlayPacks?.length) layers.push(options.overlayPacks);
  return mergeById(layers);
}

export function listVectorPacks(env: NodeJS.ProcessEnv = process.env): VectorPack[] {
  return loadVectorPacks({ env }).map((pack) => ({ ...pack }));
}

export function getVectorPack(id: string, env: NodeJS.ProcessEnv = process.env): VectorPack | null {
  const pack = loadVectorPacks({ env }).find((entry) => entry.id === id);
  return pack ? { ...pack } : null;
}

export function assertBindablePack(packId: string, env: NodeJS.ProcessEnv = process.env): VectorPack {
  const pack = getVectorPack(packId, env);
  if (!pack) throw new Error(`Unknown vector pack: ${packId}`);
  return pack;
}

/** Unbound defaultOff packs stay inactive; a mission bind is what activates any pack. */
export function packIsActive(pack: VectorPack, boundIds: readonly string[]): boolean {
  return boundIds.includes(pack.id);
}

export function packsByIds(ids: readonly string[], packs: readonly VectorPack[] = listVectorPacks()): VectorPack[] {
  const byId = new Map(packs.map((pack) => [pack.id, pack]));
  const out: VectorPack[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    const pack = byId.get(id);
    if (!pack) continue;
    seen.add(id);
    out.push({ ...pack });
  }
  return out;
}
