import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { createPrismaClient } from "@aidversary/db";
import { findingSchema, retestResultSchema } from "@aidversary/schema";
import { complete } from "@aidversary/model-gateway";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";
import { runClosedLoop } from "../src/index";

const RED_USER = "44444444-4444-4444-8444-444444444444";
const BLUE_USER = "55555555-5555-4555-8555-555555555555";
const LEAD_A = "22222222-2222-4222-8222-222222222222";
const LEAD_B = "33333333-3333-4333-8333-333333333333";
const BLUE_WORKER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee11";
const FIX_WORKER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee22";

describe("closed loop", () => {
  const databaseUrl = process.env.DATABASE_URL;
  const orgId = randomUUID();
  const missionId = randomUUID();
  const findingId = randomUUID();
  const chainId = randomUUID();
  let prisma: ReturnType<typeof createPrismaClient>;

  beforeAll(async () => {
    assertTestDatabase();
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    execFileSync("pnpm", ["--filter", "@aidversary/db", "exec", "prisma", "migrate", "deploy"], {
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: "inherit",
    });
    prisma = createPrismaClient(databaseUrl);
    await prisma.org.create({ data: { id: orgId, name: "Phase 3" } });
    await prisma.mission.create({
      data: {
        id: missionId,
        schemaVersion: "0.1.0",
        orgId,
        name: "Defend lab",
        status: "running",
        impactTierMax: "remediate",
        scope: { assets: [{ kind: "url", value: "http://juice-shop:3000/" }] },
        modelProfiles: {
          red: { providerId: "openai", model: "gpt-5" },
          validator: { providerId: "anthropic", model: "claude-sonnet" },
          blue: { providerId: "gemini", model: "gemini-2.5" },
          fix_eval: { providerId: "ollama", model: "llama" },
        },
        budgets: { maxTargets: 2, maxToolCalls: 5, maxModelUsd: 1, maxSandboxMinutes: 10 },
        createdBy: LEAD_A,
        authorizedBy: LEAD_A,
        killSwitchArmed: true,
      },
    });
    await prisma.finding.create({
      data: {
        id: findingId,
        missionId,
        status: "validated",
        title: "juice-shop-root",
        summary: "Replayed lab observation.",
        severity: "low",
        assetRefs: [{ kind: "url", value: "http://juice-shop:3000/" }],
        exploitChainId: chainId,
        createdByAgentId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
        validatedByAgentId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2",
      },
    });
    await prisma.exploitChain.create({
      data: {
        id: chainId,
        missionId,
        findingId,
        schemaVersion: "0.1.0",
        title: "juice-shop-root",
        preconditions: [],
        steps: [{ ordinal: 0, action: "http.get" }],
        sink: { kind: "http_sink", description: "Lab HTTP response", successCriteria: "response status is successful" },
        impactSummary: "Lab observation only",
        proof: { artifactKeys: [], requestResponseHashes: [] },
        contentHash: "a".repeat(64),
      },
    });
    await prisma.auditEvent.create({
      data: {
        id: randomUUID(),
        orgId,
        missionId,
        actorType: "user",
        actorId: LEAD_A,
        action: "mission.authorize",
        resourceType: "mission",
        resourceId: missionId,
        payload: { result: "authorized" },
      },
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  function deps(fixApplied: boolean, benignOk: boolean) {
    return {
      blueProfile: { providerId: "gemini", model: "gemini-2.5" },
      fixEvalProfile: { providerId: "ollama", model: "llama" },
      gateway: (call: Parameters<typeof complete>[0]) =>
        complete(call, { fetch: async () => ({ status: 200, text: JSON.stringify({ candidates: [{ content: { parts: [{ text: "recommend a lab control" }] } }] }) }) }),
      replay: async () => ({ blocked: fixApplied }),
      benign: async () => ({ ok: benignOk }),
      setStatus: async (status: string, closedRetestId?: string) => {
        await prisma.finding.update({
          where: { id: findingId },
          data: { status, ...(closedRetestId ? { closedRetestId } : {}) },
        });
      },
      saveRetest: async (row: Record<string, unknown>) => {
        const parsed = retestResultSchema.parse(row);
        await prisma.retestResult.create({
          data: {
            id: parsed.id,
            missionId: parsed.missionId,
            exploitChainId: parsed.exploitChainId,
            findingId: parsed.findingId,
            outcome: parsed.outcome,
            replayedStepCount: parsed.replayedStepCount,
            blockedAtOrdinal: parsed.blockedAtOrdinal ?? null,
            proof: parsed.proof as Prisma.InputJsonValue,
            ranByAgentId: parsed.ranByAgentId,
          },
        });
      },
      audit: async (action: string, payload: Record<string, unknown>) => {
        await prisma.auditEvent.create({
          data: {
            id: randomUUID(),
            orgId,
            missionId,
            actorType: "service",
            actorId: action.startsWith("blue") ? BLUE_WORKER : FIX_WORKER,
            action,
            resourceType: "finding",
            resourceId: findingId,
            payload: payload as Prisma.InputJsonValue,
          },
        });
      },
    };
  }

  const base = {
    missionId,
    orgId,
    findingId,
    chainId,
    redUserId: RED_USER,
    blueUserId: BLUE_USER,
    blueWorkerId: BLUE_WORKER,
    fixEvalWorkerId: FIX_WORKER,
    recommendation: "Require the lab response to stay on the scoped host.",
    airGap: false,
    maxModelUsd: 1,
    spentUsd: 0,
    steps: [{ ordinal: 0 }],
  };

  it("refuses one approver and the same red and blue user", async () => {
    const single = await runClosedLoop({ ...base, approverIds: [LEAD_A], fixApplied: true, previouslyClosed: false }, deps(true, true));
    expect(single.code).toBe("FORBIDDEN_SOD");
    expect((await prisma.finding.findUniqueOrThrow({ where: { id: findingId } })).status).toBe("validated");
    const same = await runClosedLoop(
      { ...base, blueUserId: RED_USER, approverIds: [LEAD_A, LEAD_B], fixApplied: true, previouslyClosed: false },
      deps(true, true),
    );
    expect(same.code).toBe("ROLE_COLLISION");
  });

  it("keeps an unfixed or regressing replay open and closes only a blocked regression-free replay", async () => {
    const open = await runClosedLoop({ ...base, approverIds: [LEAD_A, LEAD_B], fixApplied: false, previouslyClosed: false }, deps(false, true));
    expect(open.outcome).toBe("still_reachable");
    expect(open.status).not.toBe("closed");
    expect((await prisma.finding.findUniqueOrThrow({ where: { id: findingId } })).status).toBe("retesting");

    const regression = await runClosedLoop({ ...base, approverIds: [LEAD_A, LEAD_B], fixApplied: true, previouslyClosed: false }, deps(true, false));
    expect(regression.outcome).toBe("still_reachable");
    expect(regression.status).not.toBe("closed");
    const regressRow = await prisma.retestResult.findUniqueOrThrow({ where: { id: regression.retestId } });
    expect(JSON.stringify(regressRow.proof)).toContain("regression: benign request failed");

    const closed = await runClosedLoop({ ...base, approverIds: [LEAD_A, LEAD_B], fixApplied: true, previouslyClosed: false }, deps(true, true));
    expect(closed.outcome).toBe("blocked");
    expect(closed.status).toBe("closed");
    expect(closed.recommendation).toContain("scoped host");
    const finding = await prisma.finding.findUniqueOrThrow({ where: { id: findingId } });
    expect(finding.status).toBe("closed");
    expect(finding.closedRetestId).toBe(closed.retestId);
    findingSchema.parse({
      ...finding,
      assetRefs: finding.assetRefs,
      createdAt: finding.createdAt.toISOString(),
      updatedAt: finding.updatedAt.toISOString(),
    });
    const retest = await prisma.retestResult.findUniqueOrThrow({ where: { id: closed.retestId } });
    expect(retest.outcome).toBe("blocked");
    expect(retest.blockedAtOrdinal).toBe(0);
    expect(retest.replayedStepCount).toBe(1);

    const later = await runClosedLoop({ ...base, approverIds: [LEAD_A, LEAD_B], fixApplied: false, previouslyClosed: true }, deps(false, true));
    expect(later.outcome).toBe("still_reachable");
    expect(later.status).toBe("regressed");
    expect((await prisma.finding.findUniqueOrThrow({ where: { id: findingId } })).status).toBe("regressed");

    const trail = await prisma.auditEvent.findMany({ where: { missionId }, orderBy: { createdAt: "asc" } });
    const actions = trail.map((row) => row.action);
    expect(actions).toContain("mission.authorize");
    expect(actions).toContain("blue.recommend");
    expect(actions).toContain("fix_eval.retest");
    const retestAudit = trail.find((row) => row.action === "fix_eval.retest" && (row.payload as { retestId?: string }).retestId === closed.retestId);
    expect(retestAudit?.payload).toMatchObject({ retestId: closed.retestId, outcome: "blocked", profile: "fix_eval", missionId });
    expect(JSON.stringify(trail)).not.toMatch(/sk-|__OPENAI_KEY__/);
  });
});
