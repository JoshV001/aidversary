import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";

export * from "./json-config";

const REDACTED = "[redacted]";
const SECRET_KEY = /authorization|ciphertext|secret|api[-_]?key|token|password/i;

export type LogLevel = "debug" | "info" | "warn" | "error";

export function log(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
  const line = {
    ts: new Date().toISOString(),
    level,
    message,
    ...(redact(fields) as Record<string, unknown>),
  };
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => redact(entry));
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SECRET_KEY.test(key) ? REDACTED : redact(entry);
    }
    return output;
  }
  return value;
}

export function decodeSecretsKey(raw: string): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  const decoded = Buffer.from(raw, "base64");
  if (decoded.length === 32) return decoded;
  throw new Error("SECRETS_KEY must be 32 bytes encoded as base64 or hex");
}

export function encryptSecret(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

export function decryptSecret(key: Buffer, encoded: string): string {
  const buf = Buffer.from(encoded, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ciphertext = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export type SecretRecord = {
  id: string;
  ciphertext: string;
};

/** Ciphertext store. Callers that speak HTTP must not place get() results on responses. */
export interface Secrets {
  put(plaintext: string): Promise<SecretRecord>;
  get(id: string): Promise<string | null>;
  delete(id: string): Promise<void>;
}

export type CiphertextPort = {
  put(record: SecretRecord): Promise<void>;
  get(id: string): Promise<string | null>;
  delete(id: string): Promise<void>;
};

export const SECRET_BACKENDS = ["local", "azure-key-vault", "aws-secrets-manager", "gcp-secret-manager", "vault"] as const;
export type SecretBackend = (typeof SECRET_BACKENDS)[number];

export function openSecrets(backend: SecretBackend, local: Secrets | null): Secrets {
  if (backend === "local") {
    if (!local) throw new Error("local secret store is not configured");
    return local;
  }
  throw new Error(`${backend} is not configured`);
}

export function createSecrets(key: Buffer, port: CiphertextPort): Secrets {
  return {
    async put(plaintext: string) {
      const record = { id: randomBytes(16).toString("hex"), ciphertext: encryptSecret(key, plaintext) };
      await port.put(record);
      return record;
    },
    async get(id: string) {
      const ciphertext = await port.get(id);
      if (ciphertext === null) return null;
      return decryptSecret(key, ciphertext);
    },
    delete(id: string) {
      return port.delete(id);
    },
  };
}

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  SECRETS_KEY: z.string().min(1),
  OIDC_ISSUER: z.string().url(),
  OIDC_AUDIENCE: z.string().min(1),
  OIDC_CLIENT_ID: z.string().min(1),
  OIDC_JWKS_URI: z.string().url().optional(),
  /** Issuer base the API itself can reach (discovery probes); defaults to the JWKS origin, then OIDC_ISSUER. */
  OIDC_INTERNAL_ISSUER_URL: z.string().url().optional(),
  SERVICE_JWT_SECRET: z.string().min(16),
  SERVICE_JWT_ISSUER: z.string().min(1).default("aidversary-internal"),
  SERVICE_JWT_AUDIENCE: z.string().min(1).default("aidversary-api-internal"),
  ORCHESTRATOR_URL: z.string().url().optional(),
  PROXY_URL: z.string().url().optional(),
  OLLAMA_URL: z.string().url().optional(),
  OPENSHELL_GATEWAY_URL: z.string().url().optional(),
  /**
   * Colon/semicolon/comma-separated dirs of local GGUF / HF weights for mission-form inventory.
   * Prefer AIDVERSARY_LOCAL_MODEL_DIRS on hosted deploys; LOCAL_MODELS_DIRS kept as alias.
   */
  AIDVERSARY_LOCAL_MODEL_DIRS: z.string().optional(),
  LOCAL_MODELS_DIRS: z.string().optional(),
  OPENAI_COMPATIBLE_BASE: z.string().url().optional(),
  PORT: z.coerce.number().int().positive().default(3000),
  CONSOLE_ORIGIN: z.string().default("http://127.0.0.1:8080"),
  SEED_DEV: z.enum(["true", "false"]).default("false"),
  /** local: first-launch key + password login. oidc: existing issuer flow. */
  AUTH_MODE: z.enum(["local", "oidc"]).optional(),
  LOCAL_AUTH_ISSUER: z.string().min(1).optional(),
  LOCAL_AUTH_AUDIENCE: z.string().min(1).optional(),
  LOCAL_AUTH_TTL_SECONDS: z.coerce.number().int().positive().optional(),
  /** Org the first local operator joins. Defaults to the seeded lab org id when unset. */
  LOCAL_AUTH_ORG_ID: z.string().uuid().optional(),
  LOCAL_AUTH_ORG_NAME: z.string().min(1).optional(),
});

export type AppConfig = z.infer<typeof envSchema> & { secretsKey: Buffer };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cleaned: NodeJS.ProcessEnv = { ...env };
  for (const [key, value] of Object.entries(cleaned)) {
    if (value === "") delete cleaned[key];
  }
  const parsed = envSchema.parse(cleaned);
  return {
    ...parsed,
    AUTH_MODE: parsed.AUTH_MODE ?? "local",
    LOCAL_AUTH_ISSUER: parsed.LOCAL_AUTH_ISSUER ?? "aidversary-local",
    LOCAL_AUTH_TTL_SECONDS: parsed.LOCAL_AUTH_TTL_SECONDS ?? 3600,
    LOCAL_AUTH_ORG_NAME: parsed.LOCAL_AUTH_ORG_NAME ?? "AIdversary",
    secretsKey: decodeSecretsKey(parsed.SECRETS_KEY),
  };
}

export const DEV_ORG_ID = "00000000-0000-4000-8000-000000000001";

/** Draft mission used to attach mission-scoped lab operator roles (red/blue/validator/fix). */
export const DEV_LAB_MISSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0";

export const DEV_USERS = [
  { userId: "11111111-1111-4111-8111-111111111111", name: "Admin", role: "platform_admin" as const, missionScoped: false },
  { userId: "22222222-2222-4222-8222-222222222222", name: "Lead", role: "engagement_lead" as const, missionScoped: false },
  { userId: "33333333-3333-4333-8333-333333333333", name: "Lead Two", role: "engagement_lead" as const, missionScoped: false },
  { userId: "44444444-4444-4444-8444-444444444444", name: "Red", role: "red_operator" as const, missionScoped: true },
  { userId: "55555555-5555-4555-8555-555555555555", name: "Blue", role: "blue_analyst" as const, missionScoped: true },
  { userId: "66666666-6666-4666-8666-666666666666", name: "Validator", role: "validator" as const, missionScoped: true },
  { userId: "77777777-7777-4777-8777-777777777777", name: "Fix Evaluator", role: "fix_evaluator" as const, missionScoped: true },
  { userId: "88888888-8888-4888-8888-888888888888", name: "Auditor", role: "auditor" as const, missionScoped: false },
] as const;
