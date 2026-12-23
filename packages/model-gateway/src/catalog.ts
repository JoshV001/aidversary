import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import defaultProviders from "./defaults/providers.json";

export type ProviderProtocol =
  | "openai-chat"
  | "anthropic-messages"
  | "gemini-generate"
  | "bedrock-invoke"
  | "vertex-generate"
  | "claude-cli";

export type ProviderAuth = "bearer" | "x-api-key" | "x-goog-api-key" | "none";

export type ProviderSpec = {
  id: string;
  protocol: ProviderProtocol;
  hosted: boolean;
  missionForm: boolean;
  requiresKey: boolean;
  keyEnv?: string;
  placeholder?: string;
  aliases?: string[];
  baseUrl?: string;
  baseUrlEnv?: string[];
  baseUrlAppend?: string;
  /** When true, a caller-supplied compatible base (Ollama / custom /v1) may override catalog baseUrl. */
  callerBase?: boolean;
  baseUrlTemplate?: string;
  chatPath?: string;
  modelsPath?: string;
  auth: ProviderAuth;
  extraHeaders?: Record<string, string>;
  host?: string;
  hostTemplate?: string;
  port?: number;
  regionEnv?: string[];
  projectEnv?: string[];
  projectPlaceholder?: string;
  defaultRegion?: string;
  defaultMaxOutputTokens?: number;
  anthropicVersion?: string;
  cliBin?: string;
  cliBinEnv?: string;
  cliTimeoutMs?: number;
  cliArgs?: string[];
  cliDisallowedTools?: string[];
};

type RawSpec = Omit<ProviderSpec, "id" | "missionForm" | "requiresKey" | "hosted" | "auth" | "protocol"> & {
  protocol?: ProviderProtocol;
  hosted?: boolean;
  missionForm?: boolean;
  requiresKey?: boolean;
  auth?: ProviderAuth;
};

const PROTOCOLS = new Set<ProviderProtocol>([
  "openai-chat",
  "anthropic-messages",
  "gemini-generate",
  "bedrock-invoke",
  "vertex-generate",
  "claude-cli",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
}

function parseSpec(id: string, raw: unknown): ProviderSpec {
  const row = asRecord(raw);
  if (!row) throw new Error(`provider catalog entry ${id} must be an object`);
  const protocol = row.protocol;
  if (typeof protocol !== "string" || !PROTOCOLS.has(protocol as ProviderProtocol)) {
    throw new Error(`provider catalog entry ${id} has an unknown protocol`);
  }
  const auth = (typeof row.auth === "string" ? row.auth : "bearer") as ProviderAuth;
  return {
    id,
    protocol: protocol as ProviderProtocol,
    hosted: row.hosted !== false,
    missionForm: row.missionForm === true,
    requiresKey: row.requiresKey === true,
    keyEnv: typeof row.keyEnv === "string" ? row.keyEnv : undefined,
    placeholder: typeof row.placeholder === "string" ? row.placeholder : undefined,
    aliases: stringList(row.aliases),
    baseUrl: typeof row.baseUrl === "string" ? row.baseUrl : undefined,
    baseUrlEnv: stringList(row.baseUrlEnv),
    baseUrlAppend: typeof row.baseUrlAppend === "string" ? row.baseUrlAppend : undefined,
    callerBase: row.callerBase === true,
    baseUrlTemplate: typeof row.baseUrlTemplate === "string" ? row.baseUrlTemplate : undefined,
    chatPath: typeof row.chatPath === "string" ? row.chatPath : undefined,
    modelsPath: typeof row.modelsPath === "string" ? row.modelsPath : undefined,
    auth,
    extraHeaders: asRecord(row.extraHeaders)
      ? Object.fromEntries(
          Object.entries(row.extraHeaders as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
        )
      : undefined,
    host: typeof row.host === "string" ? row.host : undefined,
    hostTemplate: typeof row.hostTemplate === "string" ? row.hostTemplate : undefined,
    port: typeof row.port === "number" ? row.port : undefined,
    regionEnv: stringList(row.regionEnv),
    projectEnv: stringList(row.projectEnv),
    projectPlaceholder: typeof row.projectPlaceholder === "string" ? row.projectPlaceholder : undefined,
    defaultRegion: typeof row.defaultRegion === "string" ? row.defaultRegion : undefined,
    defaultMaxOutputTokens: typeof row.defaultMaxOutputTokens === "number" ? row.defaultMaxOutputTokens : undefined,
    anthropicVersion: typeof row.anthropicVersion === "string" ? row.anthropicVersion : undefined,
    cliBin: typeof row.cliBin === "string" ? row.cliBin : undefined,
    cliBinEnv: typeof row.cliBinEnv === "string" ? row.cliBinEnv : undefined,
    cliTimeoutMs: typeof row.cliTimeoutMs === "number" ? row.cliTimeoutMs : undefined,
    cliArgs: stringList(row.cliArgs),
    cliDisallowedTools: stringList(row.cliDisallowedTools),
  };
}

function parseCatalog(raw: unknown, label: string): Record<string, ProviderSpec> {
  const root = asRecord(raw);
  if (!root) throw new Error(`${label} must be an object`);
  const source = asRecord(root.providers) ?? root;
  const out: Record<string, ProviderSpec> = {};
  for (const [id, value] of Object.entries(source)) {
    if (id.startsWith("_")) continue;
    out[id] = parseSpec(id, value);
  }
  return out;
}

function readJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

function envValue(env: NodeJS.ProcessEnv, names: string[] | undefined): string | undefined {
  for (const name of names ?? []) {
    const value = env[name]?.trim();
    if (value) return value;
  }
}

function applyBaseUrlAppend(url: string, append: string | undefined): string {
  const trimmed = url.replace(/\/$/, "");
  if (!append) return trimmed;
  const suffix = append.startsWith("/") ? append : `/${append}`;
  if (trimmed.endsWith(suffix) || trimmed.endsWith("/v1")) return trimmed.endsWith(suffix) ? trimmed : `${trimmed}${suffix === "/v1" ? "" : suffix}`;
  return `${trimmed}${suffix}`;
}

/** Packaged defaults ← file/JSON env ← per-provider base URL env. Never invents a provider id. */
export function loadProviderCatalog(env: NodeJS.ProcessEnv = process.env): Record<string, ProviderSpec> {
  let catalog = parseCatalog(defaultProviders, "default provider catalog");
  const file = env.AIDVERSARY_PROVIDER_CATALOG_FILE?.trim();
  if (file) {
    const abs = resolve(file);
    if (!existsSync(abs)) throw new Error("AIDVERSARY_PROVIDER_CATALOG_FILE is missing");
    catalog = { ...catalog, ...parseCatalog(readJsonFile(abs), "AIDVERSARY_PROVIDER_CATALOG_FILE") };
  }
  const inline = env.AIDVERSARY_PROVIDER_CATALOG_JSON?.trim();
  if (inline) catalog = { ...catalog, ...parseCatalog(JSON.parse(inline) as unknown, "AIDVERSARY_PROVIDER_CATALOG_JSON") };

  for (const spec of Object.values(catalog)) {
    const override = envValue(env, spec.baseUrlEnv);
    if (override) spec.baseUrl = applyBaseUrlAppend(override, spec.baseUrlAppend);
    else if (spec.baseUrl && spec.baseUrlAppend) spec.baseUrl = applyBaseUrlAppend(spec.baseUrl, spec.baseUrlAppend);
  }
  return catalog;
}

export function canonicalProviderId(providerId: string, catalog: Record<string, ProviderSpec> = loadProviderCatalog()): string {
  if (catalog[providerId]) return providerId;
  for (const spec of Object.values(catalog)) {
    if (spec.aliases?.includes(providerId)) return spec.id;
  }
  return providerId;
}

export function providerSpec(
  providerId: string,
  catalog: Record<string, ProviderSpec> = loadProviderCatalog(),
): ProviderSpec | undefined {
  return catalog[providerId] ?? catalog[canonicalProviderId(providerId, catalog)];
}

export function hostedProviderIds(catalog: Record<string, ProviderSpec> = loadProviderCatalog()): Set<string> {
  return new Set(Object.values(catalog).filter((spec) => spec.hosted).map((spec) => spec.id));
}

export function missionFormProviderIds(catalog: Record<string, ProviderSpec> = loadProviderCatalog()): string[] {
  return Object.values(catalog)
    .filter((spec) => spec.missionForm)
    .map((spec) => spec.id);
}

export function keyGatedProviderIds(catalog: Record<string, ProviderSpec> = loadProviderCatalog()): Set<string> {
  const ids = new Set<string>();
  for (const spec of Object.values(catalog)) {
    if (!spec.requiresKey) continue;
    ids.add(spec.id);
    for (const alias of spec.aliases ?? []) ids.add(alias);
  }
  return ids;
}

export function hostedKeyEnvMap(catalog: Record<string, ProviderSpec> = loadProviderCatalog()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const spec of Object.values(catalog)) {
    if (spec.keyEnv) out[spec.id] = spec.keyEnv;
  }
  return out;
}

export function resolveRegion(spec: ProviderSpec, override: string | undefined, env: NodeJS.ProcessEnv): string | undefined {
  return override?.trim() || envValue(env, spec.regionEnv) || spec.defaultRegion;
}

/** Hosted providers keep their catalog/env base. Only callerBase providers accept a runtime compatible URL. */
export function requestBaseUrl(spec: ProviderSpec, compatibleBase?: string): string | undefined {
  if (spec.callerBase) {
    const caller = compatibleBase?.trim();
    if (caller) return caller;
  }
  return spec.baseUrl;
}

export function resolveProject(spec: ProviderSpec, env: NodeJS.ProcessEnv): string | undefined {
  return envValue(env, spec.projectEnv) || spec.projectPlaceholder;
}

export function resolveCliBin(spec: ProviderSpec, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const configured = spec.cliBinEnv ? env[spec.cliBinEnv]?.trim() : undefined;
  return configured || spec.cliBin;
}

export function interpolate(template: string, values: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key: string) => values[key] ?? "");
}
