import { envFlag, envJsonLayers } from "@aidversary/shared";
import capec from "./defaults/frameworks/capec.json";
import cisV8 from "./defaults/frameworks/cis-controls-v8.json";
import cwe from "./defaults/frameworks/cwe.json";
import hipaa from "./defaults/frameworks/hipaa-security-rule.json";
import iso27001 from "./defaults/frameworks/iso-27001-2022.json";
import attack from "./defaults/frameworks/mitre-attack.json";
import atlas from "./defaults/frameworks/mitre-atlas.json";
import nist80053 from "./defaults/frameworks/nist-800-53-r5.json";
import aiRmf from "./defaults/frameworks/nist-ai-rmf-1.0.json";
import nistCsf from "./defaults/frameworks/nist-csf-2.0.json";
import owaspApi from "./defaults/frameworks/owasp-api-top10-2023.json";
import owaspLlm from "./defaults/frameworks/owasp-llm-top10-2025.json";
import owaspTop10 from "./defaults/frameworks/owasp-top10-2021.json";
import pciDss from "./defaults/frameworks/pci-dss-4.0.json";
import soc2 from "./defaults/frameworks/soc2-tsc.json";

export const FRAMEWORK_KINDS = ["control", "taxonomy", "risk"] as const;
export type FrameworkKind = (typeof FRAMEWORK_KINDS)[number];

export type FrameworkControl = { id: string; title: string; group?: string };

export type Framework = {
  id: string;
  name: string;
  shortName: string;
  version: string;
  publisher: string;
  url: string | null;
  kind: FrameworkKind;
  /** Taxonomy frameworks expose `<keyPrefix>:<controlId>` as a mapping key so crosswalks propagate. */
  keyPrefix: string | null;
  /** Ids outside the packaged catalog are accepted when they match (open taxonomies such as CWE). */
  idPattern: string | null;
  coverage: "complete" | "subset";
  notes: string | null;
  controls: FrameworkControl[];
};

export const DEFAULT_FRAMEWORKS: readonly unknown[] = [
  nistCsf,
  nist80053,
  attack,
  atlas,
  owaspTop10,
  owaspLlm,
  owaspApi,
  cwe,
  capec,
  iso27001,
  pciDss,
  soc2,
  cisV8,
  aiRmf,
  hipaa,
];

const FRAMEWORK_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asControls(raw: unknown, label: string): FrameworkControl[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error(`${label}.controls must be an array`);
  return raw.map((entry, index) => {
    const row = asRecord(entry);
    const id = str(row?.id);
    if (!row || !id) throw new Error(`${label}.controls[${index}] needs an id`);
    const group = str(row.group);
    return { id, title: str(row.title) ?? id, ...(group ? { group } : {}) };
  });
}

/** A framework overlay entry: a full framework, or a partial patch of an existing id. */
export type FrameworkOverlay = Partial<Omit<Framework, "controls">> & {
  id: string;
  controls?: FrameworkControl[];
  /** Overlay controls replace the catalog instead of merging by control id. */
  replaceControls?: boolean;
  enabled?: boolean;
};

export function asFrameworkOverlays(raw: unknown, label: string): FrameworkOverlay[] {
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((entry, index) => {
    const row = asRecord(entry);
    const id = str(row?.id);
    if (!row || !id || !FRAMEWORK_ID.test(id)) throw new Error(`${label}[${index}] needs a lowercase id`);
    const kind = row.kind;
    if (kind != null && !(FRAMEWORK_KINDS as readonly unknown[]).includes(kind)) {
      throw new Error(`${label}[${index}] invalid kind for ${id}`);
    }
    const coverage = row.coverage;
    if (coverage != null && coverage !== "complete" && coverage !== "subset") {
      throw new Error(`${label}[${index}] invalid coverage for ${id}`);
    }
    const idPattern = str(row.idPattern);
    if (idPattern) {
      try {
        new RegExp(idPattern);
      } catch {
        throw new Error(`${label}[${index}] invalid idPattern for ${id}`);
      }
    }
    const overlay: FrameworkOverlay = { id };
    for (const key of ["name", "shortName", "version", "publisher", "url", "keyPrefix", "notes"] as const) {
      const value = str(row[key]);
      if (value) overlay[key] = value;
    }
    if (idPattern) overlay.idPattern = idPattern;
    if (kind != null) overlay.kind = kind as FrameworkKind;
    if (coverage != null) overlay.coverage = coverage as Framework["coverage"];
    if (row.controls != null) overlay.controls = asControls(row.controls, `${label}[${index}]`);
    if (row.replaceControls === true) overlay.replaceControls = true;
    if (typeof row.enabled === "boolean") overlay.enabled = row.enabled;
    return overlay;
  });
}

function applyOverlay(base: Framework | undefined, overlay: FrameworkOverlay): Framework {
  const controls = (() => {
    if (!overlay.controls) return base?.controls ?? [];
    if (overlay.replaceControls || !base) return overlay.controls;
    const byId = new Map(base.controls.map((control) => [control.id, control]));
    for (const control of overlay.controls) byId.set(control.id, control);
    return [...byId.values()];
  })();
  return {
    id: overlay.id,
    name: overlay.name ?? base?.name ?? overlay.id,
    shortName: overlay.shortName ?? base?.shortName ?? overlay.name ?? base?.name ?? overlay.id,
    version: overlay.version ?? base?.version ?? "custom",
    publisher: overlay.publisher ?? base?.publisher ?? "custom",
    url: overlay.url ?? base?.url ?? null,
    kind: overlay.kind ?? base?.kind ?? "control",
    keyPrefix: overlay.keyPrefix ?? base?.keyPrefix ?? null,
    idPattern: overlay.idPattern ?? base?.idPattern ?? null,
    coverage: overlay.coverage ?? base?.coverage ?? "subset",
    notes: overlay.notes ?? base?.notes ?? null,
    controls,
  };
}

export type FrameworkRegistry = {
  frameworks: Framework[];
  get(id: string): Framework | undefined;
  /** Framework whose taxonomy key prefix is `prefix` (e.g. "cwe"). */
  byKeyPrefix(prefix: string): Framework | undefined;
  control(frameworkId: string, controlId: string): FrameworkControl | undefined;
  /** True when the framework is registered and the id is in its catalog or matches its idPattern. */
  accepts(frameworkId: string, controlId: string): boolean;
};

export function createRegistry(frameworks: Framework[]): FrameworkRegistry {
  const byId = new Map(frameworks.map((framework) => [framework.id, framework]));
  const controlIndex = new Map(frameworks.map((framework) => [framework.id, new Map(framework.controls.map((c) => [c.id, c]))]));
  const patterns = new Map(
    frameworks.filter((framework) => framework.idPattern).map((framework) => [framework.id, new RegExp(framework.idPattern!)]),
  );
  return {
    frameworks,
    get: (id) => byId.get(id),
    byKeyPrefix: (prefix) => frameworks.find((framework) => framework.keyPrefix === prefix),
    control: (frameworkId, controlId) => controlIndex.get(frameworkId)?.get(controlId),
    accepts: (frameworkId, controlId) => {
      if (!byId.has(frameworkId)) return false;
      if (controlIndex.get(frameworkId)?.has(controlId)) return true;
      return patterns.get(frameworkId)?.test(controlId) ?? false;
    },
  };
}

export type GrcSettingsOptions = {
  env?: NodeJS.ProcessEnv;
  /** Org.settings: grcFrameworks (overlay array), grcDisabledFrameworks (string[]), grcMappings. */
  orgSettings?: unknown;
};

function idList(raw: unknown): string[] {
  if (typeof raw === "string") return raw.split(",").map((item) => item.trim()).filter(Boolean);
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  return [];
}

/**
 * Framework registry: packaged catalogs ← AIDVERSARY_GRC_FRAMEWORKS_FILE/_JSON ← org.settings.grcFrameworks.
 * AIDVERSARY_GRC_FRAMEWORKS_DISABLE_DEFAULTS drops the packaged catalogs; AIDVERSARY_GRC_DISABLED_FRAMEWORKS
 * (comma list), org.settings.grcDisabledFrameworks, or `enabled: false` in an overlay turn one off.
 */
export function loadFrameworkRegistry(options: GrcSettingsOptions = {}): FrameworkRegistry {
  const env = options.env ?? process.env;
  const org = asRecord(options.orgSettings);
  const layers: FrameworkOverlay[][] = [];
  if (!envFlag(env, "AIDVERSARY_GRC_FRAMEWORKS_DISABLE_DEFAULTS")) {
    layers.push(asFrameworkOverlays(DEFAULT_FRAMEWORKS, "default frameworks"));
  }
  layers.push(...envJsonLayers(env, "AIDVERSARY_GRC_FRAMEWORKS", asFrameworkOverlays));
  if (org?.grcFrameworks != null) layers.push(asFrameworkOverlays(org.grcFrameworks, "org.settings.grcFrameworks"));

  const merged = new Map<string, Framework>();
  const disabled = new Set([...idList(env.AIDVERSARY_GRC_DISABLED_FRAMEWORKS), ...idList(org?.grcDisabledFrameworks)]);
  for (const layer of layers) {
    for (const overlay of layer) {
      merged.set(overlay.id, applyOverlay(merged.get(overlay.id), overlay));
      if (overlay.enabled === false) disabled.add(overlay.id);
      if (overlay.enabled === true) disabled.delete(overlay.id);
    }
  }
  return createRegistry([...merged.values()].filter((framework) => !disabled.has(framework.id)));
}

export function frameworkSummary(framework: Framework) {
  const { controls, ...rest } = framework;
  return { ...rest, controlCount: controls.length };
}
