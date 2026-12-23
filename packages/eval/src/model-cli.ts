import { complete, listOllamaModels, ollamaRoot } from "@aidversary/model-gateway";
import { evaluateModel, rankModels, type ModelEvaluation } from "./models";

function positiveInt(value: string | undefined, defaultValue: number, name: string): number {
  if (value === undefined) return defaultValue;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

async function main(args: string[], env: NodeJS.ProcessEnv) {
  const root = ollamaRoot(env.OLLAMA_URL ?? "http://127.0.0.1:11434");
  const timeoutMs = positiveInt(env.AIDVERSARY_MODEL_EVAL_TIMEOUT_MS, 90_000, "AIDVERSARY_MODEL_EVAL_TIMEOUT_MS");
  const maxOutputTokens = positiveInt(env.AIDVERSARY_MODEL_EVAL_OUTPUT_TOKENS, 1024, "AIDVERSARY_MODEL_EVAL_OUTPUT_TOKENS");
  const reasoningEffort = env.AIDVERSARY_MODEL_EVAL_REASONING_EFFORT;
  if (reasoningEffort !== undefined && reasoningEffort !== "none" && reasoningEffort !== "low" && reasoningEffort !== "medium" && reasoningEffort !== "high") {
    throw new Error("AIDVERSARY_MODEL_EVAL_REASONING_EFFORT must be none, low, medium, or high");
  }
  const installed = await listOllamaModels(root, async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
    return { status: response.status, text: await response.text() };
  });
  if (!installed.length) throw new Error("No installed models visible from the configured Ollama endpoint");
  const detailed = args.includes("--details");
  const requested = [...new Set(args.filter((arg) => arg !== "--details"))];
  if (requested.some((model) => !installed.includes(model))) throw new Error("Each model argument must be an exact installed tag");
  const profiles = (requested.length ? requested : installed).map((model) => ({ providerId: "ollama", model }));
  const evaluations: ModelEvaluation[] = [];
  for (const profile of profiles) {
    const evaluation = await evaluateModel(profile, (call) => complete(call, {
      compatibleBase: `${root}/v1`,
      fetch: async (url, init) => {
        const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
        return { status: response.status, text: await response.text() };
      },
    }), { settings: { maxOutputTokens, reasoningEffort } });
    evaluations.push(evaluation);
  }
  console.log(JSON.stringify(rankModels(evaluations).map(({ cases, ...result }, index) => {
    const errors: Record<string, number> = {};
    for (const row of cases) if (row.error) errors[row.error] = (errors[row.error] ?? 0) + 1;
    return { rank: index + 1, ...result, errors, ...(detailed ? { cases } : {}) };
  }), null, 2));
}

void main(process.argv.slice(2), process.env).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Model evaluation failed");
  process.exitCode = 1;
});
