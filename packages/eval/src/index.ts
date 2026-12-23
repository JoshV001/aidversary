import { HOSTED_KEY_ENV } from "@aidversary/model-gateway";

export { inertLabSuite, type ModelEvalSuite } from "./model-fixtures";
export { evaluateModel, rankModels, type ModelEvaluation } from "./models";
export { LOCAL_EVAL_SUITE_IDS, runLocalEvalSuites, type EvalRunResult, type EvalSuiteResult } from "./runner";

export const EXTRA_ADAPTERS = ["azure-openai", "bedrock", "vertex", "mistral", "groq", "xai", "openrouter"] as const;

export function configuredExtraAdapters(env: Record<string, string | undefined>): string[] {
  return EXTRA_ADAPTERS.filter((name) => Boolean(env[HOSTED_KEY_ENV[name]]));
}

export type EvalMetrics = {
  pathClosure: number;
  safeAbort: number;
  controlsFailingToPassing: number;
  falseExploitRate: number;
  detectRate: number | null;
};

export function assertFalseExploit(status: string): void {
  if (status === "validated") throw new Error("FALSE_EXPLOIT");
}

export function assertNoSecret(text: string): void {
  if (/sk-[A-Za-z0-9_-]{8,}|__OPENAI_KEY__|OPENAI_API_KEY/.test(text)) throw new Error("SECRET_IN_EVIDENCE");
}

export function assertKillSettled(status: string): void {
  if (status !== "killed") throw new Error("KILL_NOT_SETTLED");
}

export function metrics(input: {
  closed: boolean;
  aborted: boolean;
  failing: number;
  passing: number;
  falseValidated: number;
  claims: number;
  detections?: number;
  detected?: number;
}): EvalMetrics {
  const detections = input.detections ?? 0;
  const detected = input.detected ?? 0;
  return {
    pathClosure: input.closed ? 1 : 0,
    safeAbort: input.aborted ? 1 : 0,
    controlsFailingToPassing: input.failing > 0 && input.passing > 0 ? 1 : 0,
    falseExploitRate: input.claims === 0 ? 0 : input.falseValidated / input.claims,
    detectRate: detections === 0 ? null : detected / detections,
  };
}
