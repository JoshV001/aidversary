import type { ModelResolutionMode } from "@aidversary/model-gateway";

export type CompletionCondition = "observe_ok" | "findings_settled";
export type { ModelResolutionMode } from "@aidversary/model-gateway";

export type LifecyclePolicy = {
  /** auto: the runner moves the mission to completed/failed when its pass ends; manual: leave it running. */
  completionMode: "auto" | "manual";
  /** Every listed condition must hold before a mission is completed. */
  conditions: ReadonlySet<CompletionCondition>;
  /** Mark the mission failed (instead of leaving it running) when the observe pass errors out. */
  failOnObserveError: boolean;
  /** Destroy the sandbox once the mission reaches completed/failed. */
  teardownOnFinish: boolean;
  /** Explicit override. Otherwise known lab targets allow substitution and all others are strict. */
  modelResolution?: ModelResolutionMode;
};

const CONDITIONS: CompletionCondition[] = ["observe_ok", "findings_settled"];

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return /^(1|true|yes|on)$/i.test(value.trim());
}

export function parseLifecyclePolicy(env: Record<string, string | undefined> = process.env): LifecyclePolicy {
  const listed = (env.AIDVERSARY_COMPLETION_CONDITIONS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const conditions = new Set<CompletionCondition>(
    listed.length ? listed.filter((item): item is CompletionCondition => CONDITIONS.includes(item as CompletionCondition)) : CONDITIONS,
  );
  const modelResolution = env.AIDVERSARY_MODEL_RESOLUTION?.trim().toLowerCase();
  return {
    completionMode: (env.AIDVERSARY_COMPLETION_MODE ?? "auto").trim().toLowerCase() === "manual" ? "manual" : "auto",
    conditions,
    failOnObserveError: flag(env.AIDVERSARY_FAIL_ON_OBSERVE_ERROR, true),
    teardownOnFinish: flag(env.AIDVERSARY_TEARDOWN_ON_FINISH, true),
    modelResolution: modelResolution === "strict" || modelResolution === "substitute" ? modelResolution : undefined,
  };
}

export type ObserveOutcome = { ok?: boolean; reason?: string };

export type FinishDecision =
  | { action: "complete"; reason: string }
  | { action: "fail"; reason: string }
  | { action: "hold"; reason: string };

/** Pure decision: what should happen to the mission once an observe pass returns. */
export function decideFinish(policy: LifecyclePolicy, outcome: ObserveOutcome, facts: { openFindings: number }): FinishDecision {
  if (policy.completionMode === "manual") return { action: "hold", reason: "manual_completion" };
  if (!outcome.ok) {
    const reason = outcome.reason ?? "observe_failed";
    if (reason === "revoked" || reason === "paused" || reason === "not_running" || reason === "mission_missing") return { action: "hold", reason };
    return policy.failOnObserveError ? { action: "fail", reason } : { action: "hold", reason };
  }
  if (policy.conditions.has("findings_settled") && facts.openFindings > 0) {
    return { action: "hold", reason: "findings_unsettled" };
  }
  return { action: "complete", reason: "observe_finished" };
}
