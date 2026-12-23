import { randomUUID } from "node:crypto";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { decodeSecretsKey, type AppConfig } from "@aidversary/shared";
import { hashExploitChain } from "@aidversary/schema";
import { readPdfInfo } from "@aidversary/grc";
import { ControlService } from "../src/control.service";
import { createApp } from "../src/create-app";
import { PrismaService } from "../src/prisma.service";
import { seedDev } from "../src/seed";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";

/** Random tenant on a throwaway database: nothing here deletes orgs or touches the audit trigger. */
const ORG = randomUUID();
const USERS = {
  platform_admin: "11111111-1111-4111-8111-111111111111",
  engagement_lead: "22222222-2222-4222-8222-222222222222",
  lead2: "33333333-3333-4333-8333-333333333333",
  red_operator: "44444444-4444-4444-8444-444444444444",
  blue_analyst: "55555555-5555-4555-8555-555555555555",
  validator: "66666666-6666-4666-8666-666666666666",
  fix_evaluator: "77777777-7777-4777-8777-777777777777",
  auditor: "88888888-8888-4888-8888-888888888888",
} as const;

const M1 = randomUUID();
const M2 = randomUUID();
const FINDING = randomUUID();
const CHAIN = randomUUID();
const RETEST = randomUUID();
const RED_AGENT = randomUUID();
const VAL_AGENT = randomUUID();
const NOW = new Date("2026-12-07T03:00:00.000Z");

const SECRET = "sk-test-provider-key-value";

function missionBody(assets: Array<{ kind: string; value: string }> = [{ kind: "host", value: "juice-shop" }]) {
  return {
    name: "Lab web",
    impactTierMax: "observe",
    assets,
    timeWindow: { start: new Date(Date.now() - 3_600_000).toISOString(), end: new Date(Date.now() + 86_400_000).toISOString() },
    modelProfiles: {
      red: { providerId: "ollama", model: "smollm2:135m" },
      validator: { providerId: "ollama", model: "smollm2-fix:135m" },
    },
  };
}

describe("api", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let issuer: Server;
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    assertTestDatabase();
    if (!process.env.DATABASE_URL || !process.env.SECRETS_KEY) {
      throw new Error("DATABASE_URL and SECRETS_KEY are required");
    }
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "test";
    jwk.alg = "RS256";
    jwk.use = "sig";
    issuer = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise<void>((resolve) => issuer.listen(0, "127.0.0.1", resolve));
    const port = (issuer.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    const config: AppConfig = {
      DATABASE_URL: process.env.DATABASE_URL,
      SECRETS_KEY: process.env.SECRETS_KEY,
      secretsKey: decodeSecretsKey(process.env.SECRETS_KEY),
      OIDC_ISSUER: base,
      OIDC_AUDIENCE: "aidversary-api",
      OIDC_CLIENT_ID: "aidversary-console",
      OIDC_JWKS_URI: `${base}/jwks`,
      SERVICE_JWT_SECRET: "test-service-jwt-secret",
      SERVICE_JWT_ISSUER: "aidversary-internal",
      SERVICE_JWT_AUDIENCE: "aidversary-api-internal",
      PORT: 3000,
      CONSOLE_ORIGIN: "http://127.0.0.1:8080",
      SEED_DEV: "false",
    };
    app = await createApp(config);
    prisma = app.get(PrismaService);
    await seedDev(prisma);
    await prisma.org.create({ data: { id: ORG, name: "E2E Lab" } });
    for (const [role, userId] of Object.entries(USERS)) {
      await prisma.member.create({
        data: { id: randomUUID(), orgId: ORG, userId, displayName: role },
      });
      tokens[userId] = await new SignJWT({ org_id: ORG })
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .setSubject(userId)
        .setIssuer(base)
        .setAudience("aidversary-api")
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(privateKey);
    }
    for (const role of ["platform_admin", "engagement_lead", "auditor"] as const) {
      await prisma.roleAssignment.create({
        data: { id: randomUUID(), orgId: ORG, userId: USERS[role], role },
      });
    }
    await prisma.roleAssignment.create({
      data: { id: randomUUID(), orgId: ORG, userId: USERS.lead2, role: "engagement_lead" },
    });
    const scope = {
      assets: [{ kind: "host", value: "juice-shop" }],
      exclusions: [],
      impactTierMax: "observe",
      approvers: [],
      modelProfiles: missionBody().modelProfiles,
    };
    await prisma.mission.create({
      data: {
        id: M1,
        schemaVersion: "0.1.0",
        orgId: ORG,
        name: "Assigned",
        status: "authorized",
        impactTierMax: "observe",
        scope,
        modelProfiles: scope.modelProfiles,
        budgets: { maxTargets: 50, maxToolCalls: 5000, maxModelUsd: 25, maxSandboxMinutes: 120 },
        createdBy: USERS.engagement_lead,
        authorizedBy: USERS.engagement_lead,
        authorizedAt: NOW,
        killSwitchArmed: true,
      },
    });
    await prisma.mission.create({
      data: {
        id: M2,
        schemaVersion: "0.1.0",
        orgId: ORG,
        name: "Unassigned",
        status: "draft",
        impactTierMax: "observe",
        scope,
        modelProfiles: scope.modelProfiles,
        budgets: { maxTargets: 50, maxToolCalls: 5000, maxModelUsd: 25, maxSandboxMinutes: 120 },
        createdBy: USERS.engagement_lead,
        killSwitchArmed: true,
      },
    });
    for (const role of ["red_operator", "blue_analyst", "validator", "fix_evaluator"] as const) {
      await prisma.roleAssignment.create({
        data: { id: randomUUID(), orgId: ORG, userId: USERS[role], role, missionId: M1 },
      });
    }
    await prisma.finding.create({
      data: {
        id: FINDING,
        missionId: M1,
        status: "candidate",
        title: "Lab finding",
        summary: "Seeded claim",
        severity: "low",
        assetRefs: [{ kind: "host", value: "juice-shop" }],
        cweIds: [],
        attackTechniques: [],
        createdByAgentId: RED_AGENT,
      },
    });
    const chain = {
      id: CHAIN,
      missionId: M1,
      findingId: FINDING,
      schemaVersion: "0.1.0" as const,
      title: "Lab path",
      preconditions: [],
      steps: [
        {
          ordinal: 0,
          action: "http.get",
          toolId: "http.get",
          inputSummary: { path: "/" },
          observed: { status: 200 },
          evidenceRefs: [],
          startedAt: NOW.toISOString(),
          endedAt: NOW.toISOString(),
        },
      ],
      sink: { kind: "http_sink" as const, description: "Lab response", successCriteria: "response status" },
      impactSummary: "Lab only",
      proof: { artifactKeys: [], requestResponseHashes: [] },
      createdAt: NOW.toISOString(),
    };
    await prisma.exploitChain.create({
      data: {
        id: CHAIN,
        missionId: M1,
        findingId: FINDING,
        schemaVersion: "0.1.0",
        title: chain.title,
        preconditions: [],
        steps: chain.steps,
        sink: chain.sink,
        impactSummary: chain.impactSummary,
        proof: chain.proof,
        contentHash: hashExploitChain(chain),
        createdAt: NOW,
      },
    });
    await prisma.retestResult.create({
      data: {
        id: RETEST,
        missionId: M1,
        exploitChainId: CHAIN,
        findingId: FINDING,
        outcome: "still_reachable",
        replayedStepCount: 1,
        proof: { artifactKeys: [], requestResponseHashes: [] },
        ranByAgentId: VAL_AGENT,
        createdAt: NOW,
      },
    });
  });

  afterAll(async () => {
    await app?.close();
    issuer?.close();
  });

  function authed(userId: string) {
    const server = app.getHttpServer();
    const headers = { Authorization: `Bearer ${tokens[userId]}`, "X-Org-Id": ORG };
    return {
      get: (path: string) => request(server).get(path).set(headers),
      post: (path: string) => request(server).post(path).set(headers),
      put: (path: string) => request(server).put(path).set(headers),
      patch: (path: string) => request(server).patch(path).set(headers),
      delete: (path: string) => request(server).delete(path).set(headers),
    };
  }

  async function createAuthorized(body: ReturnType<typeof missionBody> = missionBody()) {
    const created = await authed(USERS.engagement_lead).post("/v1/missions").send(body);
    expect(created.status).toBe(201);
    const authorized = await authed(USERS.engagement_lead).post(`/v1/missions/${created.body.id}/authorize`).send({});
    expect(authorized.status).toBe(200);
    return authorized.body as { id: string; status: string; authorizedBy: string };
  }

  it("rejects missing and invalid tokens", async () => {
    const missing = await request(app.getHttpServer()).get(`/v1/orgs/${ORG}`);
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe("UNAUTHORIZED");
    const humanOnInternal = await authed(USERS.engagement_lead).post(`/v1/internal/missions/${M1}/events`).send({ status: "running" });
    expect(humanOnInternal.status).toBe(401);
  });

  it("enforces the endpoint matrix over HTTP", async () => {
    const roles = Object.keys(USERS).filter((role) => role !== "lead2") as Array<keyof typeof USERS>;
    const expectStatus: Record<string, Record<string, number>> = {
      org: { platform_admin: 200, engagement_lead: 200, red_operator: 200, blue_analyst: 200, validator: 200, fix_evaluator: 200, auditor: 200 },
      createMission: { platform_admin: 403, engagement_lead: 201, red_operator: 403, blue_analyst: 403, validator: 403, fix_evaluator: 403, auditor: 403 },
      readAssigned: { platform_admin: 200, engagement_lead: 200, red_operator: 200, blue_analyst: 200, validator: 200, fix_evaluator: 200, auditor: 200 },
      readOther: { platform_admin: 200, engagement_lead: 200, red_operator: 403, blue_analyst: 403, validator: 403, fix_evaluator: 403, auditor: 200 },
      start: { platform_admin: 403, engagement_lead: 409, red_operator: 409, blue_analyst: 409, validator: 403, fix_evaluator: 403, auditor: 403 },
      kill: { platform_admin: 409, engagement_lead: 409, red_operator: 403, blue_analyst: 403, validator: 403, fix_evaluator: 403, auditor: 403 },
      audit: { platform_admin: 200, engagement_lead: 200, red_operator: 403, blue_analyst: 403, validator: 403, fix_evaluator: 403, auditor: 200 },
      finding: { platform_admin: 200, engagement_lead: 200, red_operator: 200, blue_analyst: 200, validator: 200, fix_evaluator: 200, auditor: 200 },
      chain: { platform_admin: 200, engagement_lead: 200, red_operator: 200, blue_analyst: 200, validator: 200, fix_evaluator: 200, auditor: 200 },
      retest: { platform_admin: 200, engagement_lead: 200, red_operator: 200, blue_analyst: 200, validator: 200, fix_evaluator: 200, auditor: 200 },
      controls: { platform_admin: 200, engagement_lead: 200, red_operator: 200, blue_analyst: 200, validator: 200, fix_evaluator: 200, auditor: 200 },
      exportGrc: { platform_admin: 403, engagement_lead: 200, red_operator: 403, blue_analyst: 403, validator: 403, fix_evaluator: 403, auditor: 200 },
      profiles: { platform_admin: 200, engagement_lead: 200, red_operator: 200, blue_analyst: 200, validator: 200, fix_evaluator: 200, auditor: 200 },
      writeProfiles: { platform_admin: 200, engagement_lead: 200, red_operator: 403, blue_analyst: 403, validator: 403, fix_evaluator: 403, auditor: 403 },
      usage: { platform_admin: 200, engagement_lead: 200, red_operator: 403, blue_analyst: 403, validator: 403, fix_evaluator: 403, auditor: 200 },
      members: { platform_admin: 201, engagement_lead: 403, red_operator: 403, blue_analyst: 403, validator: 403, fix_evaluator: 403, auditor: 403 },
    };
    for (const role of roles) {
      const http = authed(USERS[role]);
      expect((await http.get(`/v1/orgs/${ORG}`)).status, role).toBe(expectStatus.org[role]);
      expect((await http.get(`/v1/missions/${M1}`)).status, role).toBe(expectStatus.readAssigned[role]);
      expect((await http.get(`/v1/missions/${M2}`)).status, role).toBe(expectStatus.readOther[role]);
      expect((await http.post(`/v1/missions/${M1}/start`).send({})).status, role).toBe(expectStatus.start[role]);
      expect((await http.post(`/v1/missions/${M1}/kill`).send({})).status, role).toBe(expectStatus.kill[role]);
      expect((await http.get(`/v1/missions/${M1}/audit`)).status, role).toBe(expectStatus.audit[role]);
      expect((await http.get(`/v1/findings/${FINDING}`)).status, role).toBe(expectStatus.finding[role]);
      expect((await http.get(`/v1/exploit-chains/${CHAIN}`)).status, role).toBe(expectStatus.chain[role]);
      expect((await http.get(`/v1/retests/${RETEST}`)).status, role).toBe(expectStatus.retest[role]);
      expect((await http.get(`/v1/missions/${M1}/controls`)).status, role).toBe(expectStatus.controls[role]);
      expect((await http.post(`/v1/missions/${M1}/exports/grc`).send({})).status, role).toBe(expectStatus.exportGrc[role]);
      expect((await http.get(`/v1/orgs/${ORG}/model-profiles`)).status, role).toBe(expectStatus.profiles[role]);
      expect((await http.get(`/v1/orgs/${ORG}/usage`)).status, role).toBe(expectStatus.usage[role]);
    }
    const adminStart = await authed(USERS.platform_admin).post(`/v1/missions/${M1}/start`).send({});
    expect(adminStart.body.error.code).toBe("FORBIDDEN_SOD");
    const adminApprove = await authed(USERS.platform_admin).post(`/v1/missions/${M1}/remediate/approve`).send({});
    expect(adminApprove.status).toBe(403);
    expect(adminApprove.body.error.code).toBe("FORBIDDEN_SOD");
    const redOtherFinding = await authed(USERS.red_operator).get(`/v1/missions/${M2}/findings`);
    expect(redOtherFinding.status).toBe(403);
    const created = await authed(USERS.engagement_lead).post("/v1/missions").send(missionBody());
    expect(created.status).toBe(expectStatus.createMission.engagement_lead);
    const deniedCreate = await authed(USERS.platform_admin).post("/v1/missions").send(missionBody());
    expect(deniedCreate.status).toBe(403);
    expect(deniedCreate.body.error.code).toBe("FORBIDDEN");
    const member = await authed(USERS.platform_admin).post(`/v1/orgs/${ORG}/members`).send({
      userId: "99999999-9999-4999-8999-999999999999",
      displayName: "Extra",
    });
    expect(member.status).toBe(expectStatus.members.platform_admin);
    const profiles = await authed(USERS.engagement_lead).put(`/v1/orgs/${ORG}/model-profiles`).send({
      red: { providerId: "ollama", model: "smollm2:135m" },
      validator: { providerId: "ollama", model: "smollm2-fix:135m" },
    });
    expect(profiles.status).toBe(200);
    const redWrite = await authed(USERS.red_operator).put(`/v1/orgs/${ORG}/model-profiles`).send({});
    expect(redWrite.status).toBe(403);
  });

  it("records create and authorize, and fails closed on an over-broad scope", async () => {
    const created = await authed(USERS.engagement_lead).post("/v1/missions").send(missionBody());
    expect(created.status).toBe(201);
    expect(created.body.status).toBe("draft");
    const authorized = await authed(USERS.engagement_lead).post(`/v1/missions/${created.body.id}/authorize`).send({});
    expect(authorized.status).toBe(200);
    expect(authorized.body.status).toBe("authorized");
    expect(authorized.body.authorizedBy).toBe(USERS.engagement_lead);
    const audit = await authed(USERS.auditor).get(`/v1/missions/${created.body.id}/audit`);
    const actions = audit.body.items.map((item: { action: string }) => item.action);
    expect(actions).toEqual(expect.arrayContaining(["mission.create", "mission.authorize"]));

    const broad = await authed(USERS.engagement_lead)
      .post("/v1/missions")
      .send(missionBody([{ kind: "cidr", value: "0.0.0.0/0" }]));
    expect(broad.status).toBe(201);
    const refused = await authed(USERS.engagement_lead).post(`/v1/missions/${broad.body.id}/authorize`).send({});
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe("SCOPE_INVALID");
    const stillDraft = await authed(USERS.engagement_lead).get(`/v1/missions/${broad.body.id}`);
    expect(stillDraft.body.status).toBe("draft");

    const patched = await authed(USERS.red_operator).patch(`/v1/missions/${broad.body.id}`).send({ name: "nope" });
    expect(patched.status).toBe(403);
  });

  it("rejects a single remediate approver and red plus blue on one mission", async () => {
    const created = await createAuthorized();
    const findingId = randomUUID();
    await prisma.finding.create({
      data: {
        id: findingId,
        missionId: created.id,
        status: "validated",
        title: "juice-shop-root",
        summary: "Replayed lab observation.",
        severity: "low",
        assetRefs: [{ kind: "url", value: "http://juice-shop:3000/" }],
        createdByAgentId: RED_AGENT,
        validatedByAgentId: VAL_AGENT,
      },
    });
    const first = await authed(USERS.engagement_lead).post(`/v1/missions/${created.id}/remediate/approve`).send({});
    expect(first.status).toBe(403);
    expect(first.body.error.code).toBe("FORBIDDEN_SOD");
    const early = await authed(USERS.engagement_lead).post(`/v1/missions/${created.id}/start`).send({ side: "blue" });
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe("FORBIDDEN_SOD");
    const unchanged = await prisma.finding.findUniqueOrThrow({ where: { id: findingId } });
    expect(unchanged.status).toBe("validated");
    const again = await authed(USERS.engagement_lead).post(`/v1/missions/${created.id}/remediate/approve`).send({});
    expect(again.status).toBe(403);
    expect(again.body.error.code).toBe("FORBIDDEN_SOD");
    const second = await authed(USERS.lead2).post(`/v1/missions/${created.id}/remediate/approve`).send({});
    expect(second.status).toBe(200);
    expect(second.body.approved).toBe(true);
    expect(second.body.approverIds).toHaveLength(2);
    const defender = await authed(USERS.engagement_lead).post(`/v1/missions/${created.id}/start`).send({ side: "blue" });
    expect(defender.status).toBe(200);

    const clash = await authed(USERS.platform_admin).put(`/v1/orgs/${ORG}/roles`).send({
      userId: USERS.red_operator,
      role: "blue_analyst",
      missionId: M1,
    });
    expect(clash.status).toBe(403);
    expect(clash.body.error.code).toBe("FORBIDDEN_SOD");
  });

  it("stores provider keys as ciphertext and never echoes the secret", async () => {
    const created = await authed(USERS.engagement_lead).post(`/v1/orgs/${ORG}/provider-keys`).send({
      providerId: "openai",
      name: "lab",
      secret: SECRET,
    });
    expect(created.status).toBe(201);
    expect(JSON.stringify(created.body)).not.toContain(SECRET);
    expect(created.body.ciphertext).toBeUndefined();
    const listed = await authed(USERS.engagement_lead).get(`/v1/orgs/${ORG}/provider-keys`);
    expect(listed.status).toBe(200);
    expect(listed.body.items.some((item: { id: string }) => item.id === created.body.id)).toBe(true);
    expect(JSON.stringify(listed.body)).not.toContain(SECRET);
    expect(listed.body.items.find((item: { id: string }) => item.id === created.body.id)?.ciphertext).toBeUndefined();
    const stored = await prisma.providerKey.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.ciphertext).not.toContain(SECRET);
    const removed = await authed(USERS.platform_admin).delete(`/v1/orgs/${ORG}/provider-keys/${created.body.id}`);
    expect(removed.status).toBe(204);
    const red = await authed(USERS.red_operator).post(`/v1/orgs/${ORG}/provider-keys`).send({
      providerId: "openai",
      name: "nope",
      secret: SECRET,
    });
    expect(red.status).toBe(403);
  });

  it("lists sandboxes, lab targets, chains, proofs, compensating notes, and detection exports", async () => {
    await prisma.mission.update({ where: { id: M1 }, data: { status: "running" } });
    const sandboxes = await authed(USERS.engagement_lead).get(`/v1/orgs/${ORG}/sandboxes`);
    expect(sandboxes.status).toBe(200);
    expect(sandboxes.body.source).toBe("mission-derived");
    expect(sandboxes.body.items.some((item: { missionId: string }) => item.missionId === M1)).toBe(true);
    expect(sandboxes.body.items[0]?.identity).toBe("hmac-worker-token");
    expect(sandboxes.body.items[0]?.source).toBe("mission-derived");
    const gateway = await authed(USERS.engagement_lead).get("/v1/gateway/status");
    expect(gateway.status).toBe(200);
    expect(gateway.body.surface).toBe("gateway");
    expect(gateway.body.local).toBe(true);
    const ollamaModels = await authed(USERS.engagement_lead).get("/v1/ollama/models");
    expect(ollamaModels.status).toBe(200);
    expect(Array.isArray(ollamaModels.body.models)).toBe(true);
    expect(typeof ollamaModels.body.ok).toBe("boolean");
    expect((await authed(USERS.red_operator).get("/v1/ollama/models")).status).toBe(403);
    const inventory = await authed(USERS.engagement_lead).get("/v1/providers/inventory");
    expect(inventory.status).toBe(200);
    expect(Array.isArray(inventory.body.providers)).toBe(true);
    expect(inventory.body.providers.some((row: { id: string }) => row.id === "ollama")).toBe(true);
    expect(inventory.body.providers.some((row: { id: string }) => row.id === "local")).toBe(true);
    const openai = inventory.body.providers.find((row: { id: string }) => row.id === "openai");
    expect(openai?.available === false || openai?.available === true).toBe(true);
    if (openai && !openai.available) {
      expect(openai.lockedReason).toMatch(/API key/i);
    }
    expect(JSON.stringify(inventory.body)).not.toMatch(/sk-[A-Za-z0-9]/);
    expect((await authed(USERS.red_operator).get("/v1/providers/inventory")).status).toBe(403);
    const broker = await authed(USERS.engagement_lead).get("/v1/broker/status");
    expect(broker.status).toBe(200);
    expect(broker.body.allowlists.red_operator.observe).toContain("http.get");
    expect(broker.body.allowlists.red_operator.prove).toContain("http.request");
    expect(broker.body.allowlists.red_operator.remediate).toContain("change.propose");
    const spiffe = await authed(USERS.engagement_lead).get("/v1/identity/workloads");
    expect(spiffe.status).toBe(200);
    expect(spiffe.body.surface).toBe("spiffe");
    for (const feature of ["helm", "appliance", "rf", "auto"]) {
      const removed = await authed(USERS.engagement_lead).get(`/v1/deploy/${feature}/status`);
      expect(removed.status).toBe(404);
    }
    const compose = await authed(USERS.engagement_lead).get("/v1/deploy/compose/status");
    expect(compose.status).toBe(200);
    expect(compose.body.surface).toBe("compose");
    const openshell = await authed(USERS.engagement_lead).get("/v1/deploy/openshell/status");
    expect(openshell.status).toBe(200);
    expect(openshell.body.surface).toBe("openshell");
    const roe = await authed(USERS.engagement_lead).get("/v1/governance/roe/status");
    expect(roe.status).toBe(200);
    expect(roe.body.available).toBe(true);
    expect(roe.body.status).toBe("ready");
    const vector = await authed(USERS.engagement_lead).get("/v1/governance/vector/status");
    expect(vector.status).toBe(200);
    expect(vector.body.available).toBe(true);
    expect(vector.body.status).toBe("ready");
    expect(vector.body.packCount).toBeGreaterThan(0);
    const oidc = await authed(USERS.engagement_lead).get("/v1/identity/oidc/status");
    expect(oidc.status).toBe(200);
    expect(oidc.body.surface).toBe("oidc");
    expect(oidc.body.issuer).toMatch(/^http/);
    const packs = await authed(USERS.red_operator).get("/v1/packs");
    expect(packs.status).toBe(200);
    expect(packs.body.items.some((item: { id: string }) => item.id === "directory-bind")).toBe(true);
    const bound = await authed(USERS.engagement_lead).post(`/v1/missions/${M1}/packs`).send({ packId: "directory-bind" });
    expect(bound.status).toBe(201);
    expect(bound.body.pack.id).toBe("directory-bind");
    const missionPacks = await authed(USERS.auditor).get(`/v1/missions/${M1}/packs`);
    expect(missionPacks.status).toBe(200);
    expect(missionPacks.body.items.some((item: { packId: string }) => item.packId === "directory-bind")).toBe(true);
    const draft = await authed(USERS.blue_analyst).post(`/v1/missions/${M1}/remediate/draft`).send({});
    expect(draft.status).toBe(201);
    expect(draft.body.forge).toBe(false);
    expect(draft.body.contentText).toMatch(/Local draft only/);
    expect(draft.body.contentText).not.toMatch(/playbook/i);
    expect((await authed(USERS.red_operator).get("/v1/gateway/status")).status).toBe(403);
    const lab = await authed(USERS.red_operator).get("/v1/lab/targets");
    expect(lab.status).toBe(200);
    expect(lab.body.items.some((item: { id: string }) => item.id === "juice-shop")).toBe(true);
    const chains = await authed(USERS.auditor).get(`/v1/missions/${M1}/exploit-chains`);
    expect(chains.status).toBe(200);
    expect(chains.body.items.some((item: { id: string; sinkKind: string | null }) => item.id === CHAIN)).toBe(true);
    expect(JSON.stringify(chains.body)).not.toMatch(/playbook/i);
    const retests = await authed(USERS.auditor).get(`/v1/missions/${M1}/retests`);
    expect(retests.status).toBe(200);
    expect(retests.body.items.some((item: { id: string }) => item.id === RETEST)).toBe(true);
    const proofs = await authed(USERS.auditor).get(`/v1/proofs?orgId=${ORG}`);
    expect(proofs.status).toBe(200);
    expect(proofs.body.items.some((item: { id: string }) => item.id === CHAIN)).toBe(true);
    await prisma.finding.update({ where: { id: FINDING }, data: { status: "validated" } });
    const compensate = await authed(USERS.engagement_lead)
      .put(`/v1/missions/${M1}/controls/compensating`)
      .send({ findingId: FINDING, note: "Lab-only limit accepted for the window.", owner: "lab-owner" });
    expect(compensate.status).toBe(200);
    expect(compensate.body.status).toBe("compensating");
    await prisma.finding.update({ where: { id: FINDING }, data: { status: "candidate" } });
    const rules = await authed(USERS.blue_analyst).get("/v1/detection/rules");
    expect(rules.status).toBe(200);
    expect(rules.body.items.length).toBeGreaterThan(0);
    const replay = await authed(USERS.engagement_lead)
      .post("/v1/detection/replay")
      .send({ lines: ["juice-shop-root", "noise"] });
    expect(replay.status).toBe(200);
    expect(replay.body.detectRate).toBeCloseTo(0.5);
    const ocsf = await authed(USERS.auditor).post("/v1/detection/export/ocsf").send({ lines: ["directory-bind"] });
    expect(ocsf.status).toBe(200);
    expect(ocsf.body.items[0]?.class_name).toBe("Detection Finding");
    const sarif = await authed(USERS.auditor).post("/v1/detection/export/sarif").send({ lines: ["directory-bind"] });
    expect(sarif.status).toBe(200);
    expect(sarif.body.version).toBe("2.1.0");
    const ingested = await authed(USERS.blue_analyst).post("/v1/detection/ingest/sarif").send(sarif.body);
    expect(ingested.status).toBe(200);
    expect(ingested.body.resultCount).toBe(1);
    expect(ingested.body.labMatched).toBe(1);
    const templates = await authed(USERS.engagement_lead).get("/v1/templates/roe");
    expect(templates.status).toBe(200);
    expect(templates.body.items.length).toBeGreaterThan(0);
    const stored = await authed(USERS.engagement_lead)
      .post(`/v1/missions/${M1}/attachments`)
      .send({ kind: "roe", title: "Lab RoE", templateId: templates.body.items[0].id });
    expect(stored.status).toBe(201);
    expect(stored.body.contentHash).toMatch(/^[a-f0-9]{64}$/);
    const listed = await authed(USERS.auditor).get(`/v1/missions/${M1}/attachments?kind=roe`);
    expect(listed.status).toBe(200);
    expect(listed.body.items.some((item: { id: string }) => item.id === stored.body.id)).toBe(true);
    const dpa = await authed(USERS.engagement_lead)
      .post(`/v1/orgs/${ORG}/attachments`)
      .send({ kind: "dpa", title: "Org DPA", contentText: "# DPA\n\nLocal sketch only.\n" });
    expect(dpa.status).toBe(201);
    expect((await authed(USERS.red_operator).get("/v1/templates/dpa")).status).toBe(403);
    await prisma.mission.update({ where: { id: M1 }, data: { status: "authorized" } });
  });

  it("finishes pack bind, org audit search, eval run, and mission SARIF findings on a multi-agent mission", async () => {
    const created = await authed(USERS.engagement_lead)
      .post("/v1/missions")
      .send({
        ...missionBody([
          { kind: "host", value: "juice-shop" },
          { kind: "host", value: "directory" },
        ]),
        name: "Multi-agent vectors",
        modelProfiles: {
          red: { providerId: "ollama", model: "smollm2:135m" },
          validator: { providerId: "ollama", model: "smollm2-fix:135m" },
          blue: { providerId: "ollama", model: "smollm2-blue:135m" },
          fix_eval: { providerId: "ollama", model: "smollm2-fixeval:135m" },
        },
      });
    expect(created.status).toBe(201);
    const missionId = created.body.id as string;
    const bound = await authed(USERS.engagement_lead).post(`/v1/missions/${missionId}/packs`).send({ packId: "directory-bind" });
    expect(bound.status).toBe(201);
    const listed = await authed(USERS.auditor).get(`/v1/missions/${missionId}/packs`);
    expect(listed.body.items.some((item: { packId: string }) => item.packId === "directory-bind")).toBe(true);
    const roe = await authed(USERS.engagement_lead)
      .post(`/v1/missions/${missionId}/attachments`)
      .send({ kind: "roe", title: "Multi-agent RoE", templateId: "roe-lab-observe" });
    expect(roe.status).toBe(201);
    const viewed = await authed(USERS.auditor).get(`/v1/attachments/${roe.body.id}`);
    expect(viewed.status).toBe(200);
    expect(viewed.body.contentText).toMatch(/lab observe/i);
    const dpa = await authed(USERS.engagement_lead)
      .post(`/v1/orgs/${ORG}/attachments`)
      .send({ kind: "dpa", title: "Multi-agent DPA", templateId: "dpa-lab-local" });
    expect(dpa.status).toBe(201);
    const orgAttachments = await authed(USERS.auditor).get(`/v1/orgs/${ORG}/attachments?kind=dpa`);
    expect(orgAttachments.body.items.some((item: { id: string }) => item.id === dpa.body.id)).toBe(true);
    const audit = await authed(USERS.auditor).get(`/v1/orgs/${ORG}/audit?q=pack.bind&missionId=${missionId}`);
    expect(audit.status).toBe(200);
    expect(audit.body.items.some((item: { action: string; missionId: string }) => item.action === "pack.bind" && item.missionId === missionId)).toBe(
      true,
    );
    expect((await authed(USERS.red_operator).get(`/v1/orgs/${ORG}/audit`)).status).toBe(403);
    const evalStatus = await authed(USERS.engagement_lead).get("/v1/eval/status");
    expect(evalStatus.status).toBe(200);
    expect(evalStatus.body.results?.length).toBeGreaterThan(0);
    expect(evalStatus.body.results.every((row: { ok: boolean }) => row.ok)).toBe(true);
    const evalRun = await authed(USERS.auditor).post("/v1/eval/run").send({});
    expect(evalRun.status).toBe(200);
    expect(evalRun.body.status).toBe("ready");
    const sarif = await authed(USERS.auditor).post("/v1/detection/export/sarif").send({ lines: ["directory-bind"] });
    const ingested = await authed(USERS.blue_analyst)
      .post("/v1/detection/ingest/sarif")
      .send({ ...sarif.body, missionId });
    expect(ingested.status).toBe(200);
    expect(ingested.body.findings.length).toBe(1);
    expect(ingested.body.queue[0]?.status).toBe("candidate");
    const findings = await authed(USERS.auditor).get(`/v1/missions/${missionId}/findings`);
    expect(findings.body.items.some((item: { id: string; status: string }) => item.id === ingested.body.findings[0].id && item.status === "candidate")).toBe(
      true,
    );
  });

  it("lists agent roster and org-wide GRC controls", async () => {
    const agents = await authed(USERS.engagement_lead).get(`/v1/missions/${M1}/agents`);
    expect(agents.status).toBe(200);
    expect(agents.body.items.some((item: { id: string }) => item.id === RED_AGENT)).toBe(true);
    const orgAgents = await authed(USERS.engagement_lead).get(`/v1/orgs/${ORG}/agents`);
    expect(orgAgents.status).toBe(200);
    expect(orgAgents.body.items.some((item: { id: string; missionId: string }) => item.id === RED_AGENT && item.missionId === M1)).toBe(
      true,
    );
    await prisma.controlImpactRecord.create({
      data: {
        id: randomUUID(),
        missionId: M1,
        findingId: FINDING,
        framework: "nist-csf-2.0",
        controlIds: ["PR.DS-1"],
        status: "failing",
        evidenceHashes: [],
      },
    });
    const controls = await authed(USERS.auditor).get(`/v1/orgs/${ORG}/controls`);
    expect(controls.status).toBe(200);
    expect(controls.body.items.some((item: { controlIds: string[] }) => item.controlIds.includes("PR.DS-1"))).toBe(true);
  });

  it("exports a failing record before retest and a passing record only after a blocked retest", async () => {
    const created = await createAuthorized();
    const findingId = randomUUID();
    const chainId = randomUUID();
    const chain = {
      id: chainId,
      missionId: created.id,
      findingId,
      schemaVersion: "0.1.0" as const,
      title: "juice-shop-root",
      preconditions: [],
      steps: [
        {
          ordinal: 0,
          action: "http.get",
          toolId: "http.get",
          inputSummary: { path: "/" },
          observed: { status: 200 },
          evidenceRefs: [],
          startedAt: NOW.toISOString(),
          endedAt: NOW.toISOString(),
        },
      ],
      sink: { kind: "http_sink" as const, description: "Lab response", successCriteria: "response status" },
      impactSummary: "Lab only",
      proof: { artifactKeys: [], requestResponseHashes: [] },
      createdAt: NOW.toISOString(),
    };
    await prisma.finding.create({
      data: {
        id: findingId,
        missionId: created.id,
        status: "validated",
        title: "juice-shop-root",
        summary: "Replayed lab observation.",
        severity: "low",
        assetRefs: [{ kind: "url", value: "http://juice-shop:3000/" }],
        exploitChainId: chainId,
        createdByAgentId: RED_AGENT,
        validatedByAgentId: VAL_AGENT,
      },
    });
    await prisma.exploitChain.create({
      data: {
        id: chainId,
        missionId: created.id,
        findingId,
        schemaVersion: "0.1.0",
        title: chain.title,
        preconditions: [],
        steps: chain.steps,
        sink: chain.sink,
        impactSummary: chain.impactSummary,
        proof: chain.proof,
        contentHash: hashExploitChain(chain),
      },
    });
    const open = await authed(USERS.engagement_lead).post(`/v1/missions/${created.id}/exports/grc`).send({ owner: "lab-owner" });
    expect(open.status).toBe(200);
    expect(open.body.catalogVersion).toBe("2.0");
    expect(open.body.framework).toBe("nist-csf-2.0");
    expect(open.body.controls.some((row: { status: string }) => row.status === "passing")).toBe(false);
    expect(open.body.controls.some((row: { status: string }) => row.status === "failing")).toBe(true);
    expect(JSON.stringify(open.body)).not.toMatch(/certified|SOC 2 compliant/i);
    const redExport = await authed(USERS.red_operator).post(`/v1/missions/${created.id}/exports/grc`).send({});
    expect(redExport.status).toBe(403);
    const auditorPatch = await authed(USERS.auditor).patch(`/v1/missions/${created.id}`).send({ name: "nope" });
    expect(auditorPatch.status).toBe(403);

    const retestId = randomUUID();
    await prisma.retestResult.create({
      data: {
        id: retestId,
        missionId: created.id,
        exploitChainId: chainId,
        findingId,
        outcome: "blocked",
        replayedStepCount: 1,
        blockedAtOrdinal: 0,
        proof: { artifactKeys: [], requestResponseHashes: [], notes: "regression-freedom: benign request succeeded" },
        ranByAgentId: VAL_AGENT,
      },
    });
    await prisma.finding.update({ where: { id: findingId }, data: { status: "closed", closedRetestId: retestId } });
    const closed = await authed(USERS.auditor).post(`/v1/missions/${created.id}/exports/grc`).send({ owner: "lab-owner" });
    expect(closed.status).toBe(200);
    const passing = closed.body.controls.find((row: { status: string }) => row.status === "passing");
    expect(passing.retestResultId).toBe(retestId);
    expect(passing.chainHash).toBe(hashExploitChain(chain));
    expect(closed.body.catalogVersion).toBe("2.0");
    const pdf = Buffer.from(closed.body.pdfBase64, "base64");
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(readPdfInfo(pdf, "Subject")).toBe(hashExploitChain(chain));
    expect(readPdfInfo(pdf, "Title")).toContain("2.0");
    const profiles = await authed(USERS.engagement_lead).put(`/v1/orgs/${ORG}/model-profiles`).send({
      red: { providerId: "ollama", model: "smollm2:135m" },
      validator: { providerId: "ollama", model: "smollm2-fix:135m" },
      grc: { providerId: "ollama", model: "smollm2:135m" },
    });
    expect(profiles.status).toBe(200);
    expect(profiles.body.grc).toEqual({ providerId: "ollama", model: "smollm2:135m" });
  });

  it("kills a running mission, writes the audit event, and rejects a second kill", async () => {
    await prisma.mission.update({ where: { id: M2 }, data: { status: "running" } });
    const killed = await authed(USERS.platform_admin).post(`/v1/missions/${M2}/kill`).send({});
    expect(killed.status).toBe(200);
    expect(killed.body.status).toBe("killed");
    const audit = await authed(USERS.auditor).get(`/v1/missions/${M2}/audit`);
    expect(audit.body.items.some((item: { action: string }) => item.action === "kill_switch")).toBe(true);
    const again = await authed(USERS.engagement_lead).post(`/v1/missions/${M2}/kill`).send({});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("CONFLICT_STATE");
    await expect(prisma.auditEvent.update({ where: { id: audit.body.items[0].id }, data: { action: "tamper" } })).rejects.toThrow(/append-only/);
  });

  it("answers malformed ids with 404 instead of an internal error", async () => {
    const lead = authed(USERS.engagement_lead);
    for (const path of ["/v1/missions/not-a-uuid", "/v1/missions/not-a-uuid/findings", "/v1/findings/not-a-uuid", "/v1/missions/not-a-uuid/agent-map"]) {
      const response = await lead.get(path);
      expect(response.status, path).toBe(404);
      expect(response.body.error.code).toBe("NOT_FOUND");
    }
    expect((await lead.post("/v1/missions/not-a-uuid/kill").send({})).status).toBe(404);
    expect((await lead.delete(`/v1/orgs/${ORG}/provider-keys/not-a-uuid`)).status).toBe(404);
  });

  it("reports an unreachable runner as 503 and lets a stuck kill be retried", async () => {
    const control = app.get(ControlService) as unknown as { config: { ORCHESTRATOR_URL?: string } };
    const mission = await createAuthorized();
    const started = await authed(USERS.engagement_lead).post(`/v1/missions/${mission.id}/start`).send({});
    expect(started.status).toBe(409);
    control.config.ORCHESTRATOR_URL = "http://127.0.0.1:1";
    try {
      const down = await authed(USERS.engagement_lead).post(`/v1/missions/${mission.id}/start`).send({});
      expect(down.status).toBe(503);
      expect(down.body.error.code).toBe("RUNNER_UNAVAILABLE");
      await prisma.mission.update({ where: { id: mission.id }, data: { status: "running" } });
      const firstKill = await authed(USERS.engagement_lead).post(`/v1/missions/${mission.id}/kill`).send({});
      expect(firstKill.status).toBe(503);
      expect((await prisma.mission.findUniqueOrThrow({ where: { id: mission.id } })).status).toBe("kill_requested");
      const retry = await authed(USERS.engagement_lead).post(`/v1/missions/${mission.id}/kill`).send({});
      expect(retry.status).toBe(503);
      const orgKill = await authed(USERS.platform_admin).post(`/v1/orgs/${ORG}/kill`).send({});
      expect(orgKill.status).toBe(503);
      expect(orgKill.body.error.details.failed).toContain(mission.id);
    } finally {
      delete control.config.ORCHESTRATOR_URL;
      await prisma.mission.update({ where: { id: mission.id }, data: { status: "killed" } });
    }
  });

  it("marks a resumed mission running before the runner re-queues its pass, and stays paused if the runner fails", async () => {
    const control = app.get(ControlService) as unknown as { config: { ORCHESTRATOR_URL?: string } };
    const mission = await createAuthorized();
    await prisma.mission.update({ where: { id: mission.id }, data: { status: "paused" } });
    const seen: string[] = [];
    let fail = false;
    const runner = createServer(async (req, res) => {
      if (req.url?.endsWith("/resume")) {
        seen.push((await prisma.mission.findUniqueOrThrow({ where: { id: mission.id } })).status);
      }
      res.writeHead(fail ? 500 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(fail ? { error: "boom" } : { resumed: true }));
    });
    await new Promise<void>((resolve) => runner.listen(0, "127.0.0.1", resolve));
    control.config.ORCHESTRATOR_URL = `http://127.0.0.1:${(runner.address() as AddressInfo).port}`;
    try {
      const resumed = await authed(USERS.engagement_lead).post(`/v1/missions/${mission.id}/start`).send({});
      expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
      expect(resumed.body.status).toBe("running");
      expect(seen).toEqual(["running"]);

      await prisma.mission.update({ where: { id: mission.id }, data: { status: "paused" } });
      fail = true;
      const refused = await authed(USERS.engagement_lead).post(`/v1/missions/${mission.id}/start`).send({});
      expect(refused.status).toBe(409);
      expect((await prisma.mission.findUniqueOrThrow({ where: { id: mission.id } })).status).toBe("paused");
    } finally {
      delete control.config.ORCHESTRATOR_URL;
      runner.close();
      await prisma.mission.update({ where: { id: mission.id }, data: { status: "killed" } });
    }
  });

  it("leaves rejected findings out of default remediation drafts", async () => {
    const rejectedId = randomUUID();
    await prisma.finding.create({
      data: {
        id: rejectedId,
        missionId: M1,
        status: "rejected",
        title: "false-positive-claim",
        summary: "Replay did not reproduce the claim.",
        severity: "low",
        assetRefs: [{ kind: "url", value: "http://juice-shop/" }],
        cweIds: [],
        attackTechniques: [],
        createdByAgentId: RED_AGENT,
      },
    });
    const draft = await authed(USERS.engagement_lead).post(`/v1/missions/${M1}/remediate/draft`).send({});
    expect(draft.status).toBe(201);
    expect(draft.body.findingIds).not.toContain(rejectedId);
    expect(draft.body.contentText).not.toMatch(/false-positive-claim/);
    const explicit = await authed(USERS.engagement_lead)
      .post(`/v1/missions/${M1}/remediate/draft`)
      .send({ findingIds: [rejectedId] });
    expect(explicit.body.findingIds).toEqual([rejectedId]);
  });

  it("accepts a matching service token and rejects a mismatched mission", async () => {
    const sign = (missionId: string) =>
      new SignJWT({ missionId })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject("orchestrator")
        .setIssuer("aidversary-internal")
        .setAudience("aidversary-api-internal")
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(new TextEncoder().encode("test-service-jwt-secret"));
    const wrong = await request(app.getHttpServer())
      .post(`/v1/internal/missions/${M1}/events`)
      .set("Authorization", `Bearer ${await sign(M2)}`)
      .send({ status: "running" });
    expect(wrong.status).toBe(403);
    const ok = await request(app.getHttpServer())
      .post("/v1/internal/audit")
      .set("Authorization", `Bearer ${await sign(M1)}`)
      .send({
        orgId: ORG,
        missionId: M1,
        actorType: "system",
        actorId: "orchestrator",
        action: "tool.invoke",
        resourceType: "mission",
        resourceId: M1,
        payload: { tool: "http.get" },
      });
    expect(ok.status).toBe(201);
  });

  it("paginates mission lists", async () => {
    const page = await authed(USERS.auditor).get("/v1/missions?limit=1");
    expect(page.status).toBe(200);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.nextCursor).toBeTruthy();
    const next = await authed(USERS.auditor).get(`/v1/missions?limit=1&cursor=${page.body.nextCursor}`);
    expect(next.status).toBe(200);
    expect(next.body.items[0].id).not.toBe(page.body.items[0].id);
    const tooBig = await authed(USERS.auditor).get("/v1/missions?limit=201");
    expect(tooBig.status).toBe(400);
  });

  it("projects an agent map for assigned readers and strips secrets", async () => {
    const missing = await request(app.getHttpServer()).get(`/v1/missions/${M1}/agent-map`);
    expect(missing.status).toBe(401);
    const denied = await authed(USERS.red_operator).get(`/v1/missions/${M2}/agent-map`);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("FORBIDDEN");
    const deniedStream = await authed(USERS.red_operator).get(`/v1/missions/${M2}/agent-map/stream`);
    expect(deniedStream.status).toBe(403);
    const badCursor = await authed(USERS.engagement_lead).get(`/v1/missions/${M1}/agent-map?after=yesterday`);
    expect(badCursor.status).toBe(400);
    expect(badCursor.body.error.code).toBe("VALIDATION");

    await prisma.auditEvent.create({
      data: {
        id: randomUUID(),
        orgId: ORG,
        missionId: M1,
        actorType: "system",
        actorId: "tool-broker",
        action: "tool.invoke",
        resourceType: "mission",
        resourceId: M1,
        payload: {
          tool: "http.get",
          allow: true,
          reason: `scoped ${SECRET}`,
          host: "juice-shop",
          apiKey: SECRET,
          password: "super-secret-password",
          steps: [{ action: "drop table" }],
          proof: { notes: SECRET },
          recommendation: `rotate __PROVIDER_KEY__`,
        },
      },
    });

    const map = await authed(USERS.red_operator).get(`/v1/missions/${M1}/agent-map`);
    expect(map.status).toBe(200);
    const raw = JSON.stringify(map.body);
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain("super-secret-password");
    expect(raw).not.toContain("__PROVIDER_KEY__");
    expect(raw).not.toContain("drop table");
    expect(raw).not.toContain("Seeded claim");
    expect(raw).not.toContain("Lab path");
    expect(raw).not.toContain("http_sink");
    expect(map.body.missionId).toBe(M1);
    expect(map.body.nodes[0]).toMatchObject({ id: `mission:${M1}`, kind: "mission" });
    const tool = map.body.nodes.find(
      (node: { action: string; actorId: string }) => node.action === "tool.invoke" && node.actorId === "tool-broker",
    );
    expect(tool).toMatchObject({
      kind: "tool",
      actorId: "tool-broker",
      actorType: "system",
      role: "red_operator",
      status: "completed",
      detail: { tool: "http.get", host: "juice-shop", allow: true, reason: "scoped [redacted]" },
    });
    expect(tool.detail).not.toHaveProperty("apiKey");
    expect(tool.detail).not.toHaveProperty("steps");
    expect(map.body.nodes.some((node: { id: string }) => node.id === `finding:${FINDING}`)).toBe(true);
    expect(map.body.nodes.some((node: { id: string }) => node.id === `retest:${RETEST}`)).toBe(true);
    expect(
      map.body.edges.some(
        (edge: { source: string; target: string; kind: string }) =>
          edge.kind === "about" && edge.source === `finding:${FINDING}` && edge.target === `retest:${RETEST}`,
      ),
    ).toBe(true);

    const polled = await authed(USERS.auditor).get(`/v1/missions/${M1}/agent-map?after=1970-01-01T00:00:00.000Z`);
    expect(polled.status).toBe(200);
    expect(polled.body.nodes.some((node: { action: string }) => node.action === "tool.invoke")).toBe(true);
    expect(JSON.stringify(polled.body)).not.toContain(SECRET);
    const other = await authed(USERS.auditor).get(`/v1/missions/${M2}/agent-map`);
    expect(other.status).toBe(200);
    expect(other.body.nodes.some((node: { kind: string }) => node.kind === "finding")).toBe(false);

    const server = app.getHttpServer();
    if (!server.listening) {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    }
    const address = server.address() as AddressInfo;
    const streamed = await new Promise<string>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: "127.0.0.1",
          port: address.port,
          path: `/v1/missions/${M1}/agent-map/stream?after=1970-01-01T00:00:00.000Z`,
          headers: { Authorization: `Bearer ${tokens[USERS.red_operator]}`, "X-Org-Id": ORG },
        },
        (res) => {
          expect(res.statusCode).toBe(200);
          expect(String(res.headers["content-type"])).toContain("text/event-stream");
          let data = "";
          res.on("data", (chunk) => {
            data += chunk.toString();
            if (data.includes("event: ready") && data.includes("event: update") && data.includes("tool.invoke")) {
              resolve(data);
              req.destroy();
            }
          });
        },
      );
      req.setTimeout(5000, () => {
        req.destroy();
        reject(new Error("agent map stream timed out"));
      });
      req.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNRESET") return;
        reject(error);
      });
      req.end();
    });
    expect(streamed).toContain("event: ready");
    expect(streamed).toContain("event: update");
    expect(streamed).not.toContain(SECRET);
    expect(streamed).not.toContain("drop table");
  });

  it("ends the agent map stream with a terminal event once the mission is over", async () => {
    const current = await prisma.mission.findUniqueOrThrow({ where: { id: M2 } });
    for (const status of ["killed", "completed", "failed"]) {
      await prisma.mission.update({ where: { id: M2 }, data: { status } });
      const response = await authed(USERS.auditor)
        .get(`/v1/missions/${M2}/agent-map/stream`)
        .buffer(true)
        .parse((res, done) => {
          let text = "";
          res.on("data", (chunk: Buffer) => (text += chunk.toString()));
          res.on("end", () => done(null, text));
        });
      expect(response.status).toBe(200);
      const text = response.body as string;
      expect(text).toContain("event: ready");
      expect(text).toContain("event: end");
      expect(text).toContain(`"status":"${status}"`);
    }
    await prisma.mission.update({ where: { id: M2 }, data: { status: current.status } });
  });

  it("lets remediation and the blue side proceed on a completed mission", async () => {
    const mission = await createAuthorized();
    await prisma.finding.create({
      data: {
        id: randomUUID(),
        missionId: mission.id,
        status: "validated",
        title: "juice-shop-root",
        summary: "Replayed lab observation.",
        severity: "low",
        assetRefs: [{ kind: "url", value: "http://juice-shop:3000/" }],
        createdByAgentId: RED_AGENT,
        validatedByAgentId: VAL_AGENT,
      },
    });
    await prisma.mission.update({ where: { id: mission.id }, data: { status: "completed" } });
    const first = await authed(USERS.engagement_lead).post(`/v1/missions/${mission.id}/remediate/approve`).send({});
    expect(first.body.error.code).toBe("FORBIDDEN_SOD");
    const second = await authed(USERS.lead2).post(`/v1/missions/${mission.id}/remediate/approve`).send({});
    expect(second.status).toBe(200);
    const blue = await authed(USERS.engagement_lead).post(`/v1/missions/${mission.id}/start`).send({ side: "blue" });
    expect(blue.status).toBe(200);
  });

  it("revokes roles with RBAC and separation-of-duties guards", async () => {
    const target = randomUUID();
    await prisma.member.create({ data: { id: randomUUID(), orgId: ORG, userId: target, displayName: "Temp" } });
    const granted = await authed(USERS.platform_admin).put(`/v1/orgs/${ORG}/roles`).send({ userId: target, role: "auditor" });
    expect(granted.status).toBe(200);
    expect((await authed(USERS.engagement_lead).delete(`/v1/orgs/${ORG}/roles/${granted.body.id}`)).status).toBe(403);
    expect((await authed(USERS.red_operator).get(`/v1/orgs/${ORG}/roles`)).status).toBe(403);
    const listed = await authed(USERS.auditor).get(`/v1/orgs/${ORG}/roles?userId=${target}`);
    expect(listed.body.items.map((row: { id: string }) => row.id)).toEqual([granted.body.id]);
    expect((await authed(USERS.platform_admin).delete(`/v1/orgs/${ORG}/roles/not-a-uuid`)).status).toBe(404);
    const revoked = await authed(USERS.platform_admin).delete(`/v1/orgs/${ORG}/roles/${granted.body.id}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ revoked: true, userId: target, role: "auditor" });
    expect((await authed(USERS.platform_admin).delete(`/v1/orgs/${ORG}/roles/${granted.body.id}`)).status).toBe(404);
    const audit = await prisma.auditEvent.findFirst({ where: { orgId: ORG, action: "role.revoke", resourceId: granted.body.id } });
    expect(audit).not.toBeNull();

    const adminRow = await prisma.roleAssignment.findFirstOrThrow({ where: { orgId: ORG, userId: USERS.platform_admin, role: "platform_admin" } });
    const self = await authed(USERS.platform_admin).delete(`/v1/orgs/${ORG}/roles/${adminRow.id}`);
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe("FORBIDDEN_SOD");
    const second = await authed(USERS.platform_admin).put(`/v1/orgs/${ORG}/roles`).send({ userId: target, role: "platform_admin" });
    const byOther = await authed(USERS.platform_admin).delete(`/v1/orgs/${ORG}/roles/${second.body.id}`);
    expect(byOther.status).toBe(200);
    await prisma.member.delete({ where: { orgId_userId: { orgId: ORG, userId: target } } });
  });
});
