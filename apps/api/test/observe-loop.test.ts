import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Prisma } from "@prisma/client";
import type { INestApplication } from "@nestjs/common";
import { compileScope } from "@aidversary/scope-dsl";
import { createDockerSandbox } from "@aidversary/sandbox";
import { decodeSecretsKey, type AppConfig } from "@aidversary/shared";
import { createApp } from "../src/create-app";
import { PrismaService } from "../src/prisma.service";
import { parseLifecyclePolicy } from "../../orchestrator/src/lifecycle-policy";
import { startRunner } from "../../orchestrator/src/runner";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";
import { freePort } from "../../../test-support/net.mjs";
import { testStack } from "../../../test-support/stack-env.mjs";

const LEAD = "22222222-2222-4222-8222-222222222222";
const LEAD2 = "33333333-3333-4333-8333-333333333333";
const RED_USER = "44444444-4444-4444-8444-444444444444";
const BLUE_USER = "55555555-5555-4555-8555-555555555555";
const ORG = randomUUID();
const MISSION = randomUUID();
const QUIET = randomUUID();
const SERVICE_SECRET = "test-service-jwt-secret";
const WORKER_SECRET = "worker-token-secret-test";

// Guardrails refuse to run a mission outside its window, so fixtures must be open whenever the suite runs.
function openWindow() {
  return { start: new Date(Date.now() - 3_600_000).toISOString(), end: new Date(Date.now() + 86_400_000).toISOString() };
}

function docker(args: string[]): { ok: boolean; out: string } {
  try {
    return { ok: true, out: execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return { ok: false, out: `${failed.stdout ?? ""}\n${failed.stderr ?? ""}` };
  }
}

describe("observe loop", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let issuer: Server;
  let runner: Awaited<ReturnType<typeof startRunner>>;
  let leadToken = "";
  let lead2Token = "";
  let apiUrl = "";
  let fixture: { scope: Record<string, unknown>; policy: unknown };
  const extraRunners: Array<Awaited<ReturnType<typeof startRunner>>> = [];
  const fakeServers: Server[] = [];
  const stack = testStack();
  const TARGET = stack.targetHost;
  const TARGET_URL = `http://${TARGET}:${stack.targetPort}/`;
  const DECOY_URL = `http://${stack.decoyHost}/`;
  const WORKER_IMAGE = stack.workerImage;
  const REDIS = stack.redisUrl;
  let runnerPort = 0;

  beforeAll(async () => {
    assertTestDatabase();
    if (!process.env.DATABASE_URL || !process.env.SECRETS_KEY) {
      throw new Error("DATABASE_URL and SECRETS_KEY are required");
    }
    const root = resolve(__dirname, "../../..");
    if (!docker(["image", "inspect", WORKER_IMAGE]).ok) {
      const built = docker(["build", "-t", WORKER_IMAGE, resolve(root, "infra/sandbox")]);
      if (!built.ok) throw new Error(built.out);
    }
    runnerPort = await freePort();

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
    const issuerPort = (issuer.address() as AddressInfo).port;
    const issuerUrl = `http://127.0.0.1:${issuerPort}`;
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
      ORCHESTRATOR_URL: `http://127.0.0.1:${runnerPort}`,
      PORT: 3000,
      CONSOLE_ORIGIN: "http://127.0.0.1:8080",
      SEED_DEV: "false",
    };
    app = await createApp(config);
    await app.listen(0, "127.0.0.1");
    const apiPort = (app.getHttpServer().address() as AddressInfo).port;
    apiUrl = `http://127.0.0.1:${apiPort}`;
    prisma = app.get(PrismaService);
    runner = await startRunner({
      redisUrl: REDIS,
      databaseUrl: process.env.DATABASE_URL,
      apiUrl,
      serviceSecret: SERVICE_SECRET,
      workerSecret: WORKER_SECRET,
      workerImage: WORKER_IMAGE,
      ollamaUrl: await fakeOllama(["smollm2:135m", "smollm2-fix:135m"]),
      port: runnerPort,
      lifecycle: parseLifecyclePolicy({ AIDVERSARY_COMPLETION_MODE: "manual" }),
    });
    leadToken = await new SignJWT({ org_id: ORG })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setSubject(LEAD)
      .setIssuer(issuerUrl)
      .setAudience("aidversary-api")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    lead2Token = await new SignJWT({ org_id: ORG })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setSubject(LEAD2)
      .setIssuer(issuerUrl)
      .setAudience("aidversary-api")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);

    await prisma.org.create({ data: { id: ORG, name: "Phase 1" } });
    await prisma.member.create({ data: { id: randomUUID(), orgId: ORG, userId: LEAD, displayName: "Lead" } });
    await prisma.member.create({ data: { id: randomUUID(), orgId: ORG, userId: LEAD2, displayName: "Lead 2" } });
    await prisma.member.create({ data: { id: randomUUID(), orgId: ORG, userId: RED_USER, displayName: "Red" } });
    await prisma.member.create({ data: { id: randomUUID(), orgId: ORG, userId: BLUE_USER, displayName: "Blue" } });
    await prisma.roleAssignment.create({ data: { id: randomUUID(), orgId: ORG, userId: LEAD, role: "engagement_lead" } });
    await prisma.roleAssignment.create({ data: { id: randomUUID(), orgId: ORG, userId: LEAD2, role: "engagement_lead" } });
    await prisma.roleAssignment.create({ data: { id: randomUUID(), orgId: ORG, userId: RED_USER, role: "red_operator" } });
    await prisma.roleAssignment.create({ data: { id: randomUUID(), orgId: ORG, userId: BLUE_USER, role: "blue_analyst" } });
    const compiled = compileScope({
      assets: [{ kind: "host", value: TARGET, labels: { port: String(stack.targetPort) } }],
      impactTierMax: "observe",
      timeWindow: openWindow(),
      budgets: { maxTargets: 2, maxToolCalls: 5, maxModelUsd: 1, maxSandboxMinutes: 10 },
      modelProfiles: {
        red: { providerId: "ollama", model: "smollm2:135m" },
        validator: { providerId: "ollama", model: "smollm2-fix:135m" },
      },
    });
    if (!compiled.ok) throw new Error(compiled.errors.join("; "));
    const scope = {
      assets: [{ kind: "host", value: TARGET, labels: { port: String(stack.targetPort) } }],
      exclusions: [],
      impactTierMax: "observe",
      budgets: compiled.policy.budgets,
      modelProfiles: compiled.policy,
      approvers: [],
    };
    await prisma.mission.create({
      data: {
        id: MISSION,
        schemaVersion: "0.1.0",
        orgId: ORG,
        name: "Observe lab",
        status: "authorized",
        impactTierMax: "observe",
        scope,
        modelProfiles: {
          red: { providerId: "ollama", model: "smollm2:135m" },
          validator: { providerId: "ollama", model: "smollm2-fix:135m" },
        },
        budgets: compiled.policy.budgets,
        compiledPolicy: compiled.policy,
        createdBy: LEAD,
        authorizedBy: LEAD,
        authorizedAt: new Date(),
        killSwitchArmed: true,
      },
    });
    fixture = { scope, policy: compiled.policy };
    const quiet = compileScope({
      assets: [{ kind: "host", value: TARGET, labels: { port: String(stack.targetPort) } }],
      impactTierMax: "observe",
      timeWindow: {
        ...openWindow(),
        quietHours: [{ start: "00:00", end: "00:00" }],
      },
      modelProfiles: {
        red: { providerId: "ollama", model: "smollm2:135m" },
        validator: { providerId: "ollama", model: "smollm2-fix:135m" },
      },
    });
    if (!quiet.ok) throw new Error(quiet.errors.join("; "));
    await prisma.mission.create({
      data: {
        id: QUIET,
        schemaVersion: "0.1.0",
        orgId: ORG,
        name: "Quiet",
        status: "authorized",
        impactTierMax: "observe",
        scope,
        modelProfiles: scope.modelProfiles,
        budgets: quiet.policy.budgets,
        compiledPolicy: quiet.policy,
        createdBy: LEAD,
        authorizedBy: LEAD,
        authorizedAt: new Date(),
        killSwitchArmed: true,
      },
    });
  });

  afterAll(async () => {
    docker(["rm", "-f", `aidversary-worker-${MISSION}`]);
    for (const extra of extraRunners) await extra.close();
    for (const server of fakeServers) server.close();
    if (runner) await runner.close();
    await app?.close();
    issuer?.close();
  });

  async function post(path: string, body: unknown = {}, token = leadToken) {
    const response = await fetch(`${apiUrl}/v1${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-org-id": ORG, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : {} };
  }

  it("runs one observe worker, denies other hosts, and kill removes the container", async () => {
    const quiet = await post(`/missions/${QUIET}/start`);
    expect(quiet.status).toBe(409);
    expect(quiet.body.error.message).toMatch(/Quiet hours/);
    expect(docker(["ps", "-aq", "--filter", `label=aidversary.mission=${QUIET}`]).out.trim()).toBe("");

    const blue = await post(`/missions/${MISSION}/start`, { side: "blue" });
    expect(blue.status).toBe(409);
    expect(docker(["ps", "-aq", "--filter", `label=aidversary.mission=${MISSION}`]).out.trim()).toBe("");

    const broadId = "dddddddd-dddd-4ddd-8ddd-ddddddddddd9";
    await expect(
      createDockerSandbox({ image: WORKER_IMAGE }).create({
        missionId: broadId,
        policy: { destinations: [{ value: "0.0.0.0/0" }] },
      }),
    ).rejects.toThrow(/default route/);
    expect(docker(["ps", "-aq", "--filter", `label=aidversary.mission=${broadId}`]).out.trim()).toBe("");

    const started = await post(`/missions/${MISSION}/start`);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body.status).toBe("running");

    const inspected = JSON.parse(docker(["inspect", `aidversary-worker-${MISSION}`]).out)[0] as {
      Config: { Env: string[]; User: string };
      HostConfig: { Privileged: boolean; ReadonlyRootfs: boolean; CapDrop: string[]; SecurityOpt: string[]; NetworkMode: string };
      State: { Running: boolean };
    };
    expect(inspected.State.Running).toBe(true);
    expect(inspected.Config.User).toBe("65532:65532");
    expect(inspected.HostConfig.Privileged).toBe(false);
    expect(inspected.HostConfig.ReadonlyRootfs).toBe(true);
    expect(inspected.HostConfig.CapDrop).toContain("ALL");
    expect(inspected.HostConfig.SecurityOpt.join(" ")).toContain("no-new-privileges");
    expect(inspected.HostConfig.NetworkMode).not.toBe("bridge");
    expect(inspected.HostConfig.NetworkMode).not.toBe("default");
    const envText = `${inspected.Config.Env.join("\n")}\n${docker(["exec", `aidversary-worker-${MISSION}`, "printenv"]).out}`;
    expect(envText).not.toMatch(/API_KEY|OPENAI|ANTHROPIC|SECRET|PASSWORD/i);

    let labStatus = "";
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const probe = docker(["exec", `aidversary-worker-${MISSION}`, "curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "-m", "5", TARGET_URL]);
      labStatus = probe.out.trim();
      if (probe.ok && labStatus.startsWith("2")) break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    expect(labStatus.startsWith("2") || labStatus.startsWith("3")).toBe(true);
    expect(docker(["exec", `aidversary-worker-${MISSION}`, "curl", "-m", "3", DECOY_URL]).ok).toBe(false);
    expect(docker(["exec", `aidversary-worker-${MISSION}`, "curl", "-m", "3", "http://192.0.2.1/"]).ok).toBe(false);

    const { issueWorkerToken } = await import("@aidversary/tool-broker");
    const token = issueWorkerToken(WORKER_SECRET, { missionId: MISSION, role: "red_operator", tier: "observe" });
    const denied = await fetch(`${runner.url}/missions/${MISSION}/tools`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, tool: "http.get", args: { url: DECOY_URL } }),
    });
    expect(denied.status).toBe(403);
    const allowed = await fetch(`${runner.url}/missions/${MISSION}/tools`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, tool: "http.get", args: { url: TARGET_URL } }),
    });
    expect(allowed.status).toBe(200);
    const audits = await prisma.auditEvent.findMany({ where: { missionId: MISSION, action: "tool.invoke" } });
    expect(audits.some((event) => JSON.stringify(event.payload).includes("outside the compiled scope"))).toBe(true);
    expect(audits.some((event) => JSON.stringify(event.payload).includes('"allow":true'))).toBe(true);

    const paused = await post(`/missions/${MISSION}/pause`);
    expect(paused.status).toBe(200);
    const duringPause = await fetch(`${runner.url}/missions/${MISSION}/tools`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, tool: "dns.resolve", args: { name: TARGET } }),
    });
    expect(duringPause.status).toBe(403);
    const frozen = JSON.parse(docker(["inspect", `aidversary-worker-${MISSION}`]).out)[0] as { State: { Paused: boolean } };
    expect(frozen.State.Paused).toBe(true);
    expect(docker(["exec", `aidversary-worker-${MISSION}`, "true"]).ok).toBe(false);
    const again = await post(`/missions/${MISSION}/pause`);
    expect(again.status).toBe(409);

    const resumed = await post(`/missions/${MISSION}/start`);
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    expect(resumed.body.status).toBe("running");
    const thawed = JSON.parse(docker(["inspect", `aidversary-worker-${MISSION}`]).out)[0] as { State: { Paused: boolean } };
    expect(thawed.State.Paused).toBe(false);
    expect(docker(["exec", `aidversary-worker-${MISSION}`, "true"]).ok).toBe(true);

    const killed = await post(`/missions/${MISSION}/kill`);
    expect(killed.status, JSON.stringify(killed.body)).toBe(200);
    expect(killed.body.status).toBe("killed");
    expect(docker(["inspect", `aidversary-worker-${MISSION}`]).ok).toBe(false);
    const afterKill = await fetch(`${runner.url}/missions/${MISSION}/tools`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, tool: "dns.resolve", args: { name: TARGET } }),
    });
    expect(afterKill.status).toBe(403);
  });

  async function newMission(name: string, models = { red: "smollm2:135m", validator: "smollm2-fix:135m" }): Promise<string> {
    const id = randomUUID();
    const profiles = { red: { providerId: "ollama", model: models.red }, validator: { providerId: "ollama", model: models.validator } };
    await prisma.mission.create({
      data: {
        id,
        schemaVersion: "0.1.0",
        orgId: ORG,
        name,
        status: "authorized",
        impactTierMax: "observe",
        scope: fixture.scope as Prisma.InputJsonValue,
        modelProfiles: profiles,
        budgets: (fixture.policy as { budgets: Prisma.InputJsonValue }).budgets,
        compiledPolicy: fixture.policy as Prisma.InputJsonValue,
        createdBy: LEAD,
        authorizedBy: LEAD,
        authorizedAt: new Date(),
        killSwitchArmed: true,
      },
    });
    return id;
  }

  async function fakeOllama(models: string[]): Promise<string> {
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/api/tags")) return void res.end(JSON.stringify({ models: models.map((name) => ({ name })) }));
      res.end(JSON.stringify({ choices: [{ message: { content: "reachable" } }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    fakeServers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async function extraRunner(options: { db: number; apiUrl?: string; ollamaUrl?: string; env?: Record<string, string> }) {
    const extra = await startRunner({
      redisUrl: `${REDIS}/${options.db}`,
      databaseUrl: process.env.DATABASE_URL as string,
      apiUrl: options.apiUrl ?? apiUrl,
      serviceSecret: SERVICE_SECRET,
      workerSecret: WORKER_SECRET,
      workerImage: WORKER_IMAGE,
      ollamaUrl: options.ollamaUrl,
      port: await freePort(),
      lifecycle: parseLifecyclePolicy(options.env ?? {}),
    });
    extraRunners.push(extra);
    return extra;
  }

  async function runnerCall(base: string, missionId: string, action: string) {
    const token = await new SignJWT({ missionId })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("aidversary-internal")
      .setAudience("aidversary-api-internal")
      .setSubject("orchestrator")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(SERVICE_SECRET));
    return fetch(`${base}/missions/${missionId}/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" });
  }

  async function waitForStatus(missionId: string, wanted: string[], ms = 60000): Promise<string> {
    const until = Date.now() + ms;
    let status = "";
    while (Date.now() < until) {
      status = (await prisma.mission.findUniqueOrThrow({ where: { id: missionId } })).status;
      if (wanted.includes(status)) return status;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return status;
  }

  function leaked(missionId: string) {
    return {
      containers: docker(["ps", "-aq", "--filter", `label=aidversary.mission=${missionId}`]).out.trim(),
      network: docker(["network", "ls", "-q", "--filter", `name=aidversary-sbx-${missionId}`]).out.trim(),
    };
  }

  it("destroys the sandbox when the start job fails after creating it", async () => {
    const broken = await extraRunner({ db: 1, apiUrl: "http://127.0.0.1:1" });
    const id = await newMission("Start cleanup");
    const response = await runnerCall(broken.url, id, "start");
    expect(response.status).toBe(409);
    expect(leaked(id)).toEqual({ containers: "", network: "" });
    expect((await prisma.mission.findUniqueOrThrow({ where: { id } })).status).toBe("authorized");
  });

  it("completes a mission and tears down its sandbox when the observe pass finishes", async () => {
    const ollamaUrl = await fakeOllama(["smollm2:135m", "smollm2-fix:135m"]);
    const auto = await extraRunner({ db: 2, ollamaUrl });
    const id = await newMission("Auto complete");
    expect((await runnerCall(auto.url, id, "start")).status).toBe(200);
    expect(await waitForStatus(id, ["completed", "failed"])).toBe("completed");
    expect(leaked(id)).toEqual({ containers: "", network: "" });
    const status = await prisma.auditEvent.findFirst({ where: { missionId: id, action: "mission.status", payload: { path: ["to"], equals: "completed" } } });
    expect(status).not.toBeNull();
  });

  it("fails clearly in strict mode and records the substitution in substitute mode", async () => {
    const ollamaUrl = await fakeOllama(["other-model:1b", "other-validator:1b"]);
    const strict = await extraRunner({ db: 3, ollamaUrl, env: { AIDVERSARY_MODEL_RESOLUTION: "strict" } });
    const refused = await newMission("Strict models");
    expect((await runnerCall(strict.url, refused, "start")).status).toBe(200);
    expect(await waitForStatus(refused, ["failed", "completed"])).toBe("failed");
    const error = await prisma.auditEvent.findFirst({ where: { missionId: refused, action: "agent.error" } });
    expect(error?.payload).toMatchObject({ reason: "model_unavailable", requestedModel: "smollm2:135m" });
    expect(leaked(refused)).toEqual({ containers: "", network: "" });

    // The throwaway target is outside the lab catalog, where strict is the default; substitution must be opted into.
    const lenient = await extraRunner({ db: 4, ollamaUrl, env: { AIDVERSARY_MODEL_RESOLUTION: "substitute" } });
    const swapped = await newMission("Substituted models");
    expect((await runnerCall(lenient.url, swapped, "start")).status).toBe(200);
    expect(await waitForStatus(swapped, ["completed", "failed"])).toBe("completed");
    const resolve = await prisma.auditEvent.findFirst({ where: { missionId: swapped, action: "gateway.resolve" } });
    expect(resolve?.payload).toMatchObject({ substituted: true, status: "substituted", resolvedFrom: "smollm2:135m" });
    const observe = await prisma.auditEvent.findFirst({ where: { missionId: swapped, action: "agent.observe", payload: { path: ["status"], equals: "started" } } });
    expect(observe?.payload).toMatchObject({ substituted: true, requestedModel: "smollm2:135m" });
  });

  it("pauses and resumes while an observe pass is in flight", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let chatRequests = 0;
    const server = createServer(async (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/api/tags")) {
        return void res.end(JSON.stringify({ models: [{ name: "smollm2:135m" }, { name: "smollm2-fix:135m" }] }));
      }
      if (chatRequests++ === 0) await gate;
      res.end(JSON.stringify({ choices: [{ message: { content: "reachable" } }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    fakeServers.push(server);
    const runnerAuto = await extraRunner({ db: 6, ollamaUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    const id = await newMission("Pause mid-pass");
    expect((await runnerCall(runnerAuto.url, id, "start")).status).toBe(200);
    const until = Date.now() + 30000;
    while (chatRequests === 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(chatRequests).toBe(1);

    await prisma.mission.update({ where: { id }, data: { status: "paused" } });
    const pausedAt = Date.now();
    expect((await runnerCall(runnerAuto.url, id, "pause")).status).toBe(200);
    expect(Date.now() - pausedAt).toBeLessThan(10000);
    expect(docker(["inspect", "-f", "{{.State.Status}}", `aidversary-worker-${id}`]).out.trim()).toBe("paused");

    release();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect((await prisma.mission.findUniqueOrThrow({ where: { id } })).status).toBe("paused");

    await prisma.mission.update({ where: { id }, data: { status: "running" } });
    const resumed = await runnerCall(runnerAuto.url, id, "resume");
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ resumed: true, observeRequeued: true });
    expect(await waitForStatus(id, ["completed", "failed"])).toBe("completed");
    expect(leaked(id)).toEqual({ containers: "", network: "" });
  });

  it("observes a bound pack on a multi-agent mission and records standby blue/fix-eval agents", async () => {
    await prisma.org.update({
      where: { id: ORG },
      data: {
        settings: {
          labTargets: [
            {
              id: "stack-target",
              host: TARGET,
              ports: [stack.targetPort],
              probe: "http",
              url: TARGET_URL,
              fixtureId: "stack-target-root",
              groundTruth: true,
            },
          ],
          vectorPacks: [
            {
              id: "stack-vector",
              name: "Stack vector",
              kind: "web",
              labTargetId: "stack-target",
              detectionMarker: "stack-target-root",
              defaultOff: true,
              severity: "low",
              summary: "Throwaway second-vector pack for the test target.",
            },
          ],
        },
      },
    });
    const id = randomUUID();
    const profiles = {
      red: { providerId: "ollama", model: "smollm2:135m" },
      validator: { providerId: "ollama", model: "smollm2-fix:135m" },
      blue: { providerId: "ollama", model: "smollm2-blue:135m" },
      fix_eval: { providerId: "ollama", model: "smollm2-fixeval:135m" },
    };
    await prisma.mission.create({
      data: {
        id,
        schemaVersion: "0.1.0",
        orgId: ORG,
        name: "Multi-agent pack",
        status: "authorized",
        impactTierMax: "observe",
        scope: fixture.scope as Prisma.InputJsonValue,
        modelProfiles: profiles,
        budgets: (fixture.policy as { budgets: Prisma.InputJsonValue }).budgets,
        compiledPolicy: fixture.policy as Prisma.InputJsonValue,
        createdBy: LEAD,
        authorizedBy: LEAD,
        authorizedAt: new Date(),
        killSwitchArmed: true,
      },
    });
    const bound = await post(`/missions/${id}/packs`, { packId: "stack-vector" });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    const ollamaUrl = await fakeOllama(["smollm2:135m", "smollm2-fix:135m"]);
    const auto = await extraRunner({ db: 7, ollamaUrl, env: { AIDVERSARY_MODEL_RESOLUTION: "substitute" } });
    expect((await runnerCall(auto.url, id, "start")).status).toBe(200);
    expect(await waitForStatus(id, ["completed", "failed"])).toBe("completed");
    const observe = await prisma.auditEvent.findFirst({
      where: { missionId: id, action: "agent.observe", payload: { path: ["status"], equals: "started" } },
    });
    expect(observe?.payload).toMatchObject({ boundPackId: "stack-vector", fixtureId: "stack-target-root" });
    const blue = await prisma.auditEvent.findFirst({
      where: { missionId: id, action: "agent.observe", payload: { path: ["role"], equals: "blue" } },
    });
    const fixEval = await prisma.auditEvent.findFirst({
      where: { missionId: id, action: "agent.observe", payload: { path: ["role"], equals: "fix_eval" } },
    });
    expect(blue?.payload).toMatchObject({ status: "standby", packId: "stack-vector" });
    expect(fixEval?.payload).toMatchObject({ status: "standby", packId: "stack-vector" });
    expect(leaked(id)).toEqual({ containers: "", network: "" });
    await prisma.org.update({ where: { id: ORG }, data: { settings: {} } });
  });

  it("keeps a mission running in manual completion mode", async () => {
    const ollamaUrl = await fakeOllama(["smollm2:135m", "smollm2-fix:135m"]);
    const manual = await extraRunner({ db: 5, ollamaUrl, env: { AIDVERSARY_COMPLETION_MODE: "manual" } });
    const id = await newMission("Manual");
    expect((await runnerCall(manual.url, id, "start")).status).toBe(200);
    const finished = await prisma.auditEvent.findFirst({ where: { missionId: id, action: "agent.observe", payload: { path: ["status"], equals: "completed" } } });
    const until = Date.now() + 30000;
    let seen = finished;
    while (!seen && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      seen = await prisma.auditEvent.findFirst({ where: { missionId: id, action: "agent.observe", payload: { path: ["status"], equals: "completed" } } });
    }
    expect(seen).not.toBeNull();
    expect((await prisma.mission.findUniqueOrThrow({ where: { id } })).status).toBe("running");
    await runnerCall(manual.url, id, "kill");
    expect(leaked(id)).toEqual({ containers: "", network: "" });
  });

  it("runs prove tools and the blue/fix-eval closed loop, writing a retest", async () => {
    const labels = { port: String(stack.targetPort), groundTruth: "true", fixtureId: "test-target-root" };
    const compiled = compileScope({
      assets: [{ kind: "host", value: TARGET, labels }],
      impactTierMax: "remediate",
      timeWindow: openWindow(),
      budgets: { maxTargets: 2, maxToolCalls: 40, maxModelUsd: 1, maxSandboxMinutes: 10 },
      approvers: [LEAD, LEAD2],
      modelProfiles: {
        red: { providerId: "ollama", model: "smollm2:135m" },
        validator: { providerId: "ollama", model: "smollm2-fix:135m" },
        blue: { providerId: "ollama", model: "smollm2:135m" },
        fix_eval: { providerId: "ollama", model: "smollm2-fix:135m" },
      },
    });
    if (!compiled.ok) throw new Error(compiled.errors.join("; "));
    const id = randomUUID();
    await prisma.mission.create({
      data: {
        id,
        schemaVersion: "0.1.0",
        orgId: ORG,
        name: "Remediate loop",
        status: "authorized",
        impactTierMax: "remediate",
        scope: {
          assets: [{ kind: "host", value: TARGET, labels }],
          exclusions: [],
          impactTierMax: "remediate",
          approvers: [LEAD, LEAD2],
        },
        modelProfiles: {
          red: { providerId: "ollama", model: "smollm2:135m" },
          validator: { providerId: "ollama", model: "smollm2-fix:135m" },
          blue: { providerId: "ollama", model: "smollm2:135m" },
          fix_eval: { providerId: "ollama", model: "smollm2-fix:135m" },
        },
        budgets: compiled.policy.budgets,
        compiledPolicy: compiled.policy,
        createdBy: LEAD,
        authorizedBy: LEAD,
        authorizedAt: new Date(),
        killSwitchArmed: true,
      },
    });

    const started = await post(`/missions/${id}/start`);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const observeUntil = Date.now() + 45000;
    let finding = await prisma.finding.findFirst({ where: { missionId: id, status: "validated" } });
    while (!finding && Date.now() < observeUntil) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      finding = await prisma.finding.findFirst({ where: { missionId: id, status: "validated" } });
    }
    expect(finding).not.toBeNull();
    const prove = await prisma.auditEvent.findFirst({ where: { missionId: id, action: "agent.prove" } });
    expect(prove?.payload).toMatchObject({ tool: "http.request", impactTier: "remediate" });
    const requestAudit = await prisma.auditEvent.findFirst({
      where: { missionId: id, action: "tool.invoke", payload: { path: ["tool"], equals: "http.request" } },
    });
    expect(requestAudit?.payload).toMatchObject({ allow: true });

    expect((await post(`/missions/${id}/remediate/approve`)).body.error?.code).toBe("FORBIDDEN_SOD");
    expect((await post(`/missions/${id}/remediate/approve`, {}, lead2Token)).status).toBe(200);
    const draft = await post(`/missions/${id}/remediate/draft`);
    expect(draft.status).toBe(201);
    expect(draft.body.forge).toBe(false);

    const pausedTarget = docker(["pause", TARGET]);
    expect(pausedTarget.ok, pausedTarget.out).toBe(true);
    try {
      const blue = await post(`/missions/${id}/start`, { side: "blue" });
      expect(blue.status, JSON.stringify(blue.body)).toBe(200);
      const retestUntil = Date.now() + 45000;
      let retest = await prisma.retestResult.findFirst({ where: { missionId: id } });
      while (!retest && Date.now() < retestUntil) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        retest = await prisma.retestResult.findFirst({ where: { missionId: id } });
      }
      expect(retest).not.toBeNull();
      expect(retest?.outcome).toBe("blocked");
      const closedLoop = await prisma.auditEvent.findMany({
        where: { missionId: id, action: { in: ["blue.recommend", "fix_eval.retest", "change.propose", "agent.defend"] } },
      });
      expect(closedLoop.map((row) => row.action)).toEqual(expect.arrayContaining(["blue.recommend", "fix_eval.retest", "change.propose"]));
      const closed = await prisma.finding.findUniqueOrThrow({ where: { id: finding!.id } });
      expect(closed.status).toBe("closed");
      expect(closed.closedRetestId).toBe(retest!.id);
    } finally {
      docker(["unpause", TARGET]);
      await post(`/missions/${id}/kill`);
    }
    expect(leaked(id)).toEqual({ containers: "", network: "" });
  });
});
