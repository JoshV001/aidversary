import { readdirSync, statSync, existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { loadProviderCatalog, missionFormProviderIds, providerSpec, keyGatedProviderIds, requestBaseUrl } from "./catalog";
import { cliAvailable } from "./cli";
import { HOSTED_KEY_ENV, openAiStyleBase } from "./keys";
import { credentialConfigured } from "./secrets";

/** Mission-form provider ids (console chips). Driven by the provider catalog. */
export const MISSION_FORM_PROVIDERS = missionFormProviderIds();

export type MissionFormProviderId = string;

/** Providers that require an API key (env or org secret store) before selection. */
export const KEY_GATED_PROVIDERS = keyGatedProviderIds();

export const LOCKED_PROVIDER_HINT = "Not available, please provide API key";

export type InventoryModel = {
  id: string;
  family: string;
  source: "api" | "ollama" | "local-gguf" | "local-hf";
  label?: string;
  path?: string;
};

export type ProviderInventoryEntry = {
  id: string;
  available: boolean;
  lockedReason?: string;
  keySource?: "env" | "org" | null;
  models: InventoryModel[];
  detail?: string;
};

export type ProviderInventoryResult = {
  providers: ProviderInventoryEntry[];
  localDirs: string[];
  checkedAt: string;
};

const FAMILY_PATTERNS: Array<{ family: string; re: RegExp }> = [
  { family: "qwen", re: /qwen/i },
  { family: "llama", re: /\bllama\b|codellama/i },
  { family: "mistral", re: /mistral|mixtral/i },
  { family: "gemma", re: /gemma/i },
  { family: "phi", re: /\bphi[-_]?\d/i },
  { family: "deepseek", re: /deepseek/i },
  { family: "rwkv", re: /rwkv/i },
  { family: "smollm", re: /smollm/i },
  { family: "yi", re: /\byi[-_]?\d/i },
  { family: "command", re: /command[-_]?r/i },
  { family: "gpt", re: /\bgpt[-_]?\d|o[1-9]\b/i },
  { family: "claude", re: /claude/i },
  { family: "gemini", re: /gemini/i },
];

export function detectModelFamily(name: string): string {
  for (const row of FAMILY_PATTERNS) {
    if (row.re.test(name)) return row.family;
  }
  return "generic";
}

/**
 * Local model roots from config only when set.
 * Prefer `AIDVERSARY_LOCAL_MODEL_DIRS` (hosted/cloud), then `LOCAL_MODELS_DIRS`.
 * When neither is set, use portable defaults: container `/models` and
 * `${HOME}/.local/share/aidversary/models` (overridable; ignored when HOME is unset).
 * Callers can also pass explicit dirs (org setting) via `scanLocalModels(dirs)`.
 */
export function resolveLocalModelDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = (env.AIDVERSARY_LOCAL_MODEL_DIRS ?? env.LOCAL_MODELS_DIRS ?? "")
    .split(/[:;,]/)
    .map((item) => item.trim())
    .filter(Boolean);
  // Lab-only fallbacks when no env/org roots are configured. Hosted deploys should set AIDVERSARY_LOCAL_MODEL_DIRS.
  const home = (env.HOME ?? env.USERPROFILE ?? "").trim();
  const labDefaults =
    configured.length > 0
      ? []
      : [
          "/models",
          // Optional workstation path when HOME is set; ignored when missing.
          ...(home ? [`${home}/.local/share/aidversary/models`] : []),
        ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of [...configured, ...labDefaults]) {
    const abs = resolve(dir);
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
  }
  return out;
}

function safeStat(path: string) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

function walkFiles(root: string, depth: number, out: string[]) {
  if (depth < 0) return;
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name === ".cache" || name === ".git" || name === "node_modules") continue;
    const full = join(root, name);
    const st = safeStat(full);
    if (!st) continue;
    if (st.isDirectory()) walkFiles(full, depth - 1, out);
    else if (st.isFile()) out.push(full);
  }
}

function isHfDir(dir: string): boolean {
  return existsSync(join(dir, "config.json"));
}

/** Scan GGUF files and HF-style folders under known model roots. */
export function scanLocalModels(dirs: string[] = resolveLocalModelDirs()): InventoryModel[] {
  const byId = new Map<string, InventoryModel>();
  for (const root of dirs) {
    const st = safeStat(root);
    if (!st?.isDirectory()) continue;
    const files: string[] = [];
    walkFiles(root, 3, files);
    for (const file of files) {
      if (!file.toLowerCase().endsWith(".gguf")) continue;
      const id = basename(file).replace(/\.gguf$/i, "");
      if (byId.has(id)) continue;
      byId.set(id, {
        id,
        family: detectModelFamily(id),
        source: "local-gguf",
        label: id,
        path: file,
      });
    }
    let children: string[];
    try {
      children = readdirSync(root);
    } catch {
      continue;
    }
    for (const name of children) {
      const full = join(root, name);
      const child = safeStat(full);
      if (!child?.isDirectory()) continue;
      if (!isHfDir(full)) continue;
      // Prefer GGUF sibling already indexed; still expose HF folder id.
      if (byId.has(name)) continue;
      const hasWeights = (() => {
        try {
          return readdirSync(full).some((item) => /\.(safetensors|bin|gguf)$/i.test(item));
        } catch {
          return false;
        }
      })();
      if (!hasWeights) continue;
      byId.set(name, {
        id: name,
        family: detectModelFamily(name),
        source: "local-hf",
        label: name,
        path: full,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export type KeyPresence = { configured: boolean; source: "env" | "org" | null; envName?: string };

/** Presence-only key check. Never returns secret values. */
export function providerKeyPresence(
  providerId: string,
  env: NodeJS.ProcessEnv = process.env,
  orgProviderIds: Iterable<string> = [],
): KeyPresence {
  const catalog = loadProviderCatalog(env);
  const spec = providerSpec(providerId, catalog);
  const id = spec?.id ?? providerId;
  const envName = spec?.keyEnv ?? HOSTED_KEY_ENV[id] ?? HOSTED_KEY_ENV[providerId];
  if (spec?.protocol === "claude-cli") {
    return { configured: cliAvailable(spec, env), source: cliAvailable(spec, env) ? "env" : null, envName };
  }
  if (envName && env[envName]?.trim()) {
    return { configured: true, source: "env", envName };
  }
  if (credentialConfigured(providerId, env, {}, catalog) && envName) {
    return { configured: true, source: "env", envName };
  }
  const aliases = new Set([id, providerId, ...(spec?.aliases ?? [])]);
  const orgSet = new Set([...orgProviderIds]);
  if ([...aliases].some((alias) => orgSet.has(alias))) {
    return { configured: true, source: "org", envName };
  }
  return { configured: false, source: null, envName };
}

type FetchImpl = (url: string, init?: { method?: string; headers?: Record<string, string> }) => Promise<{
  status: number;
  text: string;
}>;

const defaultFetch: FetchImpl = async (url, init) => {
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers: init?.headers,
    signal: AbortSignal.timeout(8_000),
  });
  return { status: response.status, text: await response.text() };
};

function asModels(ids: string[], source: InventoryModel["source"] = "api"): InventoryModel[] {
  return [...new Set(ids.filter(Boolean))]
    .sort((a, b) => a.localeCompare(b))
    .map((id) => ({ id, family: detectModelFamily(id), source, label: id }));
}

async function listDataIds(fetchImpl: FetchImpl, url: string, headers: Record<string, string>): Promise<{ models: string[]; detail?: string }> {
  const response = await fetchImpl(url, { headers });
  if (response.status >= 400) return { models: [], detail: `models HTTP ${response.status}` };
  const parsed = JSON.parse(response.text) as { data?: Array<{ id?: string }> };
  return { models: (parsed.data ?? []).map((row) => row.id).filter((name): name is string => Boolean(name)) };
}

/** Best-effort official / compatible model list APIs. Returns [] on failure. */
export async function fetchHostedModelIds(
  providerId: string,
  apiKey: string,
  opts: {
    compatibleBase?: string;
    fetchImpl?: FetchImpl;
  } = {},
): Promise<{ models: string[]; detail?: string }> {
  const fetchImpl = opts.fetchImpl ?? defaultFetch;
  const catalog = loadProviderCatalog();
  const spec = providerSpec(providerId, catalog);
  if (!spec) return { models: [], detail: "No list API for provider." };
  try {
    if (spec.protocol === "claude-cli") {
      return { models: [], detail: "Claude Code lists models from the local CLI session, not a hosted inventory call." };
    }
    if (spec.protocol === "gemini-generate") {
      const base = requestBaseUrl(spec, opts.compatibleBase)?.replace(/\/$/, "");
      if (!base || !spec.modelsPath) return { models: [], detail: "No list API for provider." };
      const response = await fetchImpl(`${base}${spec.modelsPath}`, { headers: { "x-goog-api-key": apiKey } });
      if (response.status >= 400) return { models: [], detail: `models HTTP ${response.status}` };
      const parsed = JSON.parse(response.text) as { models?: Array<{ name?: string }> };
      const models = (parsed.models ?? [])
        .map((row) => row.name?.replace(/^models\//, ""))
        .filter((name): name is string => Boolean(name));
      return { models };
    }
    if (spec.protocol === "anthropic-messages") {
      const base = requestBaseUrl(spec, opts.compatibleBase)?.replace(/\/$/, "");
      if (!base || !spec.modelsPath) return { models: [], detail: "No list API for provider." };
      return await listDataIds(fetchImpl, `${base}${spec.modelsPath}`, {
        "x-api-key": apiKey,
        ...(spec.extraHeaders ?? {}),
      });
    }
    const bearer = { authorization: `Bearer ${apiKey}` };
    const base = (requestBaseUrl(spec, opts.compatibleBase) ?? openAiStyleBase(spec.id))?.replace(/\/$/, "");
    if (base && spec.modelsPath) return await listDataIds(fetchImpl, `${base}${spec.modelsPath.startsWith("/") ? spec.modelsPath : `/${spec.modelsPath}`}`, bearer);
    if (base) return await listDataIds(fetchImpl, `${base}/models`, bearer);
    return { models: [], detail: "No list API for provider." };
  } catch (error) {
    return { models: [], detail: error instanceof Error ? error.message : "models fetch failed" };
  }
}

export function toInventoryModelsFromOllama(tags: string[]): InventoryModel[] {
  return asModels(tags, "ollama");
}

export function toInventoryModelsFromApi(ids: string[]): InventoryModel[] {
  return asModels(ids, "api");
}
