import { hostedKeyEnvMap, loadProviderCatalog, providerSpec } from "./catalog";

/** Hosted/P5 names that are OpenAI-compatible once a base URL + key env is set. */
export const COMPATIBLE_EXTRAS = ["azure-openai", "mistral", "groq", "xai", "openrouter"] as const;

/** Env var names expected by adapters. Values must never be logged or returned from status APIs. */
export const HOSTED_KEY_ENV: Record<string, string> = hostedKeyEnvMap();

export function openAiStyleBase(providerId: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const spec = providerSpec(providerId, loadProviderCatalog(env));
  if (!spec || spec.protocol !== "openai-chat") return undefined;
  return spec.baseUrl;
}

/** Provider ids whose matching env var is non-empty. Never returns secret values. */
export function configuredHostedProviders(env: NodeJS.ProcessEnv = process.env): string[] {
  const catalog = loadProviderCatalog(env);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const spec of Object.values(catalog)) {
    if (!spec.keyEnv || !env[spec.keyEnv]?.trim()) continue;
    const id = spec.id === "google" ? "gemini" : spec.id;
    if (seen.has(id) || seen.has(spec.keyEnv)) continue;
    seen.add(id);
    seen.add(spec.keyEnv);
    out.push(id);
  }
  return out;
}

export function hostedKeyEnv(providerId: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return providerSpec(providerId, loadProviderCatalog(env))?.keyEnv ?? HOSTED_KEY_ENV[providerId];
}
