import { createHash } from "node:crypto";
import type { ModelProfileRef } from "@aidversary/schema";
import { buildAdapterRequest, extractPlainText, normalizeProviderResponse } from "./adapters";
import {
  hostedProviderIds,
  loadProviderCatalog,
  providerSpec,
  type ProviderSpec,
} from "./catalog";
import { runCliCompletion } from "./cli";
import { COMPATIBLE_EXTRAS, openAiStyleBase } from "./keys";
import { applySecret, applySecretHeaders, credentialConfigured, resolveProviderSecret } from "./secrets";
import {
  compileCompletion,
  hasStructuredFeatures,
  readOpenAiCompletion,
  type GatewayCompletionOptions,
  type GatewayStructuredOutput,
  type GatewayToolCall,
} from "./structured";
export type {
  GatewayCompletionOptions, GatewayResponseSchema, GatewayStructuredOutput,
  GatewayTool, GatewayToolCall, GatewayToolChoice, JsonObject, JsonSchema, JsonValue,
} from "./structured";
export {
  COMPATIBLE_EXTRAS,
  configuredHostedProviders,
  HOSTED_KEY_ENV,
  hostedKeyEnv,
} from "./keys";
export {
  detectModelFamily,
  fetchHostedModelIds,
  KEY_GATED_PROVIDERS,
  LOCKED_PROVIDER_HINT,
  MISSION_FORM_PROVIDERS,
  providerKeyPresence,
  resolveLocalModelDirs,
  scanLocalModels,
  toInventoryModelsFromApi,
  toInventoryModelsFromOllama,
  type InventoryModel,
  type MissionFormProviderId,
  type ProviderInventoryEntry,
  type ProviderInventoryResult,
} from "./inventory";
export {
  interpolate,
  loadProviderCatalog,
  missionFormProviderIds,
  providerSpec,
  requestBaseUrl,
  resolveRegion,
  type ProviderSpec,
} from "./catalog";
export { credentialConfigured, resolveProviderSecret } from "./secrets";
export { cliAvailable } from "./cli";

const HOSTED = hostedProviderIds();
void COMPATIBLE_EXTRAS;

export type GatewayProfile = ModelProfileRef;
export type ModelResolutionMode = "substitute" | "strict";

export function modelResolutionForTarget(lab: boolean, override?: ModelResolutionMode): ModelResolutionMode {
  return override ?? (lab ? "substitute" : "strict");
}

export type GatewayCall = {
  missionId: string;
  profileName: "red" | "validator" | "blue" | "fix_eval";
  profile: GatewayProfile;
  counterpart?: GatewayProfile;
  airGap: boolean;
  prompt: string;
  maxModelUsd: number;
  spentUsd: number;
  options?: GatewayCompletionOptions;
};

export type GatewayMeter = {
  missionId: string;
  profile: string;
  providerId: string;
  model: string;
  promptHash: string;
  inputTokens: number;
  outputTokens: number;
  usd: number;
};

export type GatewayResult = {
  text: string;
  meter: GatewayMeter;
  mode: "live" | "stub";
  toolCalls?: GatewayToolCall[];
  structuredOutput?: GatewayStructuredOutput;
};

export type GatewayFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; text: string }>;

export type GatewayDeps = {
  fetch: GatewayFetch;
  compatibleBase?: string;
  /** When true, return the local stub instead of calling upstream (default for missing hosted keys). */
  preferStub?: boolean;
  env?: NodeJS.ProcessEnv;
  catalog?: Record<string, ProviderSpec>;
  /** Optional in-memory secrets keyed by provider id. Values are never returned. */
  secrets?: Record<string, string | undefined>;
  /** Substitute placeholders with resolved secrets before the fetch hop. */
  applySecrets?: boolean;
};

const SECRET = /sk-[A-Za-z0-9_-]{8,}|__([A-Z][A-Z0-9_]*)__|\{\{[^{}]+\}\}/g;

export function scrub(text: string): string {
  return text.replace(SECRET, "[redacted]");
}

export function promptHash(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex");
}

export class GatewayError extends Error {
  constructor(readonly code:
    | "PROFILE_COLLISION" | "AIR_GAP" | "BUDGET_EXCEEDED" | "UPSTREAM" | "PROVIDER_UNCONFIGURED"
    | "UNSUPPORTED_COMPLETION_OPTIONS" | "INVALID_COMPLETION_OPTIONS" | "INVALID_RESPONSE" | "MODEL_UNAVAILABLE",
    readonly status?: number,
  ) {
    super(code);
  }
}

/** Ollama server root without a trailing slash or `/v1` suffix. */
export function ollamaRoot(url: string): string {
  return url.replace(/\/$/, "").replace(/\/v1$/, "");
}

export function isOllamaProvider(providerId: string): boolean {
  return providerId === "ollama" || providerId === "openai-compatible" || providerId === "local";
}

export function isHostedProvider(providerId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const spec = providerSpec(providerId, loadProviderCatalog(env));
  return spec ? spec.hosted : HOSTED.has(providerId);
}

function catalogFor(deps?: { env?: NodeJS.ProcessEnv; catalog?: Record<string, ProviderSpec> }): Record<string, ProviderSpec> {
  return deps?.catalog ?? loadProviderCatalog(deps?.env ?? process.env);
}

export function adapterRequest(
  profile: GatewayProfile,
  prompt: string,
  compatibleBase?: string,
  options?: GatewayCompletionOptions,
  extras?: { env?: NodeJS.ProcessEnv; catalog?: Record<string, ProviderSpec> },
): { url: string; placeholder: string; body: string; headers: Record<string, string> } {
  const catalog = catalogFor(extras);
  try {
    const request = buildAdapterRequest(profile, prompt, options, {
      catalog,
      env: extras?.env ?? process.env,
      compatibleBase,
    });
    return { url: request.url, placeholder: request.placeholder, body: request.body, headers: request.headers };
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "PROVIDER_UNCONFIGURED") {
      throw new GatewayError("PROVIDER_UNCONFIGURED");
    }
    throw error;
  }
}

function meterFor(call: GatewayCall, text: string, usd: number): GatewayMeter {
  return {
    missionId: call.missionId,
    profile: call.profileName,
    providerId: call.profile.providerId,
    model: call.profile.model,
    promptHash: promptHash(call.prompt),
    inputTokens: Math.ceil(call.prompt.length / 4),
    outputTokens: Math.ceil(text.length / 4),
    usd,
  };
}

/** Deterministic lab stub when no upstream is wired — never invents exploit steps. */
export function stubComplete(call: GatewayCall): GatewayResult {
  if (hasStructuredFeatures(call.options)) throw new GatewayError("PROVIDER_UNCONFIGURED");
  const text = scrub(`stub:${call.profileName}:${call.profile.providerId}:${call.profile.model}:lab-observation-ok`);
  return { text, mode: "stub", meter: meterFor(call, text, 0) };
}

function usdFor(providerId: string): number {
  return isOllamaProvider(providerId) ? 0 : 0.01;
}

async function invokeUpstream(
  call: GatewayCall,
  deps: GatewayDeps,
  catalog: Record<string, ProviderSpec>,
): Promise<{ status: number; text: string; protocol: ProviderSpec["protocol"] }> {
  const env = deps.env ?? process.env;
  const spec = providerSpec(call.profile.providerId, catalog);
  if (!spec) throw new GatewayError("PROVIDER_UNCONFIGURED");
  if (spec.protocol === "claude-cli") {
    const response = await runCliCompletion(spec, call.prompt, call.profile.model, env);
    return { ...response, protocol: spec.protocol };
  }
  let request: ReturnType<typeof buildAdapterRequest>;
  try {
    request = buildAdapterRequest(call.profile, call.prompt, call.options, {
      catalog,
      env,
      compatibleBase: deps.compatibleBase,
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "PROVIDER_UNCONFIGURED") {
      throw new GatewayError("PROVIDER_UNCONFIGURED");
    }
    throw error;
  }
  const secret = deps.applySecrets ? resolveProviderSecret(call.profile.providerId, env, deps.secrets, catalog) : undefined;
  const response = await deps.fetch(applySecret(request.url, request.placeholder, secret), {
    method: "POST",
    headers: applySecretHeaders(request.headers, request.placeholder, secret),
    body: applySecret(request.body, request.placeholder, secret),
  });
  return { ...response, protocol: request.protocol };
}

export async function complete(call: GatewayCall, deps: GatewayDeps): Promise<GatewayResult> {
  if (call.counterpart && call.profile.providerId === call.counterpart.providerId && call.profile.model === call.counterpart.model) {
    throw new GatewayError("PROFILE_COLLISION");
  }
  const env = deps.env ?? process.env;
  const catalog = catalogFor(deps);
  if (call.airGap && isHostedProvider(call.profile.providerId, env)) throw new GatewayError("AIR_GAP");
  const usd = usdFor(call.profile.providerId);
  if (call.spentUsd + usd > call.maxModelUsd) throw new GatewayError("BUDGET_EXCEEDED");
  if (deps.preferStub) return stubComplete(call);
  let compiled: ReturnType<typeof compileCompletion> | undefined;
  if (call.options) {
    try {
      compiled = compileCompletion(call.options);
    } catch {
      throw new GatewayError("INVALID_COMPLETION_OPTIONS");
    }
  }
  let response: { status: number; text: string; protocol: ProviderSpec["protocol"] };
  try {
    response = await invokeUpstream(call, deps, catalog);
  } catch (error) {
    if (error instanceof GatewayError && error.code === "PROVIDER_UNCONFIGURED") return stubComplete(call);
    throw error;
  }
  if (response.status < 200 || response.status >= 300) throw new GatewayError("UPSTREAM", response.status);
  const normalized = normalizeProviderResponse(response.protocol, response.text);
  if (compiled && hasStructuredFeatures(call.options)) {
    let output: ReturnType<typeof readOpenAiCompletion>;
    try {
      output = readOpenAiCompletion(normalized, compiled, scrub);
    } catch {
      throw new GatewayError("INVALID_RESPONSE");
    }
    const { inputTokens, outputTokens, ...result } = output;
    const meter = meterFor(call, output.text, usd);
    return {
      ...result,
      mode: "live",
      meter: { ...meter, inputTokens: inputTokens ?? meter.inputTokens, outputTokens: outputTokens ?? meter.outputTokens },
    };
  }
  const text = scrub(extractPlainText(normalized));
  return { text, mode: "live", meter: meterFor(call, text, usd) };
}

/**
 * Optional operator preference order per slot, e.g. AIDVERSARY_MODEL_HINTS_RED="my-red,other-red".
 * Empty by default: the gateway never assumes particular model names.
 */
export function slotModelHints(
  slot: GatewayCall["profileName"],
  env: Record<string, string | undefined> = process.env,
): string[] {
  const raw = env[`AIDVERSARY_MODEL_HINTS_${slot.toUpperCase()}`] ?? "";
  return raw
    .split(",")
    .map((hint) => hint.trim())
    .filter(Boolean);
}

/** List local Ollama tags. Never invents hosted models. */
export async function listOllamaModels(
  ollamaBase: string,
  fetchImpl: (url: string) => Promise<{ status: number; text: string }> = async (url) => {
    const response = await fetch(url);
    return { status: response.status, text: await response.text() };
  },
): Promise<string[]> {
  try {
    const response = await fetchImpl(`${ollamaRoot(ollamaBase)}/api/tags`);
    if (response.status >= 400) return [];
    const parsed = JSON.parse(response.text) as { models?: Array<{ name?: string; model?: string }> };
    return [...new Set((parsed.models ?? []).map((row) => row.name ?? row.model).filter((name): name is string => Boolean(name)))];
  } catch {
    return [];
  }
}

/**
 * Map a requested Ollama model onto one that is actually installed.
 * Prefers an exact match, then operator slot hints (AIDVERSARY_MODEL_HINTS_<SLOT>), then the first available tag.
 */
export function resolveOllamaModel(
  requested: string | undefined,
  available: string[],
  slot: GatewayCall["profileName"] = "red",
  avoid?: string,
): { model: string; resolvedFrom: string | null; available: boolean } {
  const tags = available.filter(Boolean);
  const pick = (name: string | undefined) => {
    if (!name?.trim()) return undefined;
    if (avoid && name === avoid) return undefined;
    if (tags.includes(name)) return name;
    const tagged = tags.find((tag) => tag !== avoid && (tag.startsWith(`${name}:`) || tag.split(":")[0] === name));
    return tagged;
  };
  const exact = pick(requested);
  if (exact) return { model: exact, resolvedFrom: requested && exact !== requested ? requested : null, available: true };
  const hints = slotModelHints(slot);
  for (const hint of hints) {
    const hit = pick(hint);
    if (hit) return { model: hit, resolvedFrom: requested ?? null, available: tags.length > 0 };
  }
  const first = tags.find((tag) => tag !== avoid);
  if (first) return { model: first, resolvedFrom: requested ?? null, available: true };
  return { model: requested?.trim() || hints[0] || "", resolvedFrom: requested ?? null, available: false };
}

/**
 * True when the model that will run is a different model than requested.
 * A bare name resolving to its own tagged install ("name" -> "name:latest") is not a substitution.
 */
export function isModelSubstitution(resolvedFrom: string | null | undefined, model: string): boolean {
  if (!resolvedFrom) return false;
  if (resolvedFrom === model) return false;
  return modelHasTag(resolvedFrom) || !model.startsWith(`${resolvedFrom}:`);
}

function modelHasTag(model: string): boolean {
  return model.slice(model.lastIndexOf("/") + 1).includes(":");
}

export function resolveOllamaProfile(
  profile: GatewayProfile | undefined,
  available: string[],
  slot: GatewayCall["profileName"],
  avoidModel?: string,
  mode: ModelResolutionMode = "substitute",
): { profile: GatewayProfile; resolvedFrom: string | null; available: boolean } {
  if (mode === "strict") {
    const requested = profile?.model ?? "";
    const base = profile ?? { providerId: "ollama", model: requested };
    const tag = [requested, ...(!modelHasTag(requested) ? [`${requested}:latest`] : [])]
      .find((candidate) => candidate !== avoidModel && available.includes(candidate));
    if (!profile || !isOllamaProvider(profile.providerId) || !requested.trim() || !tag) {
      return { profile: base, resolvedFrom: null, available: false };
    }
    return { profile: { ...profile, model: tag }, resolvedFrom: tag === requested ? null : requested, available: true };
  }
  const base: GatewayProfile = {
    providerId: profile?.providerId && isOllamaProvider(profile.providerId) ? profile.providerId : "ollama",
    model: profile?.model ?? "",
  };
  if (profile && isHostedProvider(profile.providerId)) {
    const resolved = resolveOllamaModel(undefined, available, slot, avoidModel);
    return { profile: { providerId: "ollama", model: resolved.model }, resolvedFrom: `${profile.providerId}/${profile.model}`, available: resolved.available };
  }
  const resolved = resolveOllamaModel(base.model, available, slot, avoidModel);
  return { profile: { providerId: "ollama", model: resolved.model }, resolvedFrom: resolved.resolvedFrom, available: resolved.available };
}

/** Keep a hosted profile when credentials exist; otherwise fall back to local resolution. */
export function resolveMissionProfile(
  profile: GatewayProfile | undefined,
  available: string[],
  slot: GatewayCall["profileName"],
  avoidModel: string | undefined,
  mode: ModelResolutionMode,
  hostedReady: (providerId: string) => boolean,
): { profile: GatewayProfile; resolvedFrom: string | null; available: boolean } {
  if (profile && isHostedProvider(profile.providerId) && hostedReady(profile.providerId) && profile.model.trim()) {
    return { profile, resolvedFrom: null, available: true };
  }
  if (profile && isHostedProvider(profile.providerId) && mode === "strict") {
    return { profile, resolvedFrom: null, available: false };
  }
  return resolveOllamaProfile(profile, available, slot, avoidModel, mode);
}

function defaultOllamaBase(env: NodeJS.ProcessEnv, compatibleBase?: string): string {
  if (compatibleBase?.trim()) return compatibleBase;
  const spec = providerSpec("ollama", loadProviderCatalog(env));
  return spec?.baseUrl ?? "";
}

/** Prefer a live hosted or Ollama-compatible path; resolve missing tags, then fall back to stub. */
export async function completeWithOllamaFallback(
  call: GatewayCall,
  deps: GatewayDeps & {
    ollamaModels?: string[];
    modelResolution?: ModelResolutionMode;
  },
): Promise<GatewayResult> {
  const env = deps.env ?? process.env;
  const catalog = catalogFor(deps);
  const compatibleBase = defaultOllamaBase(env, deps.compatibleBase);
  const hosted = isHostedProvider(call.profile.providerId, env);
  if (hosted) {
    if (call.airGap) throw new GatewayError("AIR_GAP");
    const ready = credentialConfigured(call.profile.providerId, env, deps.secrets, catalog);
    if (ready) {
      return complete(call, { ...deps, env, catalog, applySecrets: deps.applySecrets ?? true });
    }
    if (deps.modelResolution === "strict" || hasStructuredFeatures(call.options)) {
      throw new GatewayError("PROVIDER_UNCONFIGURED");
    }
    return complete(call, { ...deps, env, catalog, preferStub: true });
  }
  if (deps.modelResolution === "strict") {
    const available = deps.ollamaModels ?? await listOllamaModels(compatibleBase);
    const counterpart = resolveOllamaProfile(call.counterpart, available, call.profileName, undefined, "strict");
    const avoid = counterpart.available ? counterpart.profile.model : undefined;
    const resolved = resolveOllamaProfile(call.profile, available, call.profileName, avoid, "strict");
    if (!resolved.available) throw new GatewayError("MODEL_UNAVAILABLE");
    return complete({ ...call, profile: resolved.profile }, { ...deps, env, catalog, compatibleBase });
  }
  if (hasStructuredFeatures(call.options)) return complete(call, { ...deps, env, catalog, compatibleBase });
  let profile = call.profile;
  try {
    const available = deps.ollamaModels ?? (await listOllamaModels(compatibleBase));
    const resolved = resolveOllamaProfile(call.profile, available, call.profileName, call.counterpart?.model);
    profile = resolved.profile;
  } catch {
    /* keep requested profile */
  }
  try {
    return await complete({ ...call, profile }, { ...deps, env, catalog, compatibleBase });
  } catch (error) {
    if (error instanceof GatewayError && (error.code === "UPSTREAM" || error.code === "PROVIDER_UNCONFIGURED")) {
      return stubComplete({ ...call, profile });
    }
    throw error;
  }
}

export { openAiStyleBase };
