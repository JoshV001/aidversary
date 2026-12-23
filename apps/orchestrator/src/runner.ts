import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Queue, QueueEvents, Worker } from "bullmq";
import IORedis from "ioredis";
import { PrismaClient } from "@prisma/client";
import { createDockerSandbox, type SandboxPolicy } from "@aidversary/sandbox";
import {
  createLocalSpiffeClient,
  decideTool,
  httpRequestMethod,
  isImpactTier,
  issueObserveIdentity,
  parseObserveIdentityMode,
  revokeMissionSpiffe,
  verifyObserveToken,
  type ImpactTier,
  type ObserveIdentityMode,
  type SpiffeJwks,
  type ToolRequest,
  type WorkerClaims,
} from "@aidversary/tool-broker";
import { runClosedLoopPass } from "./closed-loop-run";
import { runObserveLoop, writeAgentAudit } from "./observe-loop";
import { postInternal, verifyServiceToken } from "./service-token";
import { decideFinish, parseLifecyclePolicy, type LifecyclePolicy } from "./lifecycle-policy";

export type RunnerConfig = {
  redisUrl: string;
  databaseUrl: string;
  apiUrl: string;
  serviceSecret: string;
  workerSecret: string;
  workerImage: string;
  callbackContainer?: string;
  port?: number;
  observeIdentity?: ObserveIdentityMode;
  ollamaUrl?: string;
  lifecycle?: LifecyclePolicy;
  /** Override the sandbox driver (tests). */
  sandbox?: ReturnType<typeof createDockerSandbox>;
};

type JobData = { missionId: string; kind: "start" | "kill" | "observe" | "pause" | "resume" | "defend" | "closed_loop" };

const CONTROL_QUEUE = "aidversary-missions";
// Observe passes run on their own queue so pause/resume/kill are not stuck behind a pass in flight.
const OBSERVE_QUEUE = "aidversary-observe";
const OBSERVE_JOB = { removeOnComplete: 20, removeOnFail: 40 };

export async function startRunner(config: RunnerConfig) {
  const prisma = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
  const connection = () => new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue<JobData>(CONTROL_QUEUE, { connection: connection() });
  const events = new QueueEvents(CONTROL_QUEUE, { connection: connection() });
  const observeQueue = new Queue<JobData>(OBSERVE_QUEUE, { connection: connection() });
  const sandbox = config.sandbox ?? createDockerSandbox({ image: config.workerImage, callbackContainer: config.callbackContainer });
  const lifecycle = config.lifecycle ?? parseLifecyclePolicy();
  const redis = connection();
  const observeMode = config.observeIdentity ?? parseObserveIdentityMode(process.env.OBSERVE_IDENTITY);
  const ollamaUrl = config.ollamaUrl ?? process.env.OLLAMA_URL ?? "http://host.docker.internal:11434";
  const spiffe = createLocalSpiffeClient();
  let cachedJwks: SpiffeJwks | null = null;

  function refreshJwks(): SpiffeJwks | null {
    if (observeMode === "hmac") return null;
    cachedJwks = spiffe.loadJwks();
    return cachedJwks;
  }

  async function postApi(missionId: string, path: string, body: unknown): Promise<void> {
    const posted = await postInternal(config.apiUrl, config.serviceSecret, missionId, path, body);
    if (!posted.ok) throw new Error(`api ${path} returned ${posted.status}`);
  }

  function auditTool(missionId: string, orgId: string, payload: Record<string, unknown>): Promise<void> {
    return writeAgentAudit(prisma, missionId, orgId, "tool.invoke", { ...payload, role: "red", profile: "red" });
  }

  async function executeTool(
    missionId: string,
    request: ToolRequest,
    tokenClaims?: WorkerClaims,
  ) {
    const mission = await prisma.mission.findUnique({ where: { id: missionId } });
    if (!mission) return { status: 404 as const, body: { error: "not found" } };
    const policy = mission.compiledPolicy as {
      destinations?: Array<{ host?: string; value: string }>;
      budgets?: { maxToolCalls?: number };
      tools?: string[];
      impactTierMax?: string;
    } | null;
    const calls = await redis.incr(`aidversary:tool-calls:${mission.id}`);
    const revoked = (await redis.get(`aidversary:revoked:${mission.id}`)) === "1";
    const tier: ImpactTier = isImpactTier(mission.impactTierMax) ? mission.impactTierMax : "observe";
    const claims: WorkerClaims = tokenClaims
      ? { ...tokenClaims, tier }
      : {
          missionId,
          role: "red_operator",
          tier,
          exp: Math.floor(Date.now() / 1000) + 900,
          jti: randomUUID(),
        };
    const decision = decideTool({
      claims,
      request,
      destinations: policy?.destinations ?? [],
      paused: mission.status !== "running",
      revoked,
      toolCalls: calls - 1,
      maxToolCalls: policy?.budgets?.maxToolCalls ?? 0,
      policyTools: policy?.tools,
    });
    await auditTool(mission.id, mission.orgId, { tool: request.tool, allow: decision.allow, reason: decision.reason, host: decision.host ?? null, tier });
    if (!decision.allow) return { status: 403 as const, body: decision };
    const result = await runInWorker(sandbox, mission.id, request);
    return { status: 200 as const, body: { ...decision, result } };
  }

  async function issueMissionIdentity(missionId: string, tier: ImpactTier) {
    const identity = issueObserveIdentity(
      config.workerSecret,
      { missionId, role: "red_operator", tier },
      { mode: observeMode, spiffe },
    );
    if (identity.kind === "spiffe-jwt-svid") refreshJwks();
    await redis.set(`aidversary:worker:${missionId}`, identity.token, "EX", 900);
    await redis.set(
      `aidversary:worker-kind:${missionId}`,
      JSON.stringify({ kind: identity.kind, spiffePreferred: identity.spiffePreferred }),
      "EX",
      900,
    );
    await redis.del(`aidversary:revoked:${missionId}`);
    return identity;
  }

  async function ensureSandbox(mission: { id: string; compiledPolicy: unknown }) {
    const policy = mission.compiledPolicy as SandboxPolicy | null;
    if (!policy) throw new Error("mission has no compiled policy");
    // create() replaces any leftover worker for this mission, including after observe teardown.
    await sandbox.create({ missionId: mission.id, policy });
  }

  async function finishMission(missionId: string, result: Record<string, unknown>): Promise<void> {
    const openFindings = await prisma.finding.count({ where: { missionId, status: "candidate" } });
    const decision = decideFinish(lifecycle, { ok: result.ok === true, reason: typeof result.reason === "string" ? result.reason : undefined }, { openFindings });
    if (decision.action === "hold") return;
    try {
      await postApi(missionId, `/v1/internal/missions/${missionId}/events`, {
        status: decision.action === "complete" ? "completed" : "failed",
        reason: decision.reason,
      });
    } catch {
      // The API refused the transition (killed/paused meanwhile): the other path owns teardown.
      return;
    }
    if (!lifecycle.teardownOnFinish) return;
    await sandbox.destroy(missionId);
    await redis.set(`aidversary:revoked:${missionId}`, "1");
    await redis.del(`aidversary:worker:${missionId}`, `aidversary:worker-kind:${missionId}`);
    revokeMissionSpiffe(missionId);
    spiffe.deleteMissionEntry(missionId);
  }

  const worker = new Worker<JobData>(
    CONTROL_QUEUE,
    async (job) => {
      if (job.data.kind === "start") {
        const mission = await prisma.mission.findUnique({ where: { id: job.data.missionId } });
        if (!mission || mission.status !== "authorized") throw new Error("mission is not authorized");
        const policy = mission.compiledPolicy as SandboxPolicy | null;
        if (!policy) throw new Error("mission has no compiled policy");
        const created = await sandbox.create({ missionId: mission.id, policy });
        let identity: ReturnType<typeof issueObserveIdentity>;
        try {
          const tier: ImpactTier = isImpactTier(mission.impactTierMax) ? mission.impactTierMax : "observe";
          identity = await issueMissionIdentity(mission.id, tier);
          await postApi(mission.id, `/v1/internal/missions/${mission.id}/events`, { status: "running" });
        } catch (error) {
          // A half-started mission must not leave a worker container or network behind.
          await sandbox.destroy(mission.id).catch(() => undefined);
          await redis.del(`aidversary:worker:${mission.id}`, `aidversary:worker-kind:${mission.id}`);
          throw error;
        }
        // Kick the red/observe pass after the sandbox is up; do not block start completion.
        await observeQueue.add("observe", { kind: "observe", missionId: mission.id }, OBSERVE_JOB);
        return { containerId: created.id, name: created.name, identity: identity.kind };
      }
      if (job.data.kind === "pause") {
        await sandbox.pause?.(job.data.missionId);
        return { paused: Boolean(sandbox.pause) };
      }
      if (job.data.kind === "resume") {
        await sandbox.resume?.(job.data.missionId);
        const finished = await prisma.auditEvent.findFirst({
          where: { missionId: job.data.missionId, action: "agent.observe", payload: { path: ["status"], equals: "completed" } },
          select: { id: true },
        });
        const pending = (await observeQueue.getJobs(["active", "waiting", "delayed"])).some(
          (queued) => queued?.data.missionId === job.data.missionId,
        );
        // A pass cut short by the pause never reached its end: run it again unless one is still queued or thawing.
        const requeue = !finished && !pending;
        if (requeue) await observeQueue.add("observe", { kind: "observe", missionId: job.data.missionId }, OBSERVE_JOB);
        return { resumed: Boolean(sandbox.resume), observeRequeued: requeue };
      }
      if (job.data.kind === "defend") {
        const mission = await prisma.mission.findUnique({ where: { id: job.data.missionId } });
        if (!mission) throw new Error("mission is missing");
        await ensureSandbox(mission);
        const tier: ImpactTier = isImpactTier(mission.impactTierMax) ? mission.impactTierMax : "observe";
        const identity = await issueMissionIdentity(mission.id, tier);
        await observeQueue.add("closed_loop", { kind: "closed_loop", missionId: mission.id }, OBSERVE_JOB);
        return { defended: true, identity: identity.kind };
      }
      await sandbox.destroy(job.data.missionId);
      await redis.set(`aidversary:revoked:${job.data.missionId}`, "1");
      await redis.del(`aidversary:worker:${job.data.missionId}`, `aidversary:worker-kind:${job.data.missionId}`);
      revokeMissionSpiffe(job.data.missionId);
      spiffe.deleteMissionEntry(job.data.missionId);
      await postApi(job.data.missionId, "/v1/internal/kill-ack", { missionId: job.data.missionId });
      return { destroyed: true };
    },
    { connection: connection() },
  );

  const observeWorker = new Worker<JobData>(
    OBSERVE_QUEUE,
    async (job) => {
      const missionId = job.data.missionId;
      const invokeTool = async (tool: string, args: Record<string, string>) => {
        const outcome = await executeTool(missionId, { tool, args });
        if (outcome.status !== 200) {
          throw new Error(typeof outcome.body === "object" && outcome.body && "reason" in outcome.body ? String((outcome.body as { reason?: string }).reason) : `tool ${tool} denied`);
        }
        const result = (outcome.body as { result?: { status?: number; records?: string; proposed?: boolean } }).result ?? {};
        return result;
      };
      const loopDeps = {
        prisma,
        missionId,
        apiUrl: config.apiUrl,
        serviceSecret: config.serviceSecret,
        ollamaUrl,
        modelResolution: lifecycle.modelResolution,
        isRevoked: async () => (await redis.get(`aidversary:revoked:${missionId}`)) === "1",
        isPaused: async () => (await prisma.mission.findUnique({ where: { id: missionId }, select: { status: true } }))?.status === "paused",
        invokeTool,
      };
      if (job.data.kind === "closed_loop") {
        const result = await runClosedLoopPass(loopDeps);
        await finishMission(missionId, result);
        return result;
      }
      const result = await runObserveLoop(loopDeps);
      await finishMission(missionId, result);
      return result;
    },
    { connection: connection() },
  );

  async function enqueue(kind: JobData["kind"], missionId: string) {
    const job = await queue.add(kind, { kind, missionId }, { removeOnComplete: 20, removeOnFail: 20 });
    return job.waitUntilFinished(events, 60_000);
  }

  async function authorized(req: IncomingMessage, missionId?: string): Promise<boolean> {
    const header = req.headers.authorization ?? "";
    if (!header.startsWith("Bearer ")) return false;
    const payload = await verifyServiceToken(config.serviceSecret, header.slice("Bearer ".length));
    if (!payload) return false;
    return !missionId || payload.missionId === missionId;
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://orchestrator");
      if (req.method === "GET" && url.pathname === "/healthz") {
        return send(res, 200, {
          ok: true,
          observeIdentity: observeMode,
          spireAvailable: spiffe.available(),
          ollamaUrl,
        });
      }
      if (req.method === "GET" && url.pathname === "/sandboxes") {
        if (!(await authorized(req))) return send(res, 401, { error: "unauthorized" });
        const live = await sandbox.listWorkers();
        const items = [];
        for (const row of live) {
          const rawKind = await redis.get(`aidversary:worker-kind:${row.missionId}`);
          let identity = "hmac-worker-token";
          let spiffePreferred = false;
          if (rawKind) {
            try {
              const parsed = JSON.parse(rawKind) as { kind?: string; spiffePreferred?: boolean };
              identity = parsed.kind ?? identity;
              spiffePreferred = Boolean(parsed.spiffePreferred);
            } catch {
              /* keep defaults */
            }
          }
          items.push({ ...row, identity, spiffePreferred });
        }
        return send(res, 200, { items, source: "docker", observeIdentity: observeMode });
      }
      const start = /^\/missions\/([^/]+)\/start$/.exec(url.pathname);
      const kill = /^\/missions\/([^/]+)\/kill$/.exec(url.pathname);
      const defend = /^\/missions\/([^/]+)\/defend$/.exec(url.pathname);
      const pause = /^\/missions\/([^/]+)\/(pause|resume)$/.exec(url.pathname);
      const tool = /^\/missions\/([^/]+)\/tools$/.exec(url.pathname);
      if (req.method === "POST" && pause) {
        if (!(await authorized(req, pause[1]))) return send(res, 401, { error: "unauthorized" });
        const result = await enqueue(pause[2] as "pause" | "resume", pause[1]);
        return send(res, 200, result);
      }
      if (req.method === "POST" && start) {
        if (!(await authorized(req, start[1]))) return send(res, 401, { error: "unauthorized" });
        const result = await enqueue("start", start[1]);
        return send(res, 200, result);
      }
      if (req.method === "POST" && kill) {
        if (!(await authorized(req, kill[1]))) return send(res, 401, { error: "unauthorized" });
        const result = await enqueue("kill", kill[1]);
        return send(res, 200, result);
      }
      if (req.method === "POST" && defend) {
        if (!(await authorized(req, defend[1]))) return send(res, 401, { error: "unauthorized" });
        const result = await enqueue("defend", defend[1]);
        return send(res, 200, result);
      }
      if (req.method === "POST" && tool) {
        const body = (await readJson(req)) as { token?: string; tool?: string; args?: Record<string, string> };
        const jwks = cachedJwks ?? refreshJwks();
        const claims = body.token ? verifyObserveToken(config.workerSecret, body.token, { jwks }) : null;
        if (!claims || claims.missionId !== tool[1]) return send(res, 401, { error: "unauthorized" });
        const outcome = await executeTool(tool[1], { tool: body.tool ?? "", args: body.args }, claims);
        return send(res, outcome.status, outcome.body);
      }
      send(res, 404, { error: "not found" });
    } catch (error) {
      send(res, 409, { error: error instanceof Error ? error.message : "runner failed" });
    }
  });

  await new Promise<void>((resolve) => server.listen(config.port ?? 0, "0.0.0.0", resolve));
  const address = server.address() as AddressInfo;
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await worker.close();
      await observeWorker.close();
      await events.close();
      await queue.close();
      await observeQueue.close();
      redis.disconnect();
      await prisma.$disconnect();
    },
  };
}

async function curlStatus(
  sandbox: { exec(missionId: string, command: string[]): Promise<string> },
  missionId: string,
  command: string[],
): Promise<{ status: number }> {
  try {
    const output = await sandbox.exec(missionId, command);
    return { status: Number(output.trim()) || 0 };
  } catch (error) {
    // curl writes %{http_code} even on connect failures (often "000"); never throw into observe.
    const text = error instanceof Error ? error.message : String(error);
    const match = /(\d{3})\s*$/.exec(text.trim());
    return { status: match ? Number(match[1]) : 0 };
  }
}

async function runInWorker(sandbox: { exec(missionId: string, command: string[]): Promise<string> }, missionId: string, request: ToolRequest) {
  if (request.tool === "http.get") {
    return curlStatus(sandbox, missionId, ["curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "-m", "5", request.args?.url ?? ""]);
  }
  if (request.tool === "http.request") {
    const method = httpRequestMethod(request.args);
    if (!method) throw new Error("http.request method is not allowed");
    const command = ["curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "-m", "5", "-X", method];
    if (request.args?.body) command.push("--data", request.args.body);
    command.push(request.args?.url ?? "");
    const result = await curlStatus(sandbox, missionId, command);
    return { ...result, method };
  }
  if (request.tool === "dns.resolve") {
    const output = await sandbox.exec(missionId, ["getent", "hosts", request.args?.name ?? ""]);
    return { records: output.trim() };
  }
  if (request.tool === "change.propose") {
    return {
      proposed: true,
      applied: false,
      forge: false,
      summary: request.args?.summary ?? "change proposed",
      url: request.args?.url ?? null,
    };
  }
  throw new Error("tool is not executable");
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("error", reject);
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      resolve(raw ? JSON.parse(raw) : {});
    });
  });
}
