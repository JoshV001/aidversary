import { envFlag, envJsonLayers } from "@aidversary/shared";
import { z } from "zod";
import defaults from "./defaults/guardrails.json";

const name = z.string().min(1).max(253);

const targetLimitSchema = z.object({
  maxRequests: z.number().int().positive().max(100_000),
  windowMs: z.number().int().min(100).max(3_600_000),
  concurrency: z.number().int().positive().max(1000),
});

export const guardrailConfigSchema = z.object({
  platform: z.object({
    /** Compose/k8s project name substituted for `{project}` in names and networks. */
    project: name,
    /** Service names; each denies `{project}-{svc}`, `{project}-{svc}-*`, `{project}_{svc}_*` and the bare alias. */
    services: z.array(name),
    /** Case-insensitive globs (`*` only). */
    names: z.array(name),
    networks: z.array(name),
    cidrs: z.array(z.string().regex(/^[0-9a-fA-F:.]+\/\d{1,3}$/)),
  }),
  start: z.object({ requireTimeWindow: z.boolean() }),
  targets: z.object({
    default: targetLimitSchema,
    overrides: z.array(targetLimitSchema.extend({ host: name })),
    maxWaitMs: z.number().int().nonnegative().max(60_000),
    /** Safety TTL for a concurrency slot whose holder died without releasing it. */
    leaseMs: z.number().int().min(1000).max(3_600_000),
  }),
  tools: z
    .object({
      defaultTimeoutMs: z.number().int().positive(),
      maxTimeoutMs: z.number().int().positive().max(600_000),
      timeoutMs: z.record(z.string(), z.number().int().positive()),
    })
    .refine((tools) => tools.defaultTimeoutMs <= tools.maxTimeoutMs, { message: "defaultTimeoutMs exceeds maxTimeoutMs" }),
  watchdog: z.object({ intervalMs: z.number().int().min(250).max(600_000) }),
});

export type GuardrailConfig = z.infer<typeof guardrailConfigSchema>;
export type TargetLimits = GuardrailConfig["targets"];

type Layer = Record<string, unknown>;

function asLayer(raw: unknown, label: string): Layer {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${label} must be a JSON object`);
  return raw as Layer;
}

function isObject(value: unknown): value is Layer {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Deny-lists only grow across layers; every other value is replaced by the later layer. */
function merge(base: Layer, layer: Layer, path: string[] = []): Layer {
  const out: Layer = { ...base };
  for (const [key, value] of Object.entries(layer)) {
    const here = [...path, key];
    const current = out[key];
    if (here[0] === "platform" && Array.isArray(current) && Array.isArray(value)) {
      out[key] = [...new Set([...current, ...value])];
    } else if (isObject(current) && isObject(value)) {
      out[key] = merge(current, value, here);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Guardrails: packaged defaults ← AIDVERSARY_GUARDRAILS_FILE ← AIDVERSARY_GUARDRAILS_JSON ← AIDVERSARY_PLATFORM_PROJECT.
 * AIDVERSARY_PLATFORM_DENY_DISABLE_DEFAULTS=true drops the packaged deny-lists (the operator must supply their own).
 * Invalid layers throw: callers must not run unguarded on a config error.
 */
export function loadGuardrailConfig(env: NodeJS.ProcessEnv = process.env): GuardrailConfig {
  let merged: Layer = structuredClone(defaults) as Layer;
  if (envFlag(env, "AIDVERSARY_PLATFORM_DENY_DISABLE_DEFAULTS")) {
    merged.platform = { ...(merged.platform as Layer), services: [], names: [], networks: [], cidrs: [] };
  }
  for (const layer of envJsonLayers(env, "AIDVERSARY_GUARDRAILS", asLayer)) merged = merge(merged, layer);
  const project = (env.AIDVERSARY_PLATFORM_PROJECT ?? "").trim();
  if (project) merged.platform = { ...(merged.platform as Layer), project };
  const parsed = guardrailConfigSchema.safeParse(merged);
  if (!parsed.success) {
    throw new Error(`guardrail config failed validation: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}
