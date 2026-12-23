import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { assessClaim } from "@aidversary/agents";
import { loadSeverityConfig, resolveSeverity, type SeverityConfig } from "@aidversary/detection";
import {
  loadLabTargets,
  resolveObserveTarget,
  type ObserveDestination,
  type ObserveTarget,
} from "@aidversary/lab-catalog";
import {
  completeWithOllamaFallback,
  credentialConfigured,
  isHostedProvider,
  isModelSubstitution,
  listOllamaModels,
  ollamaRoot,
  resolveMissionProfile,
  type GatewayCall,
  type GatewayProfile,
  type ModelResolutionMode,
} from "@aidversary/model-gateway";
import { decodeSecretsKey, decryptSecret } from "@aidversary/shared";
import { loadVectorPacks, packsByIds } from "@aidversary/vector";
import { observeModelResolution } from "./model-policy";
import { resolveBoundPackJobs } from "./pack-observe";
import { postInternal } from "./service-token";

/** Stable lab worker ids (also used by API e2e fixtures). */
export const RED_AGENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
export const VALIDATOR_AGENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2";
export const BLUE_AGENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3";
export const FIX_EVAL_AGENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4";

export type ObserveLoopDeps = {
  prisma: PrismaClient;
  missionId: string;
  apiUrl: string;
  serviceSecret: string;
  ollamaUrl: string;
  invokeTool: (
    tool: string,
    args: Record<string, string>,
  ) => Promise<{ status?: number; records?: string; error?: string; proposed?: boolean; method?: string }>;
  isRevoked: () => Promise<boolean>;
  /** True while the mission is paused; the pass stops without recording false findings. */
  isPaused?: () => Promise<boolean>;
  /** Defaults to strict except when all destinations are in the operator's lab catalog. */
  modelResolution?: ModelResolutionMode;
};

type MissionProfiles = Partial<Record<"red" | "validator" | "blue" | "fix_eval", GatewayProfile>>;

function ollamaChatBase(url: string): string {
  return `${ollamaRoot(url)}/v1`;
}

async function loadOrgProviderSecrets(
  prisma: PrismaClient,
  orgId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Record<string, string>> {
  const secrets: Record<string, string> = {};
  if (!env.SECRETS_KEY) return secrets;
  try {
    const key = decodeSecretsKey(env.SECRETS_KEY);
    const rows = await prisma.providerKey.findMany({
      where: { orgId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    for (const row of rows) {
      if (secrets[row.providerId]) continue;
      try {
        secrets[row.providerId] = decryptSecret(key, row.ciphertext);
      } catch {
        /* skip undecryptable rows */
      }
    }
  } catch {
    return secrets;
  }
  return secrets;
}

/** Resolve observe target from compiled destinations + catalog (env/org overlays). */
export function observeTarget(
  destinations: ObserveDestination[],
  options?: { orgLabTargets?: unknown; env?: NodeJS.ProcessEnv },
): ObserveTarget {
  const targets = loadLabTargets({
    env: options?.env ?? process.env,
    orgLabTargets: options?.orgLabTargets,
  });
  return resolveObserveTarget(destinations, { targets, env: options?.env ?? process.env });
}

/**
 * Severity inputs for a mission: detection rules + vector packs (defaults ← env ← org.settings),
 * severity overrides, and the unvalidated/fallback policy. Throws on invalid configuration.
 */
export function observeSeverityConfig(orgSettings?: unknown, env: NodeJS.ProcessEnv = process.env): SeverityConfig {
  const org =
    orgSettings && typeof orgSettings === "object" && !Array.isArray(orgSettings)
      ? (orgSettings as Record<string, unknown>)
      : {};
  const packs = loadVectorPacks({ env, orgPacks: org.vectorPacks });
  return loadSeverityConfig({ env, orgSettings: org, packs });
}

export async function writeAgentAudit(
  prisma: PrismaClient,
  missionId: string,
  orgId: string,
  action: string,
  payload: Record<string, unknown>,
  actorId = RED_AGENT,
  resourceType = "mission",
  resourceId?: string,
): Promise<void> {
  await prisma.auditEvent.create({
    data: {
      id: randomUUID(),
      orgId,
      missionId,
      actorType: "agent",
      actorId,
      action,
      resourceType,
      resourceId: resourceId ?? missionId,
      payload: payload as Prisma.InputJsonValue,
    },
  });
}

function auditAgent(
  deps: ObserveLoopDeps,
  orgId: string,
  action: string,
  payload: Record<string, unknown>,
  actorId?: string,
  resourceType?: string,
  resourceId?: string,
): Promise<void> {
  return writeAgentAudit(deps.prisma, deps.missionId, orgId, action, payload, actorId, resourceType, resourceId);
}

async function stopReason(deps: ObserveLoopDeps): Promise<"revoked" | "paused" | null> {
  if (await deps.isRevoked()) return "revoked";
  if (deps.isPaused && (await deps.isPaused())) return "paused";
  return null;
}


async function loadBoundPackIds(prisma: PrismaClient, missionId: string): Promise<string[]> {
  const finder = prisma.missionAttachment?.findMany;
  if (typeof finder !== "function") return [];
  const rows = await finder.call(prisma.missionAttachment, {
    where: { missionId, kind: "pack" },
    select: { title: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => row.title).filter((id): id is string => typeof id === "string" && id.length > 0);
}

export async function runObserveLoop(deps: ObserveLoopDeps): Promise<Record<string, unknown>> {
  const mission = await deps.prisma.mission.findUnique({ where: { id: deps.missionId } });
  if (!mission) return { ok: false, reason: "mission_missing" };
  if (mission.status !== "running") return { ok: false, reason: "not_running", status: mission.status };
  {
    const stop = await stopReason(deps);
    if (stop) return { ok: false, reason: stop };
  }

  const policy = (mission.compiledPolicy ?? {}) as {
    destinations?: ObserveDestination[];
    budgets?: { maxModelUsd?: number; maxToolCalls?: number };
    tools?: string[];
    impactTierMax?: string;
  };
  const destinations = policy.destinations ?? [];
  const org = await deps.prisma.org.findUnique({ where: { id: mission.orgId }, select: { settings: true, airGap: true } });
  const orgSettings = (org?.settings ?? {}) as Record<string, unknown>;
  const catalog = loadLabTargets({ orgLabTargets: orgSettings.labTargets });
  const boundPacks = packsByIds(await loadBoundPackIds(deps.prisma, mission.id), loadVectorPacks({ orgPacks: orgSettings.vectorPacks }));
  const plan = resolveBoundPackJobs(destinations, boundPacks, catalog);
  for (const skip of plan.skipped) {
    await auditAgent(deps, mission.orgId, "pack.skip", { packId: skip.packId, reason: skip.reason });
  }
  const jobs = plan.jobs.length > 0 ? plan.jobs : [{ packId: null, destinations, fixtureId: null }];
  const passes: Array<Record<string, unknown>> = [];
  for (const job of jobs) {
    const pass = await runObservePass(deps, mission, policy, orgSettings, Boolean(org?.airGap), job.destinations, job.fixtureId, job.packId);
    passes.push(pass);
    if (pass.ok !== true && (pass.reason === "revoked" || pass.reason === "paused" || pass.reason === "model_unavailable" || pass.reason === "no_ollama_models")) {
      return passes.length === 1 ? pass : { ...pass, passes, packIds: jobs.map((entry) => entry.packId) };
    }
  }
  if (passes.length === 1) {
    return jobs[0]?.packId ? { ...passes[0], packId: jobs[0].packId } : (passes[0] ?? { ok: false, reason: "no_observe_job" });
  }
  const ok = passes.every((pass) => pass.ok === true);
  const last = passes[passes.length - 1] ?? {};
  return {
    ...last,
    ok,
    passes,
    packIds: jobs.map((entry) => entry.packId),
    findingIds: passes.map((pass) => pass.findingId).filter(Boolean),
  };
}

async function runObservePass(
  deps: ObserveLoopDeps,
  mission: { id: string; orgId: string; modelProfiles: unknown; impactTierMax: string },
  policy: { destinations?: ObserveDestination[]; budgets?: { maxModelUsd?: number; maxToolCalls?: number }; tools?: string[]; impactTierMax?: string },
  orgSettings: Record<string, unknown>,
  airGap: boolean,
  destinations: ObserveDestination[],
  fixtureOverride: string | null,
  packId: string | null,
): Promise<Record<string, unknown>> {
  const impactTier = policy.impactTierMax ?? mission.impactTierMax;
  const resolved = observeTarget(destinations, { orgLabTargets: orgSettings.labTargets });
  const target = fixtureOverride ? { ...resolved, fixtureId: fixtureOverride } : resolved;
  let severityConfig: SeverityConfig;
  let severityConfigError: string | null = null;
  try {
    severityConfig = observeSeverityConfig(orgSettings);
  } catch (error) {
    severityConfigError = error instanceof Error ? error.message : String(error);
    severityConfig = observeSeverityConfig(undefined, {});
  }
  const severityMatch = resolveSeverity({ status: "validated", fixtureId: target.fixtureId }, severityConfig);
  const available = await listOllamaModels(deps.ollamaUrl);
  const profiles = (mission.modelProfiles ?? {}) as MissionProfiles;
  const modelResolution = observeModelResolution(destinations, target.url, deps.modelResolution);
  const strict = modelResolution === "strict";
  const secrets = await loadOrgProviderSecrets(deps.prisma, mission.orgId);
  const hostedReady = (providerId: string) => credentialConfigured(providerId, process.env, secrets);
  const redResolved = resolveMissionProfile(profiles.red, available, "red", undefined, modelResolution, hostedReady);
  const validatorResolved = resolveMissionProfile(profiles.validator, available, "validator", redResolved.profile.model, modelResolution, hostedReady);

  const redSubstituted = isModelSubstitution(redResolved.resolvedFrom, redResolved.profile.model);
  const validatorSubstituted = isModelSubstitution(validatorResolved.resolvedFrom, validatorResolved.profile.model);
  const substituted = available.length > 0 && (redSubstituted || validatorSubstituted);
  const modelUnavailable = !redResolved.available || !validatorResolved.available;

  await auditAgent(deps, mission.orgId, "agent.observe", {
    role: "red",
    profile: "red",
    host: target.host,
    url: target.url,
    probe: target.probe,
    fixtureId: target.fixtureId,
    ruleId: severityMatch.ruleId,
    packId: packId ?? severityMatch.packId,
    boundPackId: packId,
    severity: severityMatch.severity,
    severitySource: severityMatch.source,
    ...(severityConfigError ? { severityConfigError } : {}),
    providerId: redResolved.profile.providerId,
    model: redResolved.profile.model,
    resolvedFrom: redResolved.resolvedFrom,
    requestedModel: redResolved.resolvedFrom,
    substituted: redSubstituted,
    ollamaAvailable: available,
    status: "started",
  });

  if (profiles.blue) {
    await auditAgent(
      deps,
      mission.orgId,
      "agent.observe",
      { role: "blue", profile: "blue", status: "standby", packId, model: profiles.blue.model, providerId: profiles.blue.providerId },
      BLUE_AGENT,
    );
  }
  if (profiles.fix_eval) {
    await auditAgent(
      deps,
      mission.orgId,
      "agent.observe",
      {
        role: "fix_eval",
        profile: "fix_eval",
        status: "standby",
        packId,
        model: profiles.fix_eval.model,
        providerId: profiles.fix_eval.providerId,
      },
      FIX_EVAL_AGENT,
    );
  }

  if (redResolved.resolvedFrom || validatorResolved.resolvedFrom || (strict && modelUnavailable)) {
    await auditAgent(deps, mission.orgId, "gateway.resolve", {
      profile: "red",
      providerId: redResolved.profile.providerId,
      model: redResolved.profile.model,
      resolvedFrom: redResolved.resolvedFrom,
      validatorModel: validatorResolved.profile.model,
      validatorResolvedFrom: validatorResolved.resolvedFrom,
      substituted,
      status: strict && modelUnavailable ? "rejected" : redResolved.available ? (substituted ? "substituted" : "resolved") : "fallback_unverified",
    });
  }

  if (available.length > 0 && strict && modelUnavailable) {
    await auditAgent(deps, mission.orgId, "agent.error", {
      role: "red",
      profile: "red",
      providerId: redResolved.profile.providerId,
      model: redResolved.profile.model,
      requestedModel: profiles.red?.model ?? null,
      validatorRequestedModel: profiles.validator?.model ?? null,
      status: "failed",
      reason: "model_unavailable",
    });
    return { ok: false, reason: "model_unavailable" };
  }

  const needsLocalModels = [redResolved.profile, validatorResolved.profile].some(
    (profile) => !isHostedProvider(profile.providerId),
  );
  if (!available.length && needsLocalModels) {
    await auditAgent(deps, mission.orgId, "agent.error", {
      role: "red",
      profile: "red",
      providerId: "ollama",
      model: redResolved.profile.model,
      status: "failed",
      reason: "No Ollama models are available on the local host",
    });
    return { ok: false, reason: "no_ollama_models" };
  }

  let dnsOk = false;
  try {
    const dns = await deps.invokeTool("dns.resolve", { name: target.host });
    dnsOk = Boolean(dns.records && String(dns.records).trim());
  } catch (error) {
    await auditAgent(deps, mission.orgId, "agent.error", {
      role: "red",
      profile: "red",
      tool: "dns.resolve",
      host: target.host,
      status: "failed",
      reason: error instanceof Error ? error.message : "dns.resolve failed",
    });
  }

  {
    const stop = await stopReason(deps);
    if (stop) return { ok: false, reason: stop };
  }

  let probeStatus = 0;
  if (target.probe === "dns") {
    // OpenLDAP has no HTTP listener; DNS reachability is the lab observation signal.
    probeStatus = dnsOk ? 200 : 0;
  } else {
    try {
      const http = await deps.invokeTool("http.get", { url: target.url });
      probeStatus = Number(http.status ?? 0);
    } catch (error) {
      await auditAgent(deps, mission.orgId, "agent.error", {
        role: "red",
        profile: "red",
        tool: "http.get",
        url: target.url,
        status: "failed",
        reason: error instanceof Error ? error.message : "http.get failed",
      });
    }
  }

  if ((impactTier === "prove" || impactTier === "remediate") && target.probe !== "dns") {
    try {
      const proved = await deps.invokeTool("http.request", { url: target.url, method: "GET" });
      const provedStatus = Number(proved.status ?? 0);
      if (provedStatus > 0) probeStatus = provedStatus;
      await auditAgent(deps, mission.orgId, "agent.prove", {
        role: "red",
        profile: "red",
        tool: "http.request",
        method: proved.method ?? "GET",
        url: target.url,
        status: provedStatus,
        impactTier,
      });
    } catch (error) {
      await auditAgent(deps, mission.orgId, "agent.error", {
        role: "red",
        profile: "red",
        tool: "http.request",
        url: target.url,
        status: "failed",
        reason: error instanceof Error ? error.message : "http.request failed",
      });
      return { ok: false, reason: "prove_request_failed", probeStatus };
    }
  }

  {
    const stop = await stopReason(deps);
    if (stop) return { ok: false, reason: stop };
  }

  const gateway = (call: GatewayCall) =>
    completeWithOllamaFallback(call, {
      compatibleBase: ollamaChatBase(deps.ollamaUrl),
      ollamaModels: available,
      modelResolution,
      secrets,
      applySecrets: true,
      fetch: async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
        const response = await fetch(url, init);
        return { status: response.status, text: await response.text() };
      },
    });

  try {
    const redCall = await gateway({
      missionId: mission.id,
      profileName: "red",
      profile: redResolved.profile,
      counterpart: validatorResolved.profile,
      airGap,
      prompt: `Observe ${target.url} and report only the reachability / status class.`,
      maxModelUsd: policy.budgets?.maxModelUsd ?? 25,
      spentUsd: 0,
    });
    await auditAgent(deps, mission.orgId, "gateway.complete", {
      profile: "red",
      providerId: redCall.meter.providerId,
      model: redCall.meter.model,
      mode: redCall.mode,
      status: "completed",
      promptHash: redCall.meter.promptHash,
    });
  } catch (error) {
    await auditAgent(deps, mission.orgId, "agent.error", {
      role: "red",
      profile: "red",
      providerId: redResolved.profile.providerId,
      model: redResolved.profile.model,
      status: "failed",
      reason: error instanceof Error ? error.message : "gateway.complete failed",
    });
    if (strict) return { ok: false, reason: "model_completion_failed" };
  }

  {
    const stop = await stopReason(deps);
    if (stop) return { ok: false, reason: stop };
  }

  let claim: Awaited<ReturnType<typeof assessClaim>>;
  try {
    claim = await assessClaim(
      {
        missionId: mission.id,
        orgId: mission.orgId,
        redWorkerId: RED_AGENT,
        validatorWorkerId: VALIDATOR_AGENT,
        url: target.url,
        groundTruth: target.groundTruth,
        fixtureId: target.fixtureId,
        ruleId: severityMatch.ruleId ?? undefined,
        packId: packId ?? severityMatch.packId ?? undefined,
        airGap,
        maxModelUsd: policy.budgets?.maxModelUsd ?? 25,
        spentUsd: 0,
      },
      {
        gateway,
        redProfile: redResolved.profile,
        validatorProfile: validatorResolved.profile,
        severityConfig,
        replay: async (url: string) => {
          if (probeStatus > 0 && (url === target.url || target.probe === "dns")) return { status: probeStatus };
          if (target.probe === "dns") return { status: dnsOk ? 200 : 0 };
          try {
            const result = await deps.invokeTool("http.get", { url });
            return { status: Number(result.status ?? 0) };
          } catch {
            return { status: 0 };
          }
        },
        saveFinding: async (row: Record<string, unknown>) => {
          const posted = await postInternal(deps.apiUrl, deps.serviceSecret, mission.id, "/v1/internal/findings", row);
          if (!posted.ok) throw new Error(`internal findings ${posted.status}: ${posted.text}`);
          await auditAgent(
            deps,
            mission.orgId,
            row.status === "validated" ? "finding.validate" : row.status === "rejected" ? "finding.reject" : "finding.upsert",
            {
              profile: row.status === "validated" ? "validator" : "red",
              role: row.status === "validated" ? "validator" : "red",
              findingId: String(row.id),
              title: String(row.title ?? ""),
              status: String(row.status ?? ""),
              severity: String(row.severity ?? "low"),
            },
            row.status === "validated" ? VALIDATOR_AGENT : RED_AGENT,
            "finding",
            String(row.id),
          );
        },
        saveChain: async (row: Record<string, unknown>) => {
          const posted = await postInternal(deps.apiUrl, deps.serviceSecret, mission.id, "/v1/internal/exploit-chains", row);
          if (!posted.ok) throw new Error(`internal exploit-chains ${posted.status}: ${posted.text}`);
        },
        saveProof: async () => {
          // Lab observe keeps proof metadata on the chain; object store is optional.
        },
      },
    );
  } catch (error) {
    await auditAgent(deps, mission.orgId, "agent.error", {
      role: "red",
      profile: "red",
      status: "failed",
      reason: error instanceof Error ? error.message : "assessClaim failed",
    });
    return { ok: false, reason: "assess_claim_failed", probeStatus };
  }

  await auditAgent(deps, mission.orgId, "agent.observe", {
    role: "red",
    profile: "red",
    status: "completed",
    findingId: claim.findingId,
    claimStatus: claim.status,
    model: claim.meter?.model ?? redResolved.profile.model,
    providerId: claim.meter?.providerId ?? "ollama",
    code: claim.code ?? null,
  });

  return {
    ok: true,
    findingId: claim.findingId,
    claimStatus: claim.status,
    model: claim.meter?.model ?? redResolved.profile.model,
    resolvedFrom: redResolved.resolvedFrom,
    httpStatus: probeStatus,
    fixtureId: target.fixtureId,
  };
}
