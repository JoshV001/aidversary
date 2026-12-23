import { hostedKeyEnvMap, providerSpec, type ProviderSpec } from "./catalog";
import { cliAvailable } from "./cli";

export type SecretLookup = (providerId: string) => string | undefined;

function aliasIds(providerId: string, spec?: ProviderSpec): string[] {
  const ids = new Set<string>([providerId]);
  for (const alias of spec?.aliases ?? []) ids.add(alias);
  if (providerId === "google") ids.add("gemini");
  if (providerId === "gemini") ids.add("google");
  return [...ids];
}

/** Presence-only credential check. Never returns secret values. */
export function credentialConfigured(
  providerId: string,
  env: NodeJS.ProcessEnv = process.env,
  secrets: Record<string, string | undefined> = {},
  catalog?: Record<string, ProviderSpec>,
): boolean {
  const spec = providerSpec(providerId, catalog);
  if (spec?.protocol === "claude-cli") return cliAvailable(spec, env);
  for (const id of aliasIds(providerId, spec)) {
    if (secrets[id]?.trim()) return true;
    const envName = spec?.keyEnv ?? hostedKeyEnvMap(catalog)[id];
    if (envName && env[envName]?.trim()) return true;
  }
  return false;
}

export function resolveProviderSecret(
  providerId: string,
  env: NodeJS.ProcessEnv = process.env,
  secrets: Record<string, string | undefined> = {},
  catalog?: Record<string, ProviderSpec>,
): string | undefined {
  const spec = providerSpec(providerId, catalog);
  for (const id of aliasIds(providerId, spec)) {
    const fromMap = secrets[id]?.trim();
    if (fromMap) return fromMap;
  }
  const envName = spec?.keyEnv ?? hostedKeyEnvMap(catalog)[providerId];
  const fromEnv = envName ? env[envName]?.trim() : undefined;
  return fromEnv || undefined;
}

export function applySecret(text: string, placeholder: string | undefined, secret: string | undefined): string {
  if (!placeholder || !secret) return text;
  return text.split(placeholder).join(secret);
}

export function applySecretHeaders(
  headers: Record<string, string>,
  placeholder: string | undefined,
  secret: string | undefined,
): Record<string, string> {
  if (!placeholder || !secret) return headers;
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, applySecret(value, placeholder, secret)]));
}
