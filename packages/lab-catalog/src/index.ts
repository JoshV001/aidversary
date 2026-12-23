import { envFlag, envJsonLayers, isTruthy } from "@aidversary/shared";
import { z } from "zod";
import defaultLabTargets from "./defaults/lab-targets.json";
import defaultProviderRoutes from "./defaults/provider-routes.json";

export const labProbeSchema = z.enum(["http", "dns"]);

export const labTargetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  host: z.string().min(1),
  aliases: z.array(z.string().min(1)).default([]),
  ports: z.array(z.number().int().positive()).default([]),
  profile: z.string().min(1).optional(),
  kind: z.string().min(1).optional(),
  probe: labProbeSchema.default("http"),
  url: z.string().min(1).optional(),
  fixtureId: z.string().min(1).optional(),
  groundTruth: z.boolean().default(false),
});

export type LabTarget = z.infer<typeof labTargetSchema>;

export const providerRouteSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().positive(),
});

export type ProviderRoute = z.infer<typeof providerRouteSchema>;

export type ObserveHints = {
  url?: string;
  probe?: "http" | "dns";
  fixtureId?: string;
  groundTruth?: boolean;
  port?: number;
};

export type ObserveDestination = {
  kind?: string;
  value: string;
  host?: string;
  port?: number;
  /** Optional per-asset observe overrides (from asset labels or policy). */
  observe?: ObserveHints;
};

export type ObserveTarget = {
  url: string;
  host: string;
  groundTruth: boolean;
  fixtureId: string;
  probe: "http" | "dns";
  source: "asset" | "catalog" | "generic";
};

function validated<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, raw: unknown, label: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${label} failed validation: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  }
  return parsed.data;
}

const asTargetList = (raw: unknown, label: string): LabTarget[] => validated(z.array(labTargetSchema), raw, label);

const asRouteMap = (raw: unknown, label: string): Record<string, ProviderRoute> =>
  validated(z.record(z.string(), providerRouteSchema), raw, label);

function mergeTargets(layers: LabTarget[][]): LabTarget[] {
  const byKey = new Map<string, LabTarget>();
  for (const layer of layers) {
    for (const target of layer) {
      byKey.set(target.id, target);
      byKey.set(target.host, target);
      for (const alias of target.aliases) byKey.set(alias, target);
    }
  }
  // De-dupe by id while preserving last-write-wins identity.
  const byId = new Map<string, LabTarget>();
  for (const target of byKey.values()) byId.set(target.id, target);
  return [...byId.values()];
}

export type CatalogLoadOptions = {
  env?: NodeJS.ProcessEnv;
  /** Org.settings.labTargets (array) — wins over env file/json when non-empty. */
  orgLabTargets?: unknown;
  /** Extra mission/runtime overlays. */
  overlayTargets?: LabTarget[];
  includeDefaults?: boolean;
};

/**
 * Load lab/observe targets: defaults ← env file/json ← org.settings ← overlays.
 * Set AIDVERSARY_LAB_TARGETS_DISABLE_DEFAULTS=true to skip packaged defaults (cloud BYO).
 */
export function loadLabTargets(options: CatalogLoadOptions = {}): LabTarget[] {
  const env = options.env ?? process.env;
  const includeDefaults = options.includeDefaults ?? !envFlag(env, "AIDVERSARY_LAB_TARGETS_DISABLE_DEFAULTS");
  const layers: LabTarget[][] = [];

  if (includeDefaults) {
    layers.push(asTargetList(defaultLabTargets, "default lab targets"));
  }

  layers.push(...envJsonLayers(env, "AIDVERSARY_LAB_TARGETS", asTargetList));

  if (Array.isArray(options.orgLabTargets) && options.orgLabTargets.length > 0) {
    layers.push(asTargetList(options.orgLabTargets, "org.settings.labTargets"));
  }

  if (options.overlayTargets?.length) {
    layers.push(options.overlayTargets);
  }

  return mergeTargets(layers);
}

export type ProviderRouteLoadOptions = {
  env?: NodeJS.ProcessEnv;
  orgProviderRoutes?: unknown;
  includeDefaults?: boolean;
};

/**
 * Load provider egress routes for scope compile: defaults ← env ← org.settings.providerRoutes.
 */
export function loadProviderRoutes(options: ProviderRouteLoadOptions = {}): Record<string, ProviderRoute> {
  const env = options.env ?? process.env;
  const includeDefaults = options.includeDefaults ?? !envFlag(env, "AIDVERSARY_PROVIDER_ROUTES_DISABLE_DEFAULTS");
  let routes: Record<string, ProviderRoute> = includeDefaults
    ? asRouteMap(defaultProviderRoutes, "default provider routes")
    : {};
  for (const layer of envJsonLayers(env, "AIDVERSARY_PROVIDER_ROUTES", asRouteMap)) routes = { ...routes, ...layer };

  if (options.orgProviderRoutes && typeof options.orgProviderRoutes === "object" && !Array.isArray(options.orgProviderRoutes)) {
    routes = { ...routes, ...asRouteMap(options.orgProviderRoutes, "org.settings.providerRoutes") };
  }

  return routes;
}

function catalogLookup(targets: LabTarget[], host: string): LabTarget | undefined {
  const needle = host.trim().toLowerCase();
  return targets.find(
    (target) =>
      target.host.toLowerCase() === needle ||
      target.id.toLowerCase() === needle ||
      target.aliases.some((alias) => alias.toLowerCase() === needle),
  );
}

function defaultUrlFor(host: string, probe: "http" | "dns", ports: number[], explicit?: string): string {
  if (explicit?.trim()) return explicit.trim();
  if (probe === "dns") {
    const port = ports[0] ?? 389;
    return `ldap://${host}:${port}/`;
  }
  const port = ports[0];
  if (port && port !== 80 && port !== 443) return `http://${host}:${port}/`;
  return `http://${host}/`;
}

/**
 * Resolve an observe target from mission destinations + catalog + optional asset hints.
 * Unknown hosts get a generic HTTP probe; ground-truth only if catalog/asset says so
 * (or AIDVERSARY_OBSERVE_VALIDATE_UNKNOWN=true).
 */
export function resolveObserveTarget(
  destinations: ObserveDestination[],
  options: {
    targets?: LabTarget[];
    env?: NodeJS.ProcessEnv;
    validateUnknown?: boolean;
  } = {},
): ObserveTarget {
  const env = options.env ?? process.env;
  const targets = options.targets ?? loadLabTargets({ env });
  const validateUnknown = options.validateUnknown ?? envFlag(env, "AIDVERSARY_OBSERVE_VALIDATE_UNKNOWN");
  const first = destinations[0];
  if (!first) {
    throw new Error("observe requires at least one destination");
  }

  const hints = first.observe ?? {};
  const isUrlAsset = first.kind === "url" || /^https?:\/\//i.test(first.value);

  if (isUrlAsset) {
    const url = hints.url?.trim() || first.value;
    const host = new URL(url).hostname;
    const known = catalogLookup(targets, host);
    const probe = hints.probe ?? known?.probe ?? "http";
    const groundTruth = hints.groundTruth ?? known?.groundTruth ?? validateUnknown;
    const fixtureId = hints.fixtureId?.trim() || known?.fixtureId || host;
    return {
      url,
      host,
      probe,
      groundTruth,
      fixtureId,
      source: hints.url || hints.fixtureId || hints.groundTruth != null || hints.probe ? "asset" : known ? "catalog" : "generic",
    };
  }

  const host = (first.host ?? first.value).trim();
  const known = catalogLookup(targets, host);
  if (hints.url || hints.probe || hints.fixtureId || hints.groundTruth != null || hints.port) {
    const probe = hints.probe ?? known?.probe ?? "http";
    const ports = hints.port ? [hints.port] : known?.ports ?? (first.port ? [first.port] : []);
    return {
      host: known?.host ?? host,
      probe,
      url: defaultUrlFor(known?.host ?? host, probe, ports, hints.url),
      groundTruth: hints.groundTruth ?? known?.groundTruth ?? validateUnknown,
      fixtureId: hints.fixtureId?.trim() || known?.fixtureId || host,
      source: "asset",
    };
  }

  if (known) {
    return {
      host: known.host,
      probe: known.probe,
      url: defaultUrlFor(known.host, known.probe, known.ports, known.url),
      groundTruth: known.groundTruth,
      fixtureId: known.fixtureId ?? known.id,
      source: "catalog",
    };
  }

  const ports = first.port ? [first.port] : [];
  return {
    host,
    probe: "http",
    url: defaultUrlFor(host, "http", ports),
    groundTruth: validateUnknown,
    fixtureId: host,
    source: "generic",
  };
}

/** Parse observe hints from asset labels (string map). */
export function observeHintsFromLabels(labels: Record<string, string> | undefined | null): ObserveHints | undefined {
  if (!labels) return undefined;
  const probeRaw = labels.probe ?? labels["observe.probe"];
  const groundRaw = labels.groundTruth ?? labels["observe.groundTruth"];
  const portRaw = labels.port ?? labels["observe.port"];
  const hints: ObserveHints = {
    url: labels.url ?? labels["observe.url"],
    fixtureId: labels.fixtureId ?? labels["observe.fixtureId"],
  };
  if (probeRaw === "http" || probeRaw === "dns") hints.probe = probeRaw;
  if (groundRaw != null) hints.groundTruth = isTruthy(String(groundRaw));
  if (portRaw && /^\d+$/.test(portRaw)) hints.port = Number(portRaw);
  if (!hints.url && !hints.fixtureId && !hints.probe && hints.groundTruth == null && hints.port == null) return undefined;
  return hints;
}

export function listLabTargetPublicFields(targets: LabTarget[] = loadLabTargets()) {
  return targets.map((target) => ({
    id: target.id,
    name: target.name ?? target.id,
    host: target.host,
    ports: target.ports,
    profile: target.profile ?? "lab",
    kind: target.kind ?? "service",
  }));
}

export { defaultLabTargets, defaultProviderRoutes };
