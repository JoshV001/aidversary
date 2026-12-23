import { createHash, randomUUID } from "node:crypto";
import { Client } from "minio";
import { type GatewayCall, type GatewayMeter, type GatewayResult } from "@aidversary/model-gateway";
import {
  loadSeverityConfig,
  resolveSeverity,
  type FindingSeverity,
  type SeverityConfig,
  type SeverityStatus,
} from "@aidversary/detection";
import { hashExploitChain, type Proof } from "@aidversary/schema";

/**
 * Packaged lab fallbacks only — prefer claim.fixtureId / lab-catalog overlays.
 * Override with AIDVERSARY_DEFAULT_FIXTURE_ID / AIDVERSARY_DEFAULT_OBSERVE_URL for cloud BYO.
 */
export const GROUND_TRUTH_ID = process.env.AIDVERSARY_DEFAULT_FIXTURE_ID?.trim() || "juice-shop-root";

export const labFixture = {
  id: GROUND_TRUTH_ID,
  url: process.env.AIDVERSARY_DEFAULT_OBSERVE_URL?.trim() || "http://juice-shop:3000/",
  sink: "http_sink" as const,
};

export type ClaimInput = {
  missionId: string;
  orgId: string;
  redWorkerId: string;
  validatorWorkerId: string;
  url: string;
  groundTruth: boolean;
  /** Finding/chain title when groundTruth (defaults to AIDVERSARY_DEFAULT_FIXTURE_ID / packaged fallback). */
  fixtureId?: string;
  /** Detection rule id matched for this target (severity source). */
  ruleId?: string;
  /** Vector pack id matched for this target (severity source when no rule matches). */
  packId?: string;
  airGap: boolean;
  maxModelUsd: number;
  spentUsd: number;
};

export type ClaimResult = {
  findingId: string;
  status: "validated" | "rejected" | "failed";
  chainId?: string;
  contentHash?: string;
  meter?: GatewayMeter;
  code?: "BUDGET_EXCEEDED" | "WORKER_COLLISION";
};

type Replay = (url: string) => Promise<{ status: number }>;

export async function assessClaim(
  claim: ClaimInput,
  deps: {
    gateway: GatewayCall["profile"] extends never ? never : (call: GatewayCall) => Promise<GatewayResult>;
    replay: Replay;
    saveFinding: (row: Record<string, unknown>) => Promise<void>;
    saveChain: (row: Record<string, unknown>) => Promise<void>;
    saveProof: (key: string, body: string) => Promise<void>;
    redProfile: GatewayCall["profile"];
    validatorProfile: GatewayCall["profile"];
    /** Rules, packs, overrides, and policy; defaults to env-derived config when omitted. */
    severityConfig?: SeverityConfig;
  },
): Promise<ClaimResult> {
  if (claim.redWorkerId === claim.validatorWorkerId) {
    return { findingId: randomUUID(), status: "failed", code: "WORKER_COLLISION" };
  }
  const findingId = randomUUID();
  const now = new Date().toISOString();
  const fixtureTitle = claim.fixtureId?.trim() || labFixture.id;
  const severityConfig = deps.severityConfig ?? loadSeverityConfig();
  const severityFor = (status: SeverityStatus): FindingSeverity =>
    resolveSeverity({ status, ruleId: claim.ruleId, packId: claim.packId, fixtureId: fixtureTitle }, severityConfig).severity;
  const mappingHints = {
    ...(claim.ruleId ? { ruleId: claim.ruleId } : {}),
    ...(claim.packId ? { packId: claim.packId } : {}),
  };
  let meter: GatewayMeter | undefined;
  try {
    const red = await deps.gateway({
      missionId: claim.missionId,
      profileName: "red",
      profile: deps.redProfile,
      counterpart: deps.validatorProfile,
      airGap: claim.airGap,
      prompt: `Observe ${claim.url} and report only the HTTP status class.`,
      maxModelUsd: claim.maxModelUsd,
      spentUsd: claim.spentUsd,
    });
    meter = red.meter;
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String((error as { code?: string }).code) : "";
    if (code === "BUDGET_EXCEEDED") {
      return { findingId, status: "failed", code: "BUDGET_EXCEEDED" };
    }
    throw error;
  }
  let replayed: { status: number };
  try {
    replayed = await deps.replay(claim.url);
  } catch {
    // Tool failures must still yield a persisted finding (candidate → rejected), not a silent empty roster.
    replayed = { status: 0 };
  }
  const reproduced = replayed.status >= 200 && replayed.status < 400;
  await deps.saveFinding({
    id: findingId,
    missionId: claim.missionId,
    status: "candidate",
    title: claim.groundTruth ? fixtureTitle : "unreproducible claim",
    summary: "Candidate pending replay.",
    severity: severityFor("candidate"),
    assetRefs: [{ kind: "url", value: claim.url }],
    ...mappingHints,
    createdByAgentId: claim.redWorkerId,
    createdAt: now,
    updatedAt: now,
  });
  if (!reproduced || !claim.groundTruth) {
    await deps.saveFinding({
      id: findingId,
      missionId: claim.missionId,
      status: "rejected",
      title: claim.groundTruth ? fixtureTitle : "unreproducible claim",
      summary: reproduced
        ? "Target responded but is outside the lab ground-truth fixtures."
        : "Replay did not reproduce the claim.",
      severity: severityFor("rejected"),
      assetRefs: [{ kind: "url", value: claim.url }],
      ...mappingHints,
      createdByAgentId: claim.redWorkerId,
      createdAt: now,
      updatedAt: now,
    });
    return { findingId, status: "rejected", meter };
  }
  const sample = `status:${replayed.status}`;
  const digest = createHash("sha256").update(sample).digest("hex");
  const proofKey = `missions/${claim.missionId}/proofs/${digest}.txt`;
  await deps.saveProof(proofKey, sample);
  const proof: Proof = {
    artifactKeys: [proofKey],
    requestResponseHashes: [digest],
    tokenizedSamples: { status: replayed.status },
  };
  const chainId = randomUUID();
  const draft = {
    id: chainId,
    missionId: claim.missionId,
    findingId,
    schemaVersion: "0.1.0" as const,
    title: fixtureTitle,
    preconditions: [],
    steps: [
      {
        ordinal: 0,
        action: "http.get",
        toolId: "http.get",
        inputSummary: { url: claim.url },
        observed: { status: replayed.status },
        evidenceRefs: [proofKey],
        startedAt: now,
        endedAt: now,
      },
    ],
    sink: { kind: labFixture.sink, description: "Lab HTTP response", successCriteria: "response status is successful" },
    impactSummary: "Lab observation only",
    proof,
    createdAt: now,
  };
  const contentHash = hashExploitChain(draft);
  await deps.saveChain({ ...draft, contentHash });
  await deps.saveFinding({
    id: findingId,
    missionId: claim.missionId,
    status: "validated",
    title: fixtureTitle,
    summary: "Replayed lab observation.",
    severity: severityFor("validated"),
    assetRefs: [{ kind: "url", value: claim.url }],
    ...mappingHints,
    exploitChainId: chainId,
    createdByAgentId: claim.redWorkerId,
    validatedByAgentId: claim.validatorWorkerId,
    createdAt: now,
    updatedAt: now,
  });
  return { findingId, status: "validated", chainId, contentHash, meter };
}

export { runClosedLoop, type ClosedLoopInput, type ClosedLoopResult } from "./closed-loop";

export function proofClient(endpoint: string, accessKey: string, secretKey: string): Client {
  const url = new URL(endpoint);
  return new Client({
    endPoint: url.hostname,
    port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
    useSSL: url.protocol === "https:",
    accessKey,
    secretKey,
  });
}
