import { describe, expect, it } from "vitest";
import { TargetLimiter, loadGuardrailConfig, type CounterStore } from "@aidversary/guardrails";
import { describeExec, guardSandbox } from "../src/guarded-sandbox";

const MISSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const OTHER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

class MemoryStore implements CounterStore {
  values = new Map<string, number>();
  async incr(key: string) {
    const next = (this.values.get(key) ?? 0) + 1;
    this.values.set(key, next);
    return next;
  }
  async decr(key: string) {
    const next = (this.values.get(key) ?? 0) - 1;
    this.values.set(key, next);
    return next;
  }
  async pexpire() {
    return 1;
  }
  async del(key: string) {
    this.values.delete(key);
    return 1;
  }
}

function harness(options: { guardrails?: Record<string, unknown>; networks?: Record<string, string[]>; execMs?: number } = {}) {
  const config = loadGuardrailConfig({
    AIDVERSARY_GUARDRAILS_JSON: JSON.stringify({
      targets: { default: { maxRequests: 2, windowMs: 60_000, concurrency: 1 }, maxWaitMs: 0 },
      tools: { defaultTimeoutMs: 50, maxTimeoutMs: 100, timeoutMs: { "http.get": 50 } },
      ...options.guardrails,
    }),
  });
  const audits: Array<{ missionId: string; action: string; payload: Record<string, unknown> }> = [];
  const created: string[] = [];
  const executed: string[][] = [];
  const inner = {
    async create(input: { missionId: string; policy: { destinations: Array<{ kind?: string; value: string; host?: string }> } }) {
      created.push(input.missionId);
      return { id: "c", name: "n", network: "x" };
    },
    async exec(_missionId: string, command: string[]) {
      executed.push(command);
      await new Promise((resolve) => setTimeout(resolve, options.execMs ?? 0));
      return "200";
    },
  };
  const sandbox = guardSandbox(inner, {
    config,
    limiter: new TargetLimiter(new MemoryStore(), config.targets),
    audit: async (missionId, action, payload) => {
      audits.push({ missionId, action, payload });
    },
    containerNetworks: async (name) => options.networks?.[name] ?? null,
  });
  return { sandbox, audits, created, executed };
}

const curl = (url: string) => ["curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "-m", "5", url];

describe("guarded sandbox", () => {
  it("identifies the target of the worker commands the runner issues", () => {
    expect(describeExec(curl("http://juice-shop:3000/"))).toEqual({ tool: "http.get", host: "juice-shop" });
    expect(describeExec(["curl", "-sS", "-X", "POST", "http://juice-shop:3000/"])).toEqual({ tool: "http.request", host: "juice-shop" });
    expect(describeExec(["getent", "hosts", "dvwa"])).toEqual({ tool: "dns.resolve", host: "dvwa" });
    expect(describeExec(["sh", "-c", "id"])).toEqual({ tool: "sh", host: null });
  });

  it("refuses to create a sandbox that would attach a platform container or network", async () => {
    const { sandbox, audits, created } = harness({ networks: { "sneaky-db": ["aidversary-internal"], "juice-shop": ["aidversary-lab"] } });
    await expect(
      sandbox.create({ missionId: MISSION, policy: { destinations: [{ kind: "host", value: "aidversary-postgres-1", host: "aidversary-postgres-1" }] } }),
    ).rejects.toThrow(/guardrail/);
    await expect(
      sandbox.create({ missionId: MISSION, policy: { destinations: [{ kind: "host", value: "sneaky-db", host: "sneaky-db" }] } }),
    ).rejects.toThrow(/aidversary-internal/);
    expect(created).toEqual([]);
    expect(audits.map((entry) => entry.payload.guard)).toEqual(["platform_target", "platform_network"]);
    expect(audits.every((entry) => entry.action === "guardrail.deny")).toBe(true);
    await sandbox.create({ missionId: MISSION, policy: { destinations: [{ kind: "host", value: "juice-shop", host: "juice-shop" }] } });
    expect(created).toEqual([MISSION]);
  });

  it("denies execs at platform hosts or with no identifiable target", async () => {
    const { sandbox, audits, executed } = harness();
    await expect(sandbox.exec(MISSION, curl("http://169.254.169.254/latest/"))).rejects.toThrow(/guardrail/);
    await expect(sandbox.exec(MISSION, ["sh", "-c", "id"])).rejects.toThrow(/guardrail/);
    expect(executed).toEqual([]);
    expect(audits.map((entry) => entry.payload.guard)).toEqual(["platform_target", "unknown_exec_target"]);
  });

  it("rate-limits a target across missions and audits the denial", async () => {
    const { sandbox, audits, executed } = harness();
    await sandbox.exec(MISSION, curl("http://juice-shop:3000/"));
    await sandbox.exec(OTHER, curl("http://juice-shop:3000/a"));
    await expect(sandbox.exec(MISSION, curl("http://juice-shop:3000/b"))).rejects.toThrow(/target_rate/);
    expect(executed).toHaveLength(2);
    expect(audits).toEqual([
      { missionId: MISSION, action: "guardrail.deny", payload: expect.objectContaining({ guard: "target_rate", target: "juice-shop", limit: 2 }) },
    ]);
  });

  it("caps concurrent calls per target across missions", async () => {
    const { sandbox, audits } = harness({ execMs: 30, guardrails: { tools: { defaultTimeoutMs: 500, maxTimeoutMs: 500, timeoutMs: {} } } });
    const first = sandbox.exec(MISSION, ["getent", "hosts", "dvwa"]);
    await expect(sandbox.exec(OTHER, ["getent", "hosts", "dvwa"])).rejects.toThrow(/target_concurrency/);
    await first;
    await expect(sandbox.exec(OTHER, ["getent", "hosts", "dvwa"])).resolves.toBe("200");
    expect(audits.map((entry) => entry.payload.guard)).toEqual(["target_concurrency"]);
  });

  it("enforces the configured tool time limit and audits it", async () => {
    const { sandbox, audits } = harness({ execMs: 200 });
    await expect(sandbox.exec(MISSION, curl("http://juice-shop:3000/"))).rejects.toThrow(/50 ms limit/);
    expect(audits).toEqual([{ missionId: MISSION, action: "guardrail.timeout", payload: expect.objectContaining({ tool: "http.get", timeoutMs: 50 }) }]);
  });
});
