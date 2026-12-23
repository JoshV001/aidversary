import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { AuthService } from "../src/auth.service";
import { createApp } from "../src/create-app";
import { PrismaService } from "../src/prisma.service";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";

const script = fileURLToPath(new URL("../../../scripts/archive-mission-drafts.mjs", import.meta.url));
const run = promisify(execFile);

describe("mission archive (isolated Postgres)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const orgId = randomUUID();
  const otherOrgId = randomUUID();
  const lead = randomUUID();
  const auditor = randomUUID();

  beforeAll(async () => {
    assertTestDatabase();

    app = await createApp({
      DATABASE_URL: process.env.DATABASE_URL!,
      SECRETS_KEY: Buffer.alloc(32).toString("base64"),
      secretsKey: Buffer.alloc(32),
      OIDC_ISSUER: "http://127.0.0.1",
      OIDC_AUDIENCE: "archive-tests",
      OIDC_CLIENT_ID: "archive-tests",
      SERVICE_JWT_SECRET: "archive-integration-test-fixture",
      SERVICE_JWT_ISSUER: "archive-tests",
      SERVICE_JWT_AUDIENCE: "archive-tests",
      PORT: 0,
      CONSOLE_ORIGIN: "http://127.0.0.1",
      SEED_DEV: "false",
    });
    vi.spyOn(app.get(AuthService), "verifyHuman").mockImplementation(async (token) => ({ sub: token, org_id: orgId }));
    await app.listen(0, "127.0.0.1");
    prisma = app.get(PrismaService);

    await prisma.org.createMany({ data: [{ id: orgId, name: "Archive tests" }, { id: otherOrgId, name: "Other org" }] });
    await prisma.member.createMany({ data: [lead, auditor].map((userId) => ({ id: randomUUID(), orgId, userId })) });
    await prisma.roleAssignment.createMany({
      data: [
        { id: randomUUID(), orgId, userId: lead, role: "engagement_lead" },
        { id: randomUUID(), orgId, userId: auditor, role: "auditor" },
      ],
    });
  });

  afterAll(async () => app?.close());

  function authed(userId = lead) {
    const http = request(app.getHttpServer());
    return {
      get: (path: string) => http.get(path).set("Authorization", `Bearer ${userId}`),
      post: (path: string) => http.post(path).set("Authorization", `Bearer ${userId}`),
      patch: (path: string) => http.patch(path).set("Authorization", `Bearer ${userId}`),
      put: (path: string) => http.put(path).set("Authorization", `Bearer ${userId}`),
    };
  }

  function createMission(name: string, status = "draft", tenant = orgId) {
    return prisma.mission.create({
      data: {
        id: randomUUID(), orgId: tenant, status, schemaVersion: "0.1.0", name, impactTierMax: "observe",
        scope: { assets: [{ kind: "host", value: "fixture" }] }, modelProfiles: {}, budgets: {}, createdBy: lead,
      },
    });
  }

  it("archives and restores with one audit row per successful transition, preserving evidence and visibility", async () => {
    const draft = await createMission("Old draft");
    const missionPath = `/v1/missions/${draft.id}`;
    const evidence = await prisma.auditEvent.create({
      data: {
        id: randomUUID(), orgId, missionId: draft.id, actorType: "user", actorId: lead,
        action: "mission.create", resourceType: "mission", resourceId: draft.id, payload: {},
      },
    });

    await authed(auditor).post(`${missionPath}/archive`).send({}).expect(403);
    await authed().post(`${missionPath}/archive`).send({ expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }).expect(409);
    await authed().post(`${missionPath}/archive`).send({ expectedDraftName: "Wrong name" }).expect(409);
    const archives = await Promise.all([
      authed().post(`${missionPath}/archive`).send({}).expect(200),
      authed().post(`${missionPath}/archive`).send({}).expect(200),
    ]);
    expect(archives[0].body.archivedAt).toBeTruthy();
    expect(archives[0].body.archivedAt).toBe(archives[1].body.archivedAt);
    expect((await authed().get(missionPath).expect(200)).body.status).toBe("draft");
    await authed().patch(missionPath).send({ name: "Cannot edit archived" }).expect(409);
    await authed().post(`${missionPath}/authorize`).send({}).expect(409);
    await authed().post(`${missionPath}/start`).send({}).expect(409);
    expect((await authed().get("/v1/missions").expect(200)).body.items.map((row: { id: string }) => row.id)).not.toContain(draft.id);
    expect((await authed().get("/v1/missions?archive=archived").expect(200)).body.items.map((row: { id: string }) => row.id)).toContain(draft.id);
    await authed().get("/v1/missions?archive=invalid").expect(400);

    const restored = await authed().post(`${missionPath}/restore`).send({}).expect(200);
    expect(restored.body.archivedAt).toBeNull();
    await authed().post(`${missionPath}/restore`).send({}).expect(200);
    expect((await authed().get("/v1/missions").expect(200)).body.items.map((row: { id: string }) => row.id)).toContain(draft.id);
    const trail = await prisma.auditEvent.findMany({ where: { missionId: draft.id } });
    expect(trail.map((row) => row.action).sort()).toEqual(["mission.archive", "mission.create", "mission.restore"]);
    expect(trail.find((row) => row.id === evidence.id)).toEqual(evidence);

    await expect(prisma.mission.delete({ where: { id: draft.id } })).rejects.toMatchObject({ code: "P2003" });
    await expect(prisma.org.delete({ where: { id: orgId } })).rejects.toMatchObject({ code: "P2003" });
    await expect(prisma.$executeRaw`DELETE FROM "AuditEvent" WHERE "id" = ${evidence.id}::uuid`).rejects.toThrow(/append-only/i);
    expect(await prisma.auditEvent.findUnique({ where: { id: evidence.id } })).toEqual(evidence);
  });

  it("does not archive another tenant's mission or a live mission", async () => {
    const foreign = await createMission("Other org draft", "draft", otherOrgId);
    const running = await createMission("Running", "running");
    await authed().post(`/v1/missions/${foreign.id}/archive`).send({}).expect(404);
    await authed().post(`/v1/missions/${running.id}/archive`).send({}).expect(409);
    expect(await prisma.auditEvent.count({ where: { missionId: { in: [running.id, foreign.id] } } })).toBe(0);
  });

  it("keeps a mission visible if the archive audit cannot be written", async () => {
    const draft = await createMission("Missing audit");
    prisma.$use(async (params, next) => {
      if (params.model === "AuditEvent" && params.action === "create" && params.args.data.missionId === draft.id) {
        throw new Error("Injected audit write failure");
      }
      return next(params);
    });
    await authed().post(`/v1/missions/${draft.id}/archive`).send({}).expect(500);
    expect((await prisma.mission.findUniqueOrThrow({ where: { id: draft.id } })).archivedAt).toBeNull();
  });

  it("keeps configured profiles when the update is empty", async () => {
    const path = `/v1/orgs/${orgId}/model-profiles`;
    const profiles = { red: { providerId: "test-provider", model: "test-model" } };
    await authed().put(path).send(profiles).expect(200, profiles);
    await authed().put(path).send({}).expect(200, profiles);
    await authed().get(path).expect(200, profiles);
    expect(await prisma.auditEvent.count({ where: { orgId, action: "model_profile.update" } })).toBe(1);
  });

  it("dry-runs the cleanup by default, checks the count and applies only matching drafts", async () => {
    const name = "Script fixture";
    const draft = await createMission(name);
    const completed = await createMission(name, "completed");
    const foreign = await createMission(name, "draft", otherOrgId);
    const args = [script, "--api-url", await app.getUrl(), "--org-id", orgId, "--name", name];
    const env = { ...process.env, AIDVERSARY_ARCHIVE_TOKEN: lead };
    const dryRun = await run(process.execPath, [...args, "--expected-count", "1"], { env });
    expect(dryRun.stdout).toContain("Dry run: 1 to archive");
    await expect(run(process.execPath, [...args, "--expected-count", "2", "--apply"], { env }))
      .rejects.toMatchObject({ stderr: expect.stringContaining("No writes made") });
    expect((await prisma.mission.findUniqueOrThrow({ where: { id: draft.id } })).archivedAt).toBeNull();

    const apply = [...args, "--expected-count", "1", "--apply"];
    expect((await run(process.execPath, apply, { env })).stdout).toContain("Archived 1 drafts");
    expect((await run(process.execPath, apply, { env })).stdout).toContain("Archived 0 drafts; 1 already archived.");
    expect((await prisma.mission.findUniqueOrThrow({ where: { id: completed.id } })).archivedAt).toBeNull();
    expect((await prisma.mission.findUniqueOrThrow({ where: { id: foreign.id } })).archivedAt).toBeNull();
    expect(await prisma.auditEvent.count({ where: { missionId: draft.id, action: "mission.archive" } })).toBe(1);
  });
});
