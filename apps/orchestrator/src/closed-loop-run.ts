import { runClosedLoop } from "@aidversary/agents";
import {
  completeWithOllamaFallback,
  listOllamaModels,
  ollamaRoot,
  resolveOllamaProfile,
  type GatewayCall,
  type GatewayProfile,
} from "@aidversary/model-gateway";
import { loadLabTargets, resolveObserveTarget, type ObserveDestination } from "@aidversary/lab-catalog";
import { observeModelResolution } from "./model-policy";
import { RED_AGENT, VALIDATOR_AGENT, writeAgentAudit, type ObserveLoopDeps } from "./observe-loop";
import { postInternal } from "./service-token";

export const BLUE_AGENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3";
export const FIX_EVAL_AGENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4";

type MissionProfiles = Partial<Record<"red" | "validator" | "blue" | "fix_eval", GatewayProfile>>;

async function roleUser(prisma: ObserveLoopDeps["prisma"], orgId: string, role: string): Promise<string | null> {
  const row = await prisma.roleAssignment.findFirst({ where: { orgId, role }, select: { userId: true } });
  return row?.userId ?? null;
}

function ollamaChatBase(url: string): string {
  return `${ollamaRoot(url)}/v1`;
}

function successfulStatus(status: number): boolean {
  return status >= 200 && status < 400;
}

export async function runClosedLoopPass(deps: ObserveLoopDeps): Promise<Record<string, unknown>> {
  const mission = await deps.prisma.mission.findUnique({ where: { id: deps.missionId } });
  if (!mission) return { ok: false, reason: "mission_missing" };
  if (mission.status !== "running") return { ok: false, reason: "not_running", status: mission.status };
  if (await deps.isRevoked()) return { ok: false, reason: "revoked" };
  if (deps.isPaused && (await deps.isPaused())) return { ok: false, reason: "paused" };

  const policy = (mission.compiledPolicy ?? {}) as {
    destinations?: ObserveDestination[];
    budgets?: { maxModelUsd?: number };
    tools?: string[];
    impactTierMax?: string;
    approvers?: string[];
  };
  const org = await deps.prisma.org.findUnique({ where: { id: mission.orgId }, select: { settings: true, airGap: true } });
  const orgSettings = (org?.settings ?? {}) as Record<string, unknown>;
  const destinations = policy.destinations ?? [];
  const target = resolveObserveTarget(destinations, {
    targets: loadLabTargets({ env: process.env, orgLabTargets: orgSettings.labTargets }),
    env: process.env,
  });
  const available = await listOllamaModels(deps.ollamaUrl);
  const profiles = (mission.modelProfiles ?? {}) as MissionProfiles;
  const modelResolution = observeModelResolution(destinations, target.url, deps.modelResolution);
  const blueResolved = resolveOllamaProfile(profiles.blue, available, "blue", undefined, modelResolution);
  const fixResolved = resolveOllamaProfile(
    profiles.fix_eval,
    available,
    "fix_eval",
    blueResolved.profile.model,
    modelResolution,
  );

  await writeAgentAudit(deps.prisma, mission.id, mission.orgId, "agent.defend", {
    role: "blue",
    profile: "blue",
    status: "started",
    providerId: blueResolved.profile.providerId,
    model: blueResolved.profile.model,
    fixEvalModel: fixResolved.profile.model,
  }, BLUE_AGENT);

  if (!available.length) {
    await writeAgentAudit(deps.prisma, mission.id, mission.orgId, "agent.error", {
      role: "blue",
      profile: "blue",
      status: "failed",
      reason: "No Ollama models are available on the local host",
    }, BLUE_AGENT);
    return { ok: false, reason: "no_ollama_models" };
  }

  const approvals = await deps.prisma.remediateApproval.findMany({ where: { missionId: mission.id } });
  const approverIds = [...new Set(approvals.map((row) => row.userId))];
  const drafts = await deps.prisma.missionAttachment.count({
    where: { missionId: mission.id, kind: "remediation-draft" },
  });
  const impactTier = policy.impactTierMax ?? mission.impactTierMax;
  let proposed = false;
  if (impactTier === "remediate" && (policy.tools ?? []).includes("change.propose")) {
    try {
      const proposal = await deps.invokeTool("change.propose", {
        url: target.url,
        name: target.host,
        summary: "Propose an in-scope control change. Apply remains out of band.",
      });
      proposed = Boolean(proposal.proposed);
      await writeAgentAudit(deps.prisma, mission.id, mission.orgId, "change.propose", {
        role: "blue",
        profile: "blue",
        tool: "change.propose",
        url: target.url,
        proposed,
        forge: false,
      }, BLUE_AGENT);
    } catch (error) {
      await writeAgentAudit(deps.prisma, mission.id, mission.orgId, "agent.error", {
        role: "blue",
        profile: "blue",
        tool: "change.propose",
        status: "failed",
        reason: error instanceof Error ? error.message : "change.propose failed",
      }, BLUE_AGENT);
      return { ok: false, reason: "change_propose_failed" };
    }
  }

  const redUserId = (await roleUser(deps.prisma, mission.orgId, "red_operator")) ?? mission.createdBy;
  const blueUserId = (await roleUser(deps.prisma, mission.orgId, "blue_analyst")) ?? BLUE_AGENT;
  const findings = await deps.prisma.finding.findMany({
    where: { missionId: mission.id, status: { in: ["validated", "remediating", "retesting", "regressed"] } },
    include: { chains: true },
    orderBy: { createdAt: "asc" },
  });
  if (!findings.length) return { ok: false, reason: "no_open_findings" };

  const gateway = (call: GatewayCall) =>
    completeWithOllamaFallback(call, {
      compatibleBase: ollamaChatBase(deps.ollamaUrl),
      ollamaModels: available,
      modelResolution,
      fetch: async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
        const response = await fetch(url, init);
        return { status: response.status, text: await response.text() };
      },
    });

  const results: Array<Record<string, unknown>> = [];
  for (const finding of findings) {
    if (await deps.isRevoked()) return { ok: false, reason: "revoked", results };
    if (deps.isPaused && (await deps.isPaused())) return { ok: false, reason: "paused", results };
    const chain = finding.chains[0];
    if (!chain) continue;
    const steps = Array.isArray(chain.steps) ? (chain.steps as Array<{ ordinal?: number }>) : [{ ordinal: 0 }];
    const closed = await runClosedLoop(
      {
        missionId: mission.id,
        orgId: mission.orgId,
        findingId: finding.id,
        chainId: chain.id,
        redUserId,
        blueUserId,
        approverIds,
        blueWorkerId: BLUE_AGENT,
        fixEvalWorkerId: FIX_EVAL_AGENT,
        recommendation: finding.summary || `Harden the control for ${finding.title}.`,
        // Dual-lead approval opens the defender window. Replay still decides whether the sink is blocked.
        fixApplied: approverIds.length >= 2 && (drafts > 0 || proposed || impactTier !== "observe"),
        previouslyClosed: finding.status === "closed",
        airGap: true,
        maxModelUsd: policy.budgets?.maxModelUsd ?? 25,
        spentUsd: 0,
        steps: steps.map((step, index) => ({ ordinal: typeof step.ordinal === "number" ? step.ordinal : index })),
      },
      {
        gateway,
        blueProfile: blueResolved.profile,
        fixEvalProfile: fixResolved.profile,
        replay: async () => {
          if (target.probe === "dns") {
            try {
              const dns = await deps.invokeTool("dns.resolve", { name: target.host });
              const reachable = Boolean(dns.records && String(dns.records).trim());
              return { blocked: !reachable };
            } catch {
              return { blocked: true };
            }
          }
          const tool = impactTier === "prove" || impactTier === "remediate" ? "http.request" : "http.get";
          try {
            const replayed = await deps.invokeTool(tool, tool === "http.request" ? { url: target.url, method: "GET" } : { url: target.url });
            return { blocked: !successfulStatus(Number(replayed.status ?? 0)) };
          } catch {
            return { blocked: true };
          }
        },
        benign: async () => {
          try {
            const dns = await deps.invokeTool("dns.resolve", { name: target.host });
            return { ok: Boolean(dns.records && String(dns.records).trim()) };
          } catch {
            return { ok: false };
          }
        },
        setStatus: async (status, closedRetestId) => {
          const now = new Date().toISOString();
          const posted = await postInternal(deps.apiUrl, deps.serviceSecret, mission.id, "/v1/internal/findings", {
            id: finding.id,
            missionId: mission.id,
            status,
            title: finding.title,
            summary: finding.summary,
            severity: finding.severity,
            assetRefs: finding.assetRefs,
            cweIds: finding.cweIds,
            attackTechniques: finding.attackTechniques,
            exploitChainId: finding.exploitChainId ?? chain.id,
            createdByAgentId: finding.createdByAgentId ?? RED_AGENT,
            validatedByAgentId: finding.validatedByAgentId ?? VALIDATOR_AGENT,
            ...(closedRetestId ? { closedRetestId } : finding.closedRetestId ? { closedRetestId: finding.closedRetestId } : {}),
            createdAt: finding.createdAt.toISOString(),
            updatedAt: now,
          });
          if (!posted.ok) throw new Error(`internal findings ${posted.status}: ${posted.text}`);
        },
        saveRetest: async (row) => {
          const posted = await postInternal(deps.apiUrl, deps.serviceSecret, mission.id, "/v1/internal/retests", row);
          if (!posted.ok) throw new Error(`internal retests ${posted.status}: ${posted.text}`);
        },
        audit: async (action, payload) => {
          const actorId = action.startsWith("fix_eval") ? FIX_EVAL_AGENT : BLUE_AGENT;
          await writeAgentAudit(
            deps.prisma,
            mission.id,
            mission.orgId,
            action,
            payload,
            actorId,
            action.startsWith("fix_eval") ? "retest" : "finding",
            String(payload.retestId ?? finding.id),
          );
        },
      },
    );
    results.push({ findingId: finding.id, ...closed });
    if (closed.status === "refused") {
      return { ok: false, reason: closed.code ?? "closed_loop_refused", results };
    }
  }

  await writeAgentAudit(deps.prisma, mission.id, mission.orgId, "agent.defend", {
    role: "fix_eval",
    profile: "fix_eval",
    status: "completed",
    results,
  }, FIX_EVAL_AGENT);

  return {
    ok: true,
    results,
    proposed,
    closed: results.filter((row) => row.status === "closed").length,
  };
}
