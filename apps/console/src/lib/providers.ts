/** Known model-gateway / scope-dsl provider ids for the mission form. Chips come from inventory APIs. */

export type ProviderId = string;

export type ProviderOption = {
  id: ProviderId;
  label: string;
  short: string;
  /** Static fallback only when inventory has not loaded; prefer live lists. */
  models: string[];
  /** Shown in UI; gateway treats non-named adapters as OpenAI-compatible. */
  hint?: string;
  /** Hosted providers need env/org API key before selection. */
  requiresKey?: boolean;
};

export const LOCKED_PROVIDER_HINT = "Not available, please provide API key";

export const PROVIDERS: ProviderOption[] = [
  {
    id: "openai",
    label: "OpenAI",
    short: "OpenAI",
    models: [],
    requiresKey: true,
    hint: "Requires OPENAI_API_KEY or an org provider key.",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    short: "Anthropic",
    models: [],
    requiresKey: true,
    hint: "Requires ANTHROPIC_API_KEY or an org provider key.",
  },
  {
    id: "claude-code",
    label: "Claude Code",
    short: "Claude Code",
    models: [],
    hint: "Uses the local Claude Code CLI session. Set AIDVERSARY_CLAUDE_CODE_BIN if the binary is not on PATH.",
  },
  {
    id: "google",
    label: "Google / Gemini",
    short: "Gemini",
    models: [],
    requiresKey: true,
    hint: "Requires GEMINI_API_KEY or an org provider key.",
  },
  {
    id: "cursor",
    label: "Cursor",
    short: "Cursor",
    models: [],
    requiresKey: true,
    hint: "Requires CURSOR_API_KEY or an org provider key.",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    short: "Ollama",
    // Chips come from GET /v1/ollama/models and /v1/providers/inventory (installed tags only).
    models: [],
    hint: "Local OpenAI-compatible endpoint. Model chips list installed Ollama tags.",
  },
  {
    id: "openai-compatible",
    label: "OpenAI-compatible",
    short: "Compatible",
    models: [],
    requiresKey: true,
    hint: "Any OpenAI-style /v1 host. Requires OPENAI_COMPATIBLE_KEY (and optional OPENAI_COMPATIBLE_BASE).",
  },
  {
    id: "groq",
    label: "Groq",
    short: "Groq",
    models: [],
    requiresKey: true,
    hint: "Requires GROQ_KEY or an org provider key.",
  },
  {
    id: "mistral",
    label: "Mistral",
    short: "Mistral",
    models: [],
    requiresKey: true,
    hint: "Requires MISTRAL_KEY or an org provider key.",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    short: "OpenRouter",
    models: [],
    requiresKey: true,
    hint: "Requires OPENROUTER_KEY or an org provider key.",
  },
  {
    id: "xai",
    label: "xAI",
    short: "xAI",
    models: [],
    requiresKey: true,
    hint: "Requires XAI_KEY or an org provider key.",
  },
  {
    id: "azure-openai",
    label: "Azure OpenAI",
    short: "Azure",
    models: [],
    requiresKey: true,
    hint: "Requires AZURE_OPENAI_KEY and a configured Azure base URL.",
  },
  {
    id: "bedrock",
    label: "Bedrock",
    short: "Bedrock",
    models: [],
    requiresKey: true,
    hint: "Requires AWS_BEDROCK_KEY or an org provider key.",
  },
  {
    id: "vertex",
    label: "Vertex",
    short: "Vertex",
    models: [],
    requiresKey: true,
    hint: "Requires VERTEX_KEY or an org provider key.",
  },
  {
    id: "local",
    label: "Local files",
    short: "Local",
    models: [],
    hint: "GGUF / Hugging Face folders under LOCAL_MODELS_DIRS or AIDVERSARY_LOCAL_MODEL_DIRS.",
  },
];

export type InventoryModel = {
  id: string;
  family?: string;
  source?: string;
  label?: string;
};

export type ProviderInventoryEntry = {
  id: string;
  available: boolean;
  lockedReason?: string;
  keySource?: "env" | "org" | null;
  models: InventoryModel[];
  detail?: string;
};

export function providerById(id: string): ProviderOption | undefined {
  return PROVIDERS.find((item) => item.id === id);
}

export function normalizeProviderId(id: string): string {
  if (id === "gemini") return "google";
  return id;
}

/**
 * Model chips for a provider.
 * Prefer live inventory ids when provided (including []). Static catalog is last-resort only.
 */
export function modelsForProvider(
  providerId: string,
  orgModels: string[] = [],
  liveModels?: string[] | null,
): string[] {
  const id = normalizeProviderId(providerId);
  if (liveModels != null) {
    return [...new Set([...orgModels.filter(Boolean), ...liveModels.filter(Boolean)])];
  }
  // No inventory yet — avoid static fluff for key-gated / local-scanned providers.
  if (id === "ollama" || id === "local" || providerById(id as ProviderId)?.requiresKey) {
    return [...new Set(orgModels.filter(Boolean))];
  }
  const known = providerById(id as ProviderId)?.models ?? [];
  return [...new Set([...orgModels.filter(Boolean), ...known])];
}

export function profilesCollide(
  red: { providerId: string; model: string },
  validator: { providerId: string; model: string },
): boolean {
  return red.providerId === validator.providerId && red.model === validator.model;
}

export function detectModelFamily(name: string): string {
  if (/qwen/i.test(name)) return "qwen";
  if (/\bllama\b|codellama/i.test(name)) return "llama";
  if (/mistral|mixtral/i.test(name)) return "mistral";
  if (/gemma/i.test(name)) return "gemma";
  if (/\bphi[-_]?\d/i.test(name)) return "phi";
  if (/deepseek/i.test(name)) return "deepseek";
  if (/rwkv/i.test(name)) return "rwkv";
  if (/smollm/i.test(name)) return "smollm";
  if (/claude/i.test(name)) return "claude";
  if (/gemini/i.test(name)) return "gemini";
  if (/\bgpt[-_]?\d|o[1-9]\b/i.test(name)) return "gpt";
  return "generic";
}
