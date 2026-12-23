import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createDockerEngine, createRedisRevocations, parseArgs, stopAll, type DockerEngine, type MissionStore } from "../src/stop-all";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const B = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

function fakeDocker(options: { failRemove?: string } = {}) {
  const containers = [
    { id: "c1", name: "aidversary-worker-a", missionId: A },
    { id: "c2", name: "aidversary-worker-b", missionId: B },
  ];
  const networks = [
    { id: "n1", name: "aidversary-sbx-a", missionId: A },
    { id: "n2", name: "aidversary-sbx-b", missionId: B },
  ];
  const calls: string[] = [];
  const engine: DockerEngine = {
    async listContainers(labels) {
      calls.push(`list-containers ${labels.join(",")}`);
      return containers.filter((row) => labels.every((label) => !label.includes("=") || label.endsWith(`=${row.missionId}`)));
    },
    async removeContainer(id) {
      if (id === options.failRemove) throw new Error("busy");
      calls.push(`rm ${id}`);
    },
    async stopContainer(name) {
      calls.push(`stop ${name}`);
    },
    async listNetworks(labels) {
      return networks.filter((row) => labels.every((label) => !label.includes("=") || label.endsWith(`=${row.missionId}`)));
    },
    async disconnectAll(id) {
      calls.push(`disconnect ${id}`);
    },
    async removeNetwork(id) {
      calls.push(`rm-net ${id}`);
    },
    async containerNetworks() {
      return null;
    },
  };
  return { engine, calls };
}

function fakeMissions() {
  const killed: Array<string[] | null> = [];
  const store: MissionStore = {
    async killActive(ids) {
      killed.push(ids);
      return ids ?? [A, B];
    },
  };
  return { store, killed };
}

describe("stop-all", () => {
  it("parses repeatable scope flags", () => {
    expect(parseArgs(["--dry-run", "--mission", A, "--label", "x=y", "--stop-container", "runner", "--no-db"])).toEqual({
      dryRun: true,
      missionIds: [A],
      labels: ["x=y"],
      stopContainers: ["runner"],
      db: false,
      redis: true,
    });
  });

  it("tears down every sandbox, revokes worker tokens and marks missions killed, without the API", async () => {
    const { engine, calls } = fakeDocker();
    const revoked: string[][] = [];
    const missions = fakeMissions();
    const report = await stopAll(
      { docker: engine, revocations: { revoke: async (ids) => void revoked.push(ids) }, missions: missions.store },
      { labels: [], stopContainers: ["aidversary-orchestrator"] },
    );
    expect(calls).toContain("stop aidversary-orchestrator");
    expect(calls.indexOf("stop aidversary-orchestrator")).toBeLessThan(calls.indexOf("rm c1"));
    expect(calls).toEqual(expect.arrayContaining(["rm c1", "rm c2", "disconnect n1", "rm-net n1", "rm-net n2"]));
    expect(revoked).toEqual([[A, B]]);
    expect(missions.killed).toEqual([null]);
    expect(report).toMatchObject({ ok: true, containers: ["c1", "c2"], networks: ["n1", "n2"], missions: [A, B], errors: [] });
  });

  it("scopes to named missions, keeps going past a failure and reports it", async () => {
    const { engine, calls } = fakeDocker({ failRemove: "c1" });
    const missions = fakeMissions();
    const report = await stopAll({ docker: engine, missions: missions.store }, { labels: [], missionIds: [A] });
    expect(calls).not.toContain("rm c2");
    expect(calls).toContain("rm-net n1");
    expect(missions.killed).toEqual([[A]]);
    expect(report.ok).toBe(false);
    expect(report.errors.join(" ")).toMatch(/c1.*busy/);
  });

  it("changes nothing on a dry run", async () => {
    const { engine, calls } = fakeDocker();
    const missions = fakeMissions();
    const report = await stopAll({ docker: engine, missions: missions.store }, { labels: [], dryRun: true });
    expect(calls.filter((call) => !call.startsWith("list"))).toEqual([]);
    expect(missions.killed).toEqual([]);
    expect(report.containers).toEqual(["c1", "c2"]);
  });

  const docker = existsSync("/var/run/docker.sock");
  it.skipIf(!docker)("removes a labelled container and network and revokes in Redis on a real host, touching nothing outside its label", async () => {
    const run = randomUUID();
    const mission = randomUUID();
    const scope = `aidversary.guard-test=${run}`;
    const sh = (args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
    const network = `aidversary-test-guard-${run.slice(0, 8)}`;
    const redisName = `aidversary-test-guard-redis-${run.slice(0, 8)}`;
    sh(["network", "create", "--internal", "--label", `aidversary.mission=${mission}`, "--label", scope, network]);
    sh(["run", "-d", "--name", `aidversary-test-guard-${run.slice(0, 8)}-w`, "--network", network, "--label", `aidversary.mission=${mission}`, "--label", scope, "busybox:1.36", "sleep", "600"]);
    sh(["run", "-d", "--name", redisName, "-p", "127.0.0.1::6379", "redis:7-alpine"]);
    try {
      const port = sh(["port", redisName, "6379/tcp"]).split(":").pop();
      const redisUrl = `redis://127.0.0.1:${port}`;
      const before = sh(["ps", "-aq", "--filter", "label=aidversary.mission"]).split("\n").filter(Boolean).length;
      let report: Awaited<ReturnType<typeof stopAll>> | null = null;
      for (let attempt = 0; attempt < 20 && !report?.ok; attempt += 1) {
        try {
          report = await stopAll({ docker: createDockerEngine(), revocations: createRedisRevocations(redisUrl) }, { labels: [scope] });
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        if (!report?.ok) await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(report?.errors).toEqual([]);
      expect(report?.missions).toEqual([mission]);
      expect(sh(["ps", "-aq", "--filter", `label=${scope}`])).toBe("");
      expect(sh(["network", "ls", "-q", "--filter", `label=${scope}`])).toBe("");
      expect(sh(["ps", "-aq", "--filter", "label=aidversary.mission"]).split("\n").filter(Boolean).length).toBe(before - 1);
      expect(sh(["exec", redisName, "redis-cli", "get", `aidversary:revoked:${mission}`])).toBe("1");
    } finally {
      for (const args of [["rm", "-f", redisName, `aidversary-test-guard-${run.slice(0, 8)}-w`], ["network", "rm", network]]) {
        try {
          execFileSync("docker", args, { stdio: "ignore" });
        } catch {
          // already removed by stopAll
        }
      }
    }
  });
});
