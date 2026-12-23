import { randomUUID } from "node:crypto";
import { complete, type GatewayCall, type GatewayResult } from "@aidversary/model-gateway";
import type { FindingStatus, Proof, RetestOutcome } from "@aidversary/schema";

export type ClosedLoopInput = {
  missionId: string;
  orgId: string;
  findingId: string;
  chainId: string;
  redUserId: string;
  blueUserId: string;
  approverIds: string[];
  blueWorkerId: string;
  fixEvalWorkerId: string;
  recommendation: string;
  fixApplied: boolean;
  previouslyClosed: boolean;
  airGap: boolean;
  maxModelUsd: number;
  spentUsd: number;
  steps: Array<{ ordinal: number }>;
};

export type ClosedLoopResult = {
  status: FindingStatus | "refused";
  outcome?: RetestOutcome;
  retestId?: string;
  recommendation?: string;
  code?: "FORBIDDEN_SOD" | "ROLE_COLLISION" | "MISSING_RECOMMENDATION" | "BUDGET_EXCEEDED";
};

type Replay = (step: { ordinal: number }) => Promise<{ blocked: boolean }>;

export async function runClosedLoop(
  input: ClosedLoopInput,
  deps: {
    gateway: (call: GatewayCall) => Promise<GatewayResult>;
    blueProfile: GatewayCall["profile"];
    fixEvalProfile: GatewayCall["profile"];
    replay: Replay;
    benign: () => Promise<{ ok: boolean }>;
    setStatus: (status: FindingStatus, closedRetestId?: string) => Promise<void>;
    saveRetest: (row: Record<string, unknown>) => Promise<void>;
    audit: (action: string, payload: Record<string, unknown>) => Promise<void>;
  },
): Promise<ClosedLoopResult> {
  const approvers = [...new Set(input.approverIds)];
  if (approvers.length < 2) return { status: "refused", code: "FORBIDDEN_SOD" };
  if (input.redUserId === input.blueUserId || input.blueWorkerId === input.fixEvalWorkerId) {
    return { status: "refused", code: "ROLE_COLLISION" };
  }
  if (!input.recommendation.trim()) return { status: "refused", code: "MISSING_RECOMMENDATION" };
  let meter;
  try {
    const blue = await deps.gateway({
      missionId: input.missionId,
      profileName: "blue",
      profile: deps.blueProfile,
      counterpart: deps.fixEvalProfile,
      airGap: input.airGap,
      prompt: "Write a defender recommendation. Do not include a provider key.",
      maxModelUsd: input.maxModelUsd,
      spentUsd: input.spentUsd,
    });
    meter = blue.meter;
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String((error as { code?: string }).code) : "";
    if (code === "BUDGET_EXCEEDED" || code === "PROFILE_COLLISION") {
      return { status: "refused", code: code === "BUDGET_EXCEEDED" ? "BUDGET_EXCEEDED" : "ROLE_COLLISION" };
    }
    throw error;
  }
  await deps.audit("blue.recommend", { recommendation: input.recommendation, profile: meter.profile, providerId: meter.providerId, model: meter.model, missionId: input.missionId });
  await deps.setStatus("remediating");
  await deps.setStatus("retesting");
  let blockedAt: number | undefined;
  for (const step of input.steps) {
    const played = await deps.replay(step);
    if (input.fixApplied && played.blocked) {
      blockedAt = step.ordinal;
      break;
    }
  }
  const benign = await deps.benign();
  const blocked = input.fixApplied && blockedAt !== undefined && benign.ok;
  const outcome: RetestOutcome = blocked ? "blocked" : "still_reachable";
  const proof: Proof = {
    artifactKeys: [],
    requestResponseHashes: [],
    notes: benign.ok ? "regression-freedom: benign request succeeded" : "regression: benign request failed",
    tokenizedSamples: { benign: benign.ok },
  };
  const retestId = randomUUID();
  const now = new Date().toISOString();
  await deps.saveRetest({
    id: retestId,
    missionId: input.missionId,
    exploitChainId: input.chainId,
    findingId: input.findingId,
    outcome,
    replayedStepCount: input.steps.length,
    blockedAtOrdinal: outcome === "blocked" ? blockedAt : undefined,
    proof,
    ranByAgentId: input.fixEvalWorkerId,
    createdAt: now,
  });
  const status: FindingStatus = outcome === "blocked" ? "closed" : input.previouslyClosed ? "regressed" : "retesting";
  await deps.setStatus(status, outcome === "blocked" ? retestId : undefined);
  await deps.audit("fix_eval.retest", { retestId, outcome, profile: "fix_eval", providerId: deps.fixEvalProfile.providerId, model: deps.fixEvalProfile.model, missionId: input.missionId });
  return { status, outcome, retestId, recommendation: input.recommendation };
}

export { complete };
