import { randomUUID } from "node:crypto";
import IORedis from "ioredis";
import { PrismaClient, type Prisma } from "@prisma/client";
import { TargetLimiter, loadGuardrailConfig } from "@aidversary/guardrails";
import { createDockerSandbox } from "@aidversary/sandbox";
import { parseObserveIdentityMode } from "@aidversary/tool-broker";
import { guardSandbox } from "./guarded-sandbox";
import { startRunner } from "./runner";
import { signServiceToken } from "./service-token";
import { createDockerEngine } from "./stop-all";
import { prismaWatchdogDeps, startWatchdog } from "./watchdog";

const redisUrl = process.env.REDIS_URL;
const databaseUrl = process.env.DATABASE_URL;
const apiUrl = process.env.API_URL;
const serviceSecret = process.env.SERVICE_JWT_SECRET;
const workerSecret = process.env.WORKER_TOKEN_SECRET;
if (!redisUrl || !databaseUrl || !apiUrl || !serviceSecret || !workerSecret) {
  process.stderr.write("orchestrator is missing REDIS_URL, DATABASE_URL, API_URL, SERVICE_JWT_SECRET, or WORKER_TOKEN_SECRET\n");
  process.exit(1);
}

// Throws on an invalid guardrail layer: the runner must not start unguarded.
const guardrails = loadGuardrailConfig(process.env);
const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
const docker = createDockerEngine({ socketPath: process.env.DOCKER_SOCKET });

async function auditGuard(missionId: string, action: string, payload: Record<string, unknown>): Promise<void> {
  const mission = await prisma.mission.findUnique({ where: { id: missionId }, select: { orgId: true } });
  if (!mission) return;
  await prisma.auditEvent.create({
    data: {
      id: randomUUID(),
      orgId: mission.orgId,
      missionId,
      actorType: "system",
      actorId: "guardrails",
      action,
      resourceType: "mission",
      resourceId: missionId,
      payload: payload as Prisma.InputJsonValue,
    },
  });
}

const workerImage = process.env.WORKER_IMAGE ?? "aidversary-worker:0.1.0";
const sandbox = guardSandbox(createDockerSandbox({ image: workerImage, callbackContainer: process.env.CALLBACK_CONTAINER }), {
  config: guardrails,
  limiter: new TargetLimiter(new IORedis(redisUrl, { maxRetriesPerRequest: null }), guardrails.targets),
  audit: auditGuard,
  containerNetworks: (name) => docker.containerNetworks(name),
});

startRunner({
  redisUrl,
  databaseUrl,
  apiUrl,
  serviceSecret,
  workerSecret,
  workerImage,
  callbackContainer: process.env.CALLBACK_CONTAINER,
  observeIdentity: parseObserveIdentityMode(process.env.OBSERVE_IDENTITY),
  ollamaUrl: process.env.OLLAMA_URL ?? "http://host.docker.internal:11434",
  port: Number(process.env.PORT ?? 8092),
  sandbox,
}).then((runner) => {
  startWatchdog(
    prismaWatchdogDeps(prisma, async (missionId) => {
      const response = await fetch(`${runner.url}/missions/${missionId}/kill`, {
        method: "POST",
        headers: { authorization: `Bearer ${await signServiceToken(serviceSecret, missionId)}`, "content-type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error(`runner kill returned ${response.status}`);
    }),
    guardrails.watchdog.intervalMs,
    (error) => process.stderr.write(`guardrail watchdog: ${error instanceof Error ? error.message : String(error)}\n`),
  );
  process.stdout.write(`orchestrator listening on ${runner.port}\n`);
});
