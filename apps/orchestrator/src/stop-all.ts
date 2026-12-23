/**
 * Host-level stop-all. Works with the API and orchestrator down: talks to the Docker socket directly,
 * optionally revokes worker tokens in Redis and marks missions killed in Postgres.
 * Node built-ins only, so it runs unbuilt: `node apps/orchestrator/src/stop-all.ts [--dry-run] ...`.
 */
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { connect } from "node:net";

export type LabelledResource = { id: string; name: string; missionId: string | null };

export type DockerEngine = {
  listContainers(labels: string[]): Promise<LabelledResource[]>;
  removeContainer(id: string): Promise<void>;
  stopContainer(name: string): Promise<void>;
  listNetworks(labels: string[]): Promise<LabelledResource[]>;
  disconnectAll(id: string): Promise<void>;
  removeNetwork(id: string): Promise<void>;
  /** Networks a container is attached to; null when it does not exist. */
  containerNetworks(name: string): Promise<string[] | null>;
};

export type RevocationStore = { revoke(missionIds: string[]): Promise<void> };

export type MissionStore = {
  /** Mark running/paused/kill_requested missions killed (all when `ids` is null) and audit it; returns the ids moved. */
  killActive(ids: string[] | null): Promise<string[]>;
};

export type StopAllOptions = {
  labels: string[];
  missionIds?: string[];
  dryRun?: boolean;
  stopContainers?: string[];
  labelKey?: string;
};

export type StopAllReport = {
  ok: boolean;
  dryRun: boolean;
  stopped: string[];
  containers: string[];
  networks: string[];
  missions: string[];
  revoked: string[];
  errors: string[];
};

export const DEFAULT_LABEL_KEY = "aidversary.mission";
const ACTIVE = ["running", "paused", "kill_requested"];

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

export async function stopAll(
  deps: { docker: DockerEngine; revocations?: RevocationStore; missions?: MissionStore },
  options: StopAllOptions,
): Promise<StopAllReport> {
  const dryRun = Boolean(options.dryRun);
  const key = options.labelKey ?? DEFAULT_LABEL_KEY;
  const report: StopAllReport = { ok: false, dryRun, stopped: [], containers: [], networks: [], missions: [], revoked: [], errors: [] };
  const attempt = async (label: string, work: () => Promise<void>) => {
    if (dryRun) return true;
    try {
      await work();
      return true;
    } catch (error) {
      report.errors.push(`${label}: ${message(error)}`);
      return false;
    }
  };

  // Stop the runner first so it cannot start a sandbox while we tear the others down.
  for (const name of options.stopContainers ?? []) {
    if (await attempt(`stop ${name}`, () => deps.docker.stopContainer(name))) report.stopped.push(name);
  }

  const filters = options.missionIds?.length
    ? options.missionIds.map((id) => [`${key}=${id}`, ...options.labels])
    : [[key, ...options.labels]];
  const seen: LabelledResource[] = [];
  const list = async (kind: "containers" | "networks") => {
    const found = new Map<string, LabelledResource>();
    for (const labels of filters) {
      try {
        const rows = kind === "containers" ? await deps.docker.listContainers(labels) : await deps.docker.listNetworks(labels);
        for (const row of rows) found.set(row.id, row);
      } catch (error) {
        report.errors.push(`list ${kind}: ${message(error)}`);
      }
    }
    seen.push(...found.values());
    return [...found.values()];
  };

  for (const container of await list("containers")) {
    if (await attempt(`remove container ${container.id} (${container.name})`, () => deps.docker.removeContainer(container.id))) {
      report.containers.push(container.id);
    }
  }
  for (const network of await list("networks")) {
    const removed = await attempt(`remove network ${network.id} (${network.name})`, async () => {
      await deps.docker.disconnectAll(network.id);
      await deps.docker.removeNetwork(network.id);
    });
    if (removed) report.networks.push(network.id);
  }

  const discovered = options.missionIds?.length
    ? options.missionIds
    : unique(seen.map((row) => row.missionId).filter((id): id is string => Boolean(id)));
  let killed: string[] = discovered;
  if (deps.missions && !dryRun) {
    const scope = options.missionIds?.length ? options.missionIds : options.labels.length ? discovered : null;
    if (!scope || scope.length) {
      try {
        killed = await deps.missions.killActive(scope);
      } catch (error) {
        report.errors.push(`mark missions killed: ${message(error)}`);
      }
    }
  }
  report.missions = killed;

  const revoke = unique([...discovered, ...killed]);
  if (deps.revocations && revoke.length && (await attempt("revoke worker tokens", () => deps.revocations!.revoke(revoke)))) {
    report.revoked = dryRun ? [] : revoke;
  }

  report.ok = report.errors.length === 0;
  return report;
}

function dockerSocket(env: NodeJS.ProcessEnv): string {
  if (env.DOCKER_SOCKET) return env.DOCKER_SOCKET;
  if (env.DOCKER_HOST?.startsWith("unix://")) return env.DOCKER_HOST.slice("unix://".length);
  return "/var/run/docker.sock";
}

export function createDockerEngine(options: { socketPath?: string; labelKey?: string; timeoutMs?: number } = {}): DockerEngine {
  const socketPath = options.socketPath ?? dockerSocket(process.env);
  const labelKey = options.labelKey ?? DEFAULT_LABEL_KEY;
  const timeoutMs = options.timeoutMs ?? 15_000;

  function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request(
        { socketPath, path, method, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {} },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: unknown = null;
            try {
              json = text ? JSON.parse(text) : null;
            } catch {
              json = text;
            }
            resolve({ status: res.statusCode ?? 0, json });
          });
        },
      );
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`docker ${method} ${path} timed out`)));
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async function expect(method: string, path: string, ok: number[], body?: unknown) {
    const response = await call(method, path, body);
    if (!ok.includes(response.status)) {
      const detail = (response.json as { message?: string } | null)?.message ?? JSON.stringify(response.json);
      throw new Error(`docker ${method} ${path} returned ${response.status}: ${detail}`);
    }
    return response.json;
  }

  const filter = (labels: string[]) => encodeURIComponent(JSON.stringify({ label: labels }));
  const mission = (labels: Record<string, string> | null | undefined) => labels?.[labelKey] ?? null;

  return {
    async listContainers(labels) {
      const rows = (await expect("GET", `/containers/json?all=1&filters=${filter(labels)}`, [200])) as Array<{
        Id: string;
        Names?: string[];
        Labels?: Record<string, string>;
      }>;
      return rows.map((row) => ({ id: row.Id, name: (row.Names?.[0] ?? "").replace(/^\//, ""), missionId: mission(row.Labels) }));
    },
    async removeContainer(id) {
      await expect("DELETE", `/containers/${encodeURIComponent(id)}?force=1&v=1`, [204, 404]);
    },
    async stopContainer(name) {
      await expect("POST", `/containers/${encodeURIComponent(name)}/stop?t=5`, [204, 304, 404]);
    },
    async listNetworks(labels) {
      const rows = (await expect("GET", `/networks?filters=${filter(labels)}`, [200])) as Array<{
        Id: string;
        Name: string;
        Labels?: Record<string, string>;
      }>;
      return rows.map((row) => ({ id: row.Id, name: row.Name, missionId: mission(row.Labels) }));
    },
    async disconnectAll(id) {
      const info = (await expect("GET", `/networks/${encodeURIComponent(id)}`, [200, 404])) as { Containers?: Record<string, unknown> } | null;
      for (const container of Object.keys(info?.Containers ?? {})) {
        await expect("POST", `/networks/${encodeURIComponent(id)}/disconnect`, [200, 404], { Container: container, Force: true });
      }
    },
    async removeNetwork(id) {
      await expect("DELETE", `/networks/${encodeURIComponent(id)}`, [204, 404]);
    },
    async containerNetworks(name) {
      const response = await call("GET", `/containers/${encodeURIComponent(name)}/json`);
      if (response.status === 404) return null;
      if (response.status !== 200) throw new Error(`docker inspect ${name} returned ${response.status}`);
      const networks = (response.json as { NetworkSettings?: { Networks?: Record<string, unknown> } }).NetworkSettings?.Networks ?? {};
      return Object.keys(networks);
    },
  };
}

function resp(args: string[]): string {
  return `*${args.length}\r\n${args.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join("")}`;
}

/** Minimal RESP client: every command used here answers with a single-line reply. */
function redisPipeline(url: string, commands: string[][], timeoutMs: number): Promise<void> {
  const parsed = new URL(url);
  const preamble: string[][] = [];
  if (parsed.password) preamble.push(parsed.username ? ["AUTH", decodeURIComponent(parsed.username), decodeURIComponent(parsed.password)] : ["AUTH", decodeURIComponent(parsed.password)]);
  const db = parsed.pathname.replace(/^\//, "");
  if (db) preamble.push(["SELECT", db]);
  const all = [...preamble, ...commands];
  return new Promise((resolve, reject) => {
    const socket = connect({ host: parsed.hostname, port: Number(parsed.port || 6379) });
    let buffer = "";
    let replies = 0;
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error("redis timed out")));
    socket.on("connect", () => socket.write(all.map(resp).join("")));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index: number;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (line.startsWith("-")) {
          socket.destroy();
          reject(new Error(`redis: ${line.slice(1)}`));
          return;
        }
        replies += 1;
        if (replies === all.length) {
          socket.end();
          resolve();
        }
      }
    });
    socket.on("error", reject);
  });
}

export function createRedisRevocations(url: string, options: { prefix?: string; timeoutMs?: number } = {}): RevocationStore {
  const prefix = options.prefix ?? "aidversary";
  return {
    revoke(missionIds) {
      const commands = missionIds.flatMap((id) => [
        ["SET", `${prefix}:revoked:${id}`, "1"],
        ["DEL", `${prefix}:worker:${id}`, `${prefix}:worker-kind:${id}`],
      ]);
      return redisPipeline(url, commands, options.timeoutMs ?? 5000);
    },
  };
}

type PrismaLike = {
  mission: {
    findMany(args: unknown): Promise<Array<{ id: string; orgId: string; status: string }>>;
  };
  $transaction<T>(work: (tx: {
    mission: { updateMany(args: unknown): Promise<{ count: number }> };
    auditEvent: { create(args: unknown): Promise<unknown> };
  }) => Promise<T>): Promise<T>;
  $disconnect(): Promise<void>;
};

export const STOP_ALL_ACTOR = "stop-all-cli";

export async function createPrismaMissions(databaseUrl: string): Promise<MissionStore & { close(): Promise<void> }> {
  const mod = (await import("@prisma/client")) as unknown as { PrismaClient?: new (options: unknown) => PrismaLike; default?: { PrismaClient?: new (options: unknown) => PrismaLike } };
  const Client = mod.PrismaClient ?? mod.default?.PrismaClient;
  if (!Client) throw new Error("@prisma/client is not generated");
  const prisma = new Client({ datasources: { db: { url: databaseUrl } } });
  return {
    async killActive(ids) {
      const rows = await prisma.mission.findMany({
        where: { status: { in: ACTIVE }, ...(ids ? { id: { in: ids } } : {}) },
        select: { id: true, orgId: true, status: true },
      });
      const moved: string[] = [];
      for (const row of rows) {
        const done = await prisma.$transaction(async (tx) => {
          const updated = await tx.mission.updateMany({ where: { id: row.id, status: { in: ACTIVE } }, data: { status: "killed" } });
          if (updated.count === 0) return false;
          await tx.auditEvent.create({
            data: {
              id: randomUUID(),
              orgId: row.orgId,
              missionId: row.id,
              actorType: "system",
              actorId: STOP_ALL_ACTOR,
              action: "kill_switch",
              resourceType: "mission",
              resourceId: row.id,
              payload: { source: "host-cli", from: row.status },
            },
          });
          return true;
        });
        if (done) moved.push(row.id);
      }
      return moved;
    },
    close: () => prisma.$disconnect(),
  };
}

export type StopAllArgs = { dryRun: boolean; missionIds: string[]; labels: string[]; stopContainers: string[]; db: boolean; redis: boolean };

const USAGE = `usage: stop-all [--dry-run] [--mission <id>]... [--label key=value]... [--stop-container <name>]... [--no-db] [--no-redis]
  Removes every sandbox container and network labelled ${DEFAULT_LABEL_KEY} (narrowed by --mission/--label),
  revokes worker tokens when REDIS_URL is set and marks missions killed when DATABASE_URL is set.
  Env: DOCKER_SOCKET or DOCKER_HOST=unix://..., REDIS_URL, DATABASE_URL, AIDVERSARY_STOP_ALL_CONTAINERS (comma list).`;

export function parseArgs(argv: string[]): StopAllArgs {
  const args: StopAllArgs = { dryRun: false, missionIds: [], labels: [], stopContainers: [], db: true, redis: true };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      const next = argv[++index];
      if (!next || next.startsWith("--")) throw new Error(`${flag} needs a value\n${USAGE}`);
      return next;
    };
    if (flag === "--dry-run") args.dryRun = true;
    else if (flag === "--mission") args.missionIds.push(value());
    else if (flag === "--label") args.labels.push(value());
    else if (flag === "--stop-container") args.stopContainers.push(value());
    else if (flag === "--no-db") args.db = false;
    else if (flag === "--no-redis") args.redis = false;
    else throw new Error(`unknown argument ${flag}\n${USAGE}`);
  }
  return args;
}

async function main(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const args = parseArgs(argv);
  const extra = (process.env.AIDVERSARY_STOP_ALL_CONTAINERS ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  const setupErrors: string[] = [];
  let missions: (MissionStore & { close(): Promise<void> }) | undefined;
  if (args.db && process.env.DATABASE_URL) {
    try {
      missions = await createPrismaMissions(process.env.DATABASE_URL);
    } catch (error) {
      setupErrors.push(`database: ${message(error)}`);
    }
  }
  const revocations = args.redis && process.env.REDIS_URL ? createRedisRevocations(process.env.REDIS_URL) : undefined;
  try {
    const report = await stopAll(
      { docker: createDockerEngine(), revocations, missions },
      { labels: args.labels, missionIds: args.missionIds, dryRun: args.dryRun, stopContainers: unique([...args.stopContainers, ...extra]) },
    );
    report.errors.unshift(...setupErrors);
    report.ok = report.errors.length === 0;
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.ok ? 0 : 1;
  } finally {
    await missions?.close().catch(() => undefined);
  }
}

if (process.argv[1] && /stop-all\.(ts|js)$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`${message(error)}\n`);
      process.exit(2);
    },
  );
}
