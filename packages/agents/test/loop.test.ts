import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { createPrismaClient } from "@aidversary/db";
import { exploitChainSchema, findingSchema, hashExploitChain } from "@aidversary/schema";
import { complete } from "@aidversary/model-gateway";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";
import { testStack } from "../../../test-support/stack-env.mjs";
import { assessClaim, GROUND_TRUTH_ID, labFixture, proofClient } from "../src/index";

const RED = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
const VALIDATOR = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2";

describe("web adversary loop", () => {
  const databaseUrl = process.env.DATABASE_URL;
  const stack = testStack();
  const orgId = randomUUID();
  const missionId = randomUUID();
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
    await prisma.org.create({ data: { id: orgId, name: "Phase 2", airGap: false } });
    await prisma.mission.create({
      data: {
        id: missionId,
        schemaVersion: "0.1.0",
        orgId,
        name: "Web lab",
        status: "running",
        impactTierMax: "observe",
        scope: { assets: [{ kind: "url", value: labFixture.url }] },
        modelProfiles: {
          red: { providerId: "openai", model: "gpt-5" },
          validator: { providerId: "anthropic", model: "claude-sonnet" },
        },
        budgets: { maxTargets: 2, maxToolCalls: 5, maxModelUsd: 1, maxSandboxMinutes: 10 },
        createdBy: "22222222-2222-4222-8222-222222222222",
        killSwitchArmed: true,
      },
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("validates the seeded lab observation, rejects a claim that does not replay, and keeps secrets out of proof", async () => {
    const client = proofClient(stack.minioUrl, stack.minioUser, stack.minioPassword);
    const bucket = "proofs";
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        if (!(await client.bucketExists(bucket))) await client.makeBucket(bucket, "us-east-1");
        break;
      } catch (error) {
        if (attempt === 19) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    async function persist(url: string, groundTruth: boolean) {
      return assessClaim(
        {
          missionId,
          orgId,
          redWorkerId: RED,
          validatorWorkerId: VALIDATOR,
          url,
          groundTruth,
          airGap: false,
          maxModelUsd: 1,
          spentUsd: 0,
        },
        {
          redProfile: { providerId: "openai", model: "gpt-5" },
          validatorProfile: { providerId: "anthropic", model: "claude-sonnet" },
          gateway: (call) =>
            complete(call, {
              fetch: async () => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content: "status class 2xx sk-should-not-land" } }] }) }),
            }),
          replay: async (target) => ({ status: target === labFixture.url ? 200 : 404 }),
          saveProof: async (key, body) => {
            expect(body).not.toMatch(/sk-/);
            await client.putObject(bucket, key, Buffer.from(body));
          },
          saveFinding: async (row) => {
            findingSchema.parse(row);
            const data = {
              missionId: String(row.missionId),
              status: String(row.status),
              title: String(row.title),
              summary: String(row.summary),
              severity: String(row.severity),
              assetRefs: row.assetRefs as Prisma.InputJsonValue,
              exploitChainId: row.exploitChainId ? String(row.exploitChainId) : null,
              createdByAgentId: row.createdByAgentId ? String(row.createdByAgentId) : null,
              validatedByAgentId: row.validatedByAgentId ? String(row.validatedByAgentId) : null,
            };
            await prisma.finding.upsert({ where: { id: String(row.id) }, create: { id: String(row.id), ...data }, update: data });
          },
          saveChain: async (row) => {
            const parsed = exploitChainSchema.parse(row);
            expect(parsed.contentHash).toBe(hashExploitChain(parsed));
            await prisma.exploitChain.create({
              data: {
                id: parsed.id,
                missionId: parsed.missionId,
                findingId: parsed.findingId,
                schemaVersion: parsed.schemaVersion,
                title: parsed.title,
                preconditions: parsed.preconditions,
                steps: parsed.steps as Prisma.InputJsonValue,
                sink: parsed.sink as Prisma.InputJsonValue,
                impactSummary: parsed.impactSummary,
                proof: parsed.proof as Prisma.InputJsonValue,
                contentHash: parsed.contentHash,
              },
            });
          },
        },
      );
    }
    const validated = await persist(labFixture.url, true);
    expect(validated.status).toBe("validated");
    expect(validated.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(validated.meter).toMatchObject({ missionId, profile: "red", providerId: "openai", model: "gpt-5" });
    expect(JSON.stringify(validated.meter)).not.toContain("sk-");
    const audit = await prisma.auditEvent.create({
      data: {
        id: randomUUID(),
        orgId,
        missionId,
        actorType: "service",
        actorId: "model-gateway",
        action: "gateway.complete",
        resourceType: "mission",
        resourceId: missionId,
        payload: validated.meter as Prisma.InputJsonValue,
      },
    });
    expect(audit.payload).toMatchObject({ profile: "red", providerId: "openai", model: "gpt-5", missionId });
    expect(JSON.stringify(audit.payload)).not.toMatch(/sk-|__OPENAI_KEY__/);
    const stored = await prisma.finding.findUniqueOrThrow({ where: { id: validated.findingId } });
    expect(stored.status).toBe("validated");
    expect(stored.title).toBe(GROUND_TRUTH_ID);
    expect(stored.validatedByAgentId).not.toBe(stored.createdByAgentId);
    const chain = await prisma.exploitChain.findUniqueOrThrow({ where: { id: validated.chainId } });
    expect(chain.contentHash).toBe(validated.contentHash);
    const proof = chain.proof as { artifactKeys: string[]; tokenizedSamples: { status: number } };
    expect(proof.tokenizedSamples.status).toBe(200);
    const object = await client.getObject(bucket, proof.artifactKeys[0]);
    const chunks: Buffer[] = [];
    for await (const chunk of object) chunks.push(Buffer.from(chunk));
    const proofText = Buffer.concat(chunks).toString("utf8");
    expect(proofText).toBe("status:200");
    expect(proofText).not.toMatch(/sk-|api[_-]?key|password/i);

    const rejected = await persist("http://juice-shop:3000/does-not-replay", false);
    expect(rejected.status).toBe("rejected");
    const rejectedRow = await prisma.finding.findUniqueOrThrow({ where: { id: rejected.findingId } });
    expect(rejectedRow.exploitChainId).toBeNull();
    expect(rejectedRow.status).toBe("rejected");

    const collided = await assessClaim(
      {
        missionId,
        orgId,
        redWorkerId: RED,
        validatorWorkerId: RED,
        url: labFixture.url,
        groundTruth: true,
        airGap: false,
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        redProfile: { providerId: "openai", model: "gpt-5" },
        validatorProfile: { providerId: "anthropic", model: "claude-sonnet" },
        gateway: async () => {
          throw new Error("gateway should not run");
        },
        replay: async () => ({ status: 200 }),
        saveFinding: async () => undefined,
        saveChain: async () => undefined,
        saveProof: async () => undefined,
      },
    );
    expect(collided.code).toBe("WORKER_COLLISION");

    const exhausted = await assessClaim(
      {
        missionId,
        orgId,
        redWorkerId: RED,
        validatorWorkerId: VALIDATOR,
        url: labFixture.url,
        groundTruth: true,
        airGap: false,
        maxModelUsd: 0,
        spentUsd: 0,
      },
      {
        redProfile: { providerId: "openai", model: "gpt-5" },
        validatorProfile: { providerId: "anthropic", model: "claude-sonnet" },
        gateway: (call) => complete(call, { fetch: async () => ({ status: 200, text: "{}" }) }),
        replay: async () => ({ status: 200 }),
        saveFinding: async () => undefined,
        saveChain: async () => undefined,
        saveProof: async () => undefined,
      },
    );
    expect(exhausted.code).toBe("BUDGET_EXCEEDED");
    expect(exhausted.status).toBe("failed");
    await prisma.mission.update({ where: { id: missionId }, data: { status: "failed" } });
    const stopped = await prisma.mission.findUniqueOrThrow({ where: { id: missionId } });
    expect(stopped.status).toBe("failed");
  });
});
