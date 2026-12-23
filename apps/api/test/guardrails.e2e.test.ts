import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { Prisma } from "@prisma/client";
import type { INestApplication } from "@nestjs/common";
import { decodeSecretsKey, type AppConfig } from "@aidversary/shared";
import { createApp } from "../src/create-app";
import { PrismaService } from "../src/prisma.service";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";

const LEAD = "22222222-2222-4222-8222-222222222222";
const ORG = randomUUID();
const SERVICE_SECRET = "test-service-jwt-secret";
const HOUR = 3_600_000;

describe("start guardrails", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let issuer: Server;
  let runner: Server;
  let apiUrl = "";
  let leadToken = "";
  const runnerCalls: string[] = [];

  beforeAll(async () => {
    assertTestDatabase();
    if (!process.env.DATABASE_URL || !process.env.SECRETS_KEY) throw new Error("DATABASE_URL and SECRETS_KEY are required");
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256", use: "sig" };
    issuer = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise<void>((resolve) => issuer.listen(0, "127.0.0.1", resolve));
    const issuerUrl = `http://127.0.0.1:${(issuer.address() as AddressInfo).port}`;
    // Inert runner: records what the API asked for and starts nothing.
    runner = createServer((req, res) => {
      runnerCalls.push(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((resolve) => runner.listen(0, "127.0.0.1", resolve));
    const config: AppConfig = {
      DATABASE_URL: process.env.DATABASE_URL,
      SECRETS_KEY: process.env.SECRETS_KEY,
      secretsKey: decodeSecretsKey(process.env.SECRETS_KEY),
      OIDC_ISSUER: issuerUrl,
      OIDC_AUDIENCE: "aidversary-api",
      OIDC_CLIENT_ID: "aidversary-console",
      OIDC_JWKS_URI: `${issuerUrl}/jwks`,
      SERVICE_JWT_SECRET: SERVICE_SECRET,
      SERVICE_JWT_ISSUER: "aidversary-internal",
      SERVICE_JWT_AUDIENCE: "aidversary-api-internal",
      ORCHESTRATOR_URL: `http://127.0.0.1:${(runner.address() as AddressInfo).port}`,
      PORT: 3000,
      CONSOLE_ORIGIN: "http://127.0.0.1:8080",
      SEED_DEV: "false",
    };
    app = await createApp(config);
    await app.listen(0, "127.0.0.1");
    apiUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    prisma = app.get(PrismaService);
    leadToken = await new SignJWT({ org_id: ORG })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setSubject(LEAD)
      .setIssuer(issuerUrl)
      .setAudience("aidversary-api")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    await prisma.org.create({ data: { id: ORG, name: "Guardrails" } });
    await prisma.member.create({ data: { id: randomUUID(), orgId: ORG, userId: LEAD, displayName: "Lead" } });
    await prisma.roleAssignment.create({ data: { id: randomUUID(), orgId: ORG, userId: LEAD, role: "engagement_lead" } });
  });

  afterAll(async () => {
    await app?.close();
    issuer?.close();
    runner?.close();
  });

  async function call(method: string, path: string, body: unknown = {}, token = leadToken) {
    const response = await fetch(`${apiUrl}/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "x-org-id": ORG, "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : {} };
  }

  function window(startOffset = -HOUR, endOffset = HOUR) {
    return { start: new Date(Date.now() + startOffset).toISOString(), end: new Date(Date.now() + endOffset).toISOString() };
  }

  async function mission(options: {
    status?: string;
    armed?: boolean;
    window?: { start: string; end: string } | null;
    destinations?: Array<Record<string, unknown>>;
    budgets?: Record<string, number>;
  } = {}) {
    const id = randomUUID();
    const timeWindow = options.window === undefined ? window() : options.window;
    const budgets = { maxTargets: 5, maxToolCalls: 10, maxModelUsd: 1, maxSandboxMinutes: 30, ...options.budgets };
    const policy = {
      schemaVersion: "0.1.0",
      impactTierMax: "observe",
      tools: ["dns.resolve", "http.get"],
      destinations: options.destinations ?? [{ kind: "host", value: "juice-shop", host: "juice-shop", port: 3000 }],
      exclusions: [],
      proxyRoutes: [],
      timeWindow,
      budgets,
      approvers: [],
    };
    await prisma.mission.create({
      data: {
        id,
        schemaVersion: "0.1.0",
        orgId: ORG,
        name: "Guarded",
        status: options.status ?? "authorized",
        impactTierMax: "observe",
        scope: { assets: [{ kind: "host", value: "juice-shop" }], exclusions: [], impactTierMax: "observe", budgets, approvers: [], ...(timeWindow ? { timeWindow } : {}) },
        modelProfiles: {},
        budgets,
        compiledPolicy: policy as Prisma.InputJsonValue,
        createdBy: LEAD,
        authorizedBy: LEAD,
        authorizedAt: new Date(),
        windowStart: timeWindow ? new Date(timeWindow.start) : null,
        windowEnd: timeWindow ? new Date(timeWindow.end) : null,
        killSwitchArmed: options.armed ?? true,
      },
    });
    return id;
  }

  async function denied(id: string) {
    const rows = await prisma.auditEvent.findMany({ where: { missionId: id, action: "guardrail.deny" } });
    return rows.flatMap((row) => ((row.payload as { violations?: Array<{ guard: string }> }).violations ?? []).map((v) => v.guard));
  }

  async function expectDenied(id: string, guard: string) {
    runnerCalls.length = 0;
    const response = await call("POST", `/missions/${id}/start`);
    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(response.body.error.code).toBe("GUARDRAIL_DENIED");
    expect(response.body.error.details.violations.map((v: { guard: string }) => v.guard)).toContain(guard);
    expect(await denied(id)).toContain(guard);
    expect(runnerCalls).toEqual([]);
    expect((await prisma.mission.findUniqueOrThrow({ where: { id } })).status).not.toBe("running");
  }

  it("starts an armed mission inside its window and budgets", async () => {
    const id = await mission();
    runnerCalls.length = 0;
    const response = await call("POST", `/missions/${id}/start`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(runnerCalls).toEqual([`/missions/${id}/start`]);
    expect(await denied(id)).toEqual([]);
  });

  it("requires the kill switch to be armed", async () => {
    await expectDenied(await mission({ armed: false }), "kill_switch_disarmed");
  });

  it("refuses before the window opens, after it closes, and without a window", async () => {
    await expectDenied(await mission({ window: window(HOUR, 2 * HOUR) }), "window_not_started");
    await expectDenied(await mission({ window: window(-2 * HOUR, -HOUR) }), "window_ended");
    await expectDenied(await mission({ window: null }), "window_missing");
  });

  it("enforces maxTargets and refuses platform services left in an older compiled policy", async () => {
    const destinations = ["a.test", "b.test", "c.test"].map((host) => ({ kind: "host", value: host, host, port: 80 }));
    await expectDenied(await mission({ destinations, budgets: { maxTargets: 2 } }), "max_targets");
    await expectDenied(await mission({ destinations: [{ kind: "host", value: "aidversary-api-1", host: "aidversary-api-1", port: 3000 }] }), "platform_target");
  });

  it("refuses to resume once maxSandboxMinutes is spent", async () => {
    const id = await mission({ status: "paused", budgets: { maxSandboxMinutes: 10 } });
    await prisma.auditEvent.create({
      data: {
        id: randomUUID(),
        orgId: ORG,
        missionId: id,
        actorType: "system",
        actorId: "orchestrator",
        action: "mission.status",
        resourceType: "mission",
        resourceId: id,
        payload: { from: "authorized", to: "running" },
        createdAt: new Date(Date.now() - 20 * 60_000),
      },
    });
    await expectDenied(id, "sandbox_budget");
    expect((await prisma.mission.findUniqueOrThrow({ where: { id } })).status).toBe("paused");
  });

  it("refuses the runner's running transition once the window has closed", async () => {
    const id = await mission({ window: window(-2 * HOUR, -HOUR) });
    const token = await new SignJWT({ missionId: id })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("aidversary-internal")
      .setAudience("aidversary-api-internal")
      .setSubject("orchestrator")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(SERVICE_SECRET));
    const response = await fetch(`${apiUrl}/v1/internal/missions/${id}/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ status: "running" }),
    });
    expect(response.status).toBe(409);
    expect(await denied(id)).toContain("window_ended");
    expect((await prisma.mission.findUniqueOrThrow({ where: { id } })).status).toBe("authorized");
  });

  it("refuses to authorize a disarmed mission or a platform asset, with an audit row", async () => {
    const body = {
      name: "Draft",
      impactTierMax: "observe",
      assets: [{ kind: "host", value: "juice-shop" }],
      timeWindow: window(),
    };
    const disarmed = await call("POST", "/missions", { ...body, killSwitchArmed: false });
    expect(disarmed.status).toBe(201);
    const refused = await call("POST", `/missions/${disarmed.body.id}/authorize`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("GUARDRAIL_DENIED");

    const platform = await call("POST", "/missions", { ...body, assets: [{ kind: "host", value: "aidversary-postgres-1", labels: { port: "5432" } }] });
    const scope = await call("POST", `/missions/${platform.body.id}/authorize`);
    expect(scope.status).toBe(400);
    expect(JSON.stringify(scope.body)).toMatch(/platform service rejected/);

    for (const id of [disarmed.body.id, platform.body.id]) {
      const audit = await prisma.auditEvent.findFirst({ where: { missionId: id, action: "mission.authorize" } });
      expect(audit?.payload).toMatchObject({ result: "denied" });
      expect((await prisma.mission.findUniqueOrThrow({ where: { id } })).status).toBe("draft");
    }
  });
});
