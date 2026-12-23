import { describe, expect, it } from "vitest";
import {
  ToolTimeoutError,
  TargetLimiter,
  evaluateStart,
  loadGuardrailConfig,
  missionDeadline,
  platformCidrDenyReason,
  platformDenyReason,
  platformNetworkDenied,
  sandboxStartedAt,
  toolTimeoutMs,
  withTimeout,
  type CounterStore,
} from "../src/index";

const NOW = new Date("2026-12-09T03:00:00.000Z");
const config = loadGuardrailConfig({});

function policy(overrides: Record<string, unknown> = {}) {
  return {
    destinations: [{ kind: "host", value: "juice-shop", host: "juice-shop", port: 3000 }],
    budgets: { maxTargets: 5, maxToolCalls: 20, maxModelUsd: 1, maxSandboxMinutes: 15 },
    timeWindow: { start: "2026-12-09T00:00:00.000Z", end: "2026-12-09T06:00:00.000Z" },
    ...overrides,
  };
}

function start(overrides: Partial<Parameters<typeof evaluateStart>[0]> = {}) {
  return evaluateStart({ killSwitchArmed: true, policy: policy(), now: NOW, config, ...overrides }).map((v) => v.guard);
}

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

describe("platform deny-list", () => {
  it("denies platform services, sandbox/worker names, host aliases and reserved IPs", () => {
    for (const host of [
      "aidversary-api-1",
      "aidversary-postgres-1",
      "aidversary_redis_1",
      "postgres",
      "redis",
      "aidversary-orchestrator",
      "aidversary-worker-0d4c",
      "host.docker.internal",
      "localhost",
      "127.0.0.1",
      "2130706433",
      "0x7f.1",
      "169.254.169.254",
      "[::1]",
      "::ffff:127.0.0.1",
      "metadata.google.internal",
      "AIDVERSARY-API-1.",
    ]) {
      expect(platformDenyReason(host, config), host).not.toBeNull();
    }
  });

  it("allows lab fixtures, including names that only share the project prefix", () => {
    for (const host of ["juice-shop", "dvwa", "aidversary-directory", "example.test", "10.0.0.5"]) {
      expect(platformDenyReason(host, config), host).toBeNull();
    }
  });

  it("denies CIDRs that overlap reserved ranges and networks the platform uses", () => {
    expect(platformCidrDenyReason("127.0.0.0/30", config)).not.toBeNull();
    expect(platformCidrDenyReason("169.254.0.0/24", config)).not.toBeNull();
    expect(platformCidrDenyReason("0.0.0.0/7", config)).not.toBeNull();
    expect(platformCidrDenyReason("10.20.0.0/24", config)).toBeNull();
    expect(platformNetworkDenied(["aidversary-lab"], config)).toBeNull();
    expect(platformNetworkDenied(["aidversary-lab", "aidversary-internal"], config)).toBe("aidversary-internal");
    expect(platformNetworkDenied(["host"], config)).toBe("host");
  });

  it("follows the configured project and extra layers instead of fixed names", () => {
    const custom = loadGuardrailConfig({
      AIDVERSARY_PLATFORM_PROJECT: "acme",
      AIDVERSARY_GUARDRAILS_JSON: JSON.stringify({ platform: { names: ["vault-*"], networks: ["acme-mgmt"] } }),
    });
    expect(platformDenyReason("acme-api-1", custom)).not.toBeNull();
    expect(platformDenyReason("vault-0", custom)).not.toBeNull();
    expect(platformDenyReason("aidversary-api-1", custom)).toBeNull();
    expect(platformNetworkDenied(["acme-internal"], custom)).toBe("acme-internal");
    expect(platformNetworkDenied(["acme-mgmt"], custom)).toBe("acme-mgmt");
  });

  it("rejects an invalid guardrail layer instead of running unguarded", () => {
    expect(() => loadGuardrailConfig({ AIDVERSARY_GUARDRAILS_JSON: '{"targets":{"default":{"maxRequests":-1}}}' })).toThrow();
    expect(() => loadGuardrailConfig({ AIDVERSARY_GUARDRAILS_JSON: "{not json" })).toThrow();
  });
});

describe("start guard", () => {
  it("passes an armed mission inside its window and budgets", () => {
    expect(start()).toEqual([]);
  });

  it("requires the kill switch to be armed", () => {
    expect(start({ killSwitchArmed: false })).toContain("kill_switch_disarmed");
  });

  it("enforces window start and end, and requires a window by default", () => {
    expect(start({ now: new Date("2026-12-08T23:00:00.000Z") })).toContain("window_not_started");
    expect(start({ now: new Date("2026-12-09T06:00:00.000Z") })).toContain("window_ended");
    expect(start({ policy: policy({ timeWindow: null }) })).toContain("window_missing");
    expect(
      start({
        policy: policy({ timeWindow: null }),
        config: loadGuardrailConfig({ AIDVERSARY_GUARDRAILS_JSON: '{"start":{"requireTimeWindow":false}}' }),
      }),
    ).toEqual([]);
    expect(start({ windowEnd: new Date("2026-12-09T01:00:00.000Z") })).toContain("window_ended");
  });

  it("enforces maxTargets over distinct hosts", () => {
    const destinations = ["a", "b", "c"].map((host) => ({ kind: "host", value: host, host, port: 80 }));
    const tight = policy({ destinations, budgets: { maxTargets: 2, maxSandboxMinutes: 15 } });
    expect(start({ policy: tight })).toContain("max_targets");
    const ports = [80, 443].map((port) => ({ kind: "host", value: "a", host: "a", port }));
    expect(start({ policy: policy({ destinations: ports, budgets: { maxTargets: 1, maxSandboxMinutes: 15 } }) })).toEqual([]);
  });

  it("refuses a missing policy, a zero or missing sandbox budget, a spent sandbox budget, and platform targets", () => {
    expect(start({ policy: null })).toContain("policy_missing");
    expect(start({ policy: policy({ budgets: { maxTargets: 5, maxSandboxMinutes: 0 } }) })).toContain("sandbox_budget");
    expect(start({ policy: policy({ budgets: { maxTargets: 5 } }) })).toContain("sandbox_budget");
    expect(start({ startedAt: new Date(NOW.getTime() - 16 * 60_000) })).toContain("sandbox_budget");
    const platform = policy({ destinations: [{ kind: "host", value: "aidversary-api-1", host: "aidversary-api-1", port: 3000 }] });
    expect(start({ policy: platform })).toContain("platform_target");
  });
});

describe("deadline", () => {
  it("is the earlier of window end and maxSandboxMinutes", () => {
    const startedAt = new Date("2026-12-09T02:00:00.000Z");
    expect(missionDeadline({ startedAt, policy: policy() })).toEqual({
      at: new Date("2026-12-09T02:15:00.000Z"),
      reason: "max_sandbox_minutes",
    });
    expect(missionDeadline({ startedAt, policy: policy(), windowEnd: new Date("2026-12-09T02:05:00.000Z") })).toEqual({
      at: new Date("2026-12-09T02:05:00.000Z"),
      reason: "window_end",
    });
    expect(missionDeadline({ startedAt, policy: policy({ budgets: {} }) }).at).toEqual(startedAt);
  });

  it("dates the sandbox from the runner's first running transition, falling back to authorization", () => {
    const fallback = new Date("2026-12-09T00:00:00.000Z");
    const events = [
      { createdAt: new Date("2026-12-09T02:30:00.000Z"), payload: { from: "paused", to: "running" } },
      { createdAt: new Date("2026-12-09T02:00:00.000Z"), payload: { from: "authorized", to: "running" } },
    ];
    expect(sandboxStartedAt(events, fallback)).toEqual(new Date("2026-12-09T02:00:00.000Z"));
    expect(sandboxStartedAt([], fallback)).toEqual(fallback);
  });
});

describe("target limiter", () => {
  const limits = loadGuardrailConfig({
    AIDVERSARY_GUARDRAILS_JSON: JSON.stringify({
      targets: { default: { maxRequests: 2, windowMs: 1000, concurrency: 1 }, maxWaitMs: 0, overrides: [{ host: "slow-*", maxRequests: 1, windowMs: 1000, concurrency: 1 }] },
    }),
  }).targets;

  it("caps requests per window per target, shared by every mission on one store", async () => {
    const store = new MemoryStore();
    const clock = { now: 10_000 };
    const missionA = new TargetLimiter(store, limits, { now: () => clock.now });
    const missionB = new TargetLimiter(store, limits, { now: () => clock.now });
    const first = await missionA.acquire("juice-shop");
    expect(first.ok).toBe(true);
    if (first.ok) await first.release();
    const second = await missionB.acquire("JUICE-SHOP");
    expect(second.ok).toBe(true);
    if (second.ok) await second.release();
    const third = await missionA.acquire("juice-shop");
    expect(third).toMatchObject({ ok: false, guard: "target_rate", limit: 2 });
    expect((await missionB.acquire("dvwa")).ok).toBe(true);
    clock.now += 1000;
    expect((await missionB.acquire("juice-shop")).ok).toBe(true);
  });

  it("caps concurrent calls per target across missions and frees the slot on release", async () => {
    const store = new MemoryStore();
    const missionA = new TargetLimiter(store, limits, { now: () => 0 });
    const missionB = new TargetLimiter(store, limits, { now: () => 5_000 });
    const held = await missionA.acquire("dvwa");
    expect(held.ok).toBe(true);
    expect(await missionB.acquire("dvwa")).toMatchObject({ ok: false, guard: "target_concurrency", limit: 1 });
    if (held.ok) await held.release();
    expect((await missionB.acquire("dvwa")).ok).toBe(true);
  });

  it("applies per-target overrides and waits up to maxWaitMs before denying", async () => {
    const store = new MemoryStore();
    const clock = { now: 0 };
    const waiting = new TargetLimiter(store, { ...limits, maxWaitMs: 1500 }, {
      now: () => clock.now,
      sleep: async (ms) => {
        clock.now += ms;
      },
    });
    const first = await waiting.acquire("slow-api");
    expect(first.ok).toBe(true);
    if (first.ok) await first.release();
    const second = await waiting.acquire("slow-api");
    expect(second.ok).toBe(true);
    expect(clock.now).toBeGreaterThanOrEqual(1000);
  });
});

describe("tool timeouts", () => {
  it("reads per-tool limits from config and clamps them to the ceiling", () => {
    const tuned = loadGuardrailConfig({
      AIDVERSARY_GUARDRAILS_JSON: JSON.stringify({ tools: { defaultTimeoutMs: 4000, maxTimeoutMs: 8000, timeoutMs: { "dns.resolve": 2000, "http.get": 60000 } } }),
    });
    expect(toolTimeoutMs("dns.resolve", tuned)).toBe(2000);
    expect(toolTimeoutMs("http.get", tuned)).toBe(8000);
    expect(toolTimeoutMs("unknown.tool", tuned)).toBe(4000);
  });

  it("rejects work that outlives its limit", async () => {
    await expect(withTimeout(new Promise(() => undefined), 20, "http.get")).rejects.toBeInstanceOf(ToolTimeoutError);
    await expect(withTimeout(Promise.resolve("ok"), 20, "http.get")).resolves.toBe("ok");
  });
});
