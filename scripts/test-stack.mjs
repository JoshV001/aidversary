#!/usr/bin/env node
/**
 * Throwaway test stack: an isolated docker compose project named
 * `aidversary-test-<id>` (postgres, redis, minio, inert target + decoy) on random
 * loopback ports. It never reads or writes the lab stack.
 *
 *   node scripts/test-stack.mjs run -- <cmd...>    up, run cmd with the env, always tear down
 *   node scripts/test-stack.mjs prove -- <cmd...>  like run, then assert non-test docker state is unchanged
 *   node scripts/test-stack.mjs guard -- <cmd...>  run cmd (no stack of its own) and assert the same, e.g. `guard -- pnpm verify`
 *   node scripts/test-stack.mjs up                 start a stack and print `export` lines
 *   node scripts/test-stack.mjs down <project>     remove one stack
 *   node scripts/test-stack.mjs prune              remove every leftover aidversary-test-* stack
 *   node scripts/test-stack.mjs list               list throwaway stacks
 *
 * Env overrides: AIDVERSARY_TEST_PREFIX, AIDVERSARY_TEST_WORKER_IMAGE,
 * AIDVERSARY_TEST_SKIP_BUILD=1, AIDVERSARY_TEST_TARGET_IMAGE / _PORT,
 * AIDVERSARY_TEST_{POSTGRES,REDIS,MINIO}_IMAGE.
 * `prove` optionally fingerprints a protected database through
 * AIDVERSARY_PROTECT_DB_PSQL (a shell command prefix that runs psql, e.g.
 * "docker exec <container> psql -U <user> -d <db> -Atc").
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const composeFile = path.join(root, "infra/compose/docker-compose.test.yml");
const PREFIX = process.env.AIDVERSARY_TEST_PREFIX || "aidversary-test";

function sh(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: "utf8", ...options });
  return { ok: result.status === 0, out: `${result.stdout ?? ""}`, err: `${result.stderr ?? ""}` };
}

function compose(project, env, args, options = {}) {
  return sh("docker", ["compose", "-p", project, "-f", composeFile, ...args], {
    env: { ...process.env, ...env },
    ...options,
  });
}

function must(result, what) {
  if (!result.ok) throw new Error(`${what} failed:\n${result.err || result.out}`);
  return result.out;
}

function hostPort(project, env, service, port) {
  const out = must(compose(project, env, ["port", service, String(port)]), `docker compose port ${service}`).trim();
  return Number(out.split(":").pop());
}

export function up() {
  const id = randomBytes(4).toString("hex");
  const project = `${PREFIX}-${id}`;
  const pg = { user: "aidtest", password: randomBytes(12).toString("hex"), db: `aidversary_test_${id}` };
  const minio = { user: "aidtest", password: randomBytes(12).toString("hex") };
  const workerImage = process.env.AIDVERSARY_TEST_WORKER_IMAGE || "aidversary-worker:test";
  const composeEnv = {
    AIDVERSARY_TEST_PROJECT: project,
    AIDVERSARY_TEST_PG_USER: pg.user,
    AIDVERSARY_TEST_PG_PASSWORD: pg.password,
    AIDVERSARY_TEST_PG_DB: pg.db,
    AIDVERSARY_TEST_MINIO_USER: minio.user,
    AIDVERSARY_TEST_MINIO_PASSWORD: minio.password,
  };

  if (process.env.AIDVERSARY_TEST_SKIP_BUILD !== "1") {
    must(sh("docker", ["build", "-q", "-t", workerImage, path.join(root, "infra/sandbox")]), "worker image build");
  }
  try {
    must(compose(project, composeEnv, ["up", "-d", "--wait", "--quiet-pull"]), "docker compose up");
    const env = {
      ...composeEnv,
      AIDVERSARY_TEST_DB: "1",
      DATABASE_URL: `postgresql://${pg.user}:${pg.password}@127.0.0.1:${hostPort(project, composeEnv, "postgres", 5432)}/${pg.db}?schema=public`,
      SECRETS_KEY: randomBytes(32).toString("base64"),
      AIDVERSARY_TEST_REDIS_URL: `redis://127.0.0.1:${hostPort(project, composeEnv, "redis", 6379)}`,
      AIDVERSARY_TEST_MINIO_URL: `http://127.0.0.1:${hostPort(project, composeEnv, "minio", 9000)}`,
      AIDVERSARY_TEST_TARGET_HOST: `${project}-target`,
      AIDVERSARY_TEST_TARGET_PORT: process.env.AIDVERSARY_TEST_TARGET_PORT || "80",
      AIDVERSARY_TEST_DECOY_HOST: `${project}-decoy`,
      AIDVERSARY_TEST_WORKER_IMAGE: workerImage,
    };
    must(
      sh("pnpm", ["--filter", "@aidversary/db", "exec", "prisma", "migrate", "deploy"], {
        cwd: root,
        env: { ...process.env, ...env },
      }),
      "prisma migrate deploy (throwaway db)",
    );
    return { project, env };
  } catch (error) {
    down(project, composeEnv);
    throw error;
  }
}

export function down(project, env = {}) {
  if (!project.startsWith(`${PREFIX}-`)) throw new Error(`refusing to remove non-test project "${project}"`);
  const defaults = {
    AIDVERSARY_TEST_PG_USER: "x",
    AIDVERSARY_TEST_PG_PASSWORD: "x",
    AIDVERSARY_TEST_PG_DB: "x",
    AIDVERSARY_TEST_MINIO_USER: "x",
    AIDVERSARY_TEST_MINIO_PASSWORD: "x",
  };
  compose(project, { ...defaults, ...env, AIDVERSARY_TEST_PROJECT: project }, ["down", "-v", "--remove-orphans", "-t", "2"]);
}

function listProjects() {
  const out = sh("docker", ["ps", "-a", "--filter", "label=aidversary.test=1", "--format", '{{.Label "com.docker.compose.project"}}']).out;
  return [...new Set(out.split("\n").map((line) => line.trim()).filter((name) => name.startsWith(`${PREFIX}-`)))];
}

function sandboxLeftovers() {
  const out = sh("docker", ["ps", "-a", "--format", "{{.Names}}", "--filter", "label=aidversary.mission"]).out;
  return out.split("\n").filter(Boolean);
}

function fingerprint() {
  const ids = sh("docker", ["ps", "-aq", "--no-trunc"]).out.split("\n").filter(Boolean);
  const containers = ids.length
    ? sh("docker", ["inspect", "--format", "{{.Name}}|{{.Id}}|{{.State.Status}}|{{.State.StartedAt}}|{{.RestartCount}}", ...ids]).out
    : "";
  const protectedContainers = containers
    .split("\n")
    .filter((line) => line && !line.startsWith(`/${PREFIX}-`))
    .sort();
  const networks = sh("docker", ["network", "ls", "--format", "{{.Name}}"]).out
    .split("\n")
    .filter((name) => name && !name.startsWith(`${PREFIX}-`))
    .sort();
  let database = null;
  const psql = process.env.AIDVERSARY_PROTECT_DB_PSQL;
  if (psql) {
    const query =
      "select relname, n_tup_ins, n_tup_upd, n_tup_del from pg_stat_user_tables order by relname";
    const result = sh("sh", ["-c", `${psql} "${query}"`]);
    if (!result.ok) throw new Error(`AIDVERSARY_PROTECT_DB_PSQL is set but the protected database is unreadable: ${result.err.trim()}`);
    database = result.out;
  }
  return { containers: protectedContainers, networks, database };
}

function diff(before, after) {
  const problems = [];
  for (const key of ["containers", "networks"]) {
    const a = new Set(before[key]);
    const b = new Set(after[key]);
    for (const item of a) if (!b.has(item)) problems.push(`${key}: changed/removed ${item}`);
    for (const item of b) if (!a.has(item)) problems.push(`${key}: added/changed ${item}`);
  }
  if (before.database !== after.database) problems.push("protected database write counters changed");
  return problems;
}

function runChild(argv, env) {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: "inherit", env: { ...process.env, ...env }, cwd: root });
    const forward = (signal) => () => child.kill(signal);
    process.on("SIGINT", forward("SIGINT"));
    process.on("SIGTERM", forward("SIGTERM"));
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

async function runWithStack(argv, { prove, stack: withStack = true }) {
  if (!argv.length) throw new Error("usage: test-stack.mjs run -- <command...>");
  const before = prove ? fingerprint() : null;
  const stack = withStack ? up() : null;
  if (stack) console.error(`[test-stack] ${stack.project} up (db ${new URL(stack.env.DATABASE_URL).pathname.slice(1)})`);
  let code = 1;
  try {
    code = await runChild(argv, stack?.env ?? {});
  } finally {
    if (stack) {
      down(stack.project, stack.env);
      console.error(`[test-stack] ${stack.project} removed`);
    }
  }
  if (stack) {
    const leftovers = sandboxLeftovers().filter((name) => name.includes(stack.project));
    if (leftovers.length) console.error(`[test-stack] leftover sandbox containers: ${leftovers.join(", ")}`);
  }
  if (prove) {
    const problems = diff(before, fingerprint());
    if (problems.length) {
      console.error(`[test-stack] ISOLATION PROOF FAILED:\n  ${problems.join("\n  ")}`);
      return code || 2;
    }
    console.error(
      `[test-stack] isolation proof ok: ${before.containers.length} non-test containers, ${before.networks.length} networks` +
        `${before.database === null ? "" : ", protected db write counters"} unchanged`,
    );
  }
  return code;
}

const [command, ...rest] = process.argv.slice(2);
const split = rest.indexOf("--");
const argv = split === -1 ? [] : rest.slice(split + 1);

try {
  if (command === "run" || command === "prove" || command === "guard") {
    process.exitCode = await runWithStack(argv, { prove: command !== "run", stack: command !== "guard" });
  } else if (command === "up") {
    const { project, env } = up();
    for (const [key, value] of Object.entries(env)) console.log(`export ${key}='${value}'`);
    console.error(`[test-stack] ${project} up; remove with: node scripts/test-stack.mjs down ${project}`);
  } else if (command === "down") {
    if (!rest[0]) throw new Error("usage: test-stack.mjs down <project>");
    down(rest[0]);
  } else if (command === "prune") {
    for (const project of listProjects()) {
      down(project);
      console.error(`[test-stack] removed ${project}`);
    }
  } else if (command === "list") {
    for (const project of listProjects()) console.log(project);
  } else {
    console.error("usage: test-stack.mjs <run|prove|guard|up|down|prune|list> [-- cmd...]");
    process.exitCode = 64;
  }
} catch (error) {
  console.error(`[test-stack] ${error.message}`);
  process.exitCode = 1;
}
