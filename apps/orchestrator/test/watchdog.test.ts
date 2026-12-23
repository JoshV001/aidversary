import { describe, expect, it } from "vitest";
import { watchdogTick, type WatchdogDeps, type WatchdogMission } from "../src/watchdog";

const NOW = new Date("2026-12-09T03:00:00.000Z");

function mission(overrides: Partial<WatchdogMission> = {}): WatchdogMission {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    orgId: "00000000-0000-4000-8000-0000000000aa",
    status: "running",
    windowEnd: new Date("2026-12-09T06:00:00.000Z"),
    authorizedAt: new Date("2026-12-09T02:00:00.000Z"),
    policy: { budgets: { maxSandboxMinutes: 120 } },
    ...overrides,
  };
}

function deps(missions: WatchdogMission[], startedAt: Date, options: { teardownFails?: boolean } = {}) {
  const requested: Array<{ id: string; reason: string }> = [];
  const tornDown: string[] = [];
  const impl: WatchdogDeps = {
    listActive: async () => missions,
    startedAt: async () => startedAt,
    requestKill: async (row, deadline) => {
      requested.push({ id: row.id, reason: deadline.reason });
      return true;
    },
    teardown: async (id) => {
      if (options.teardownFails) throw new Error("runner down");
      tornDown.push(id);
    },
  };
  return { impl, requested, tornDown };
}

describe("guardrail watchdog", () => {
  it("leaves a mission alone inside its window and sandbox budget", async () => {
    const { impl, requested, tornDown } = deps([mission()], new Date("2026-12-09T02:30:00.000Z"));
    expect(await watchdogTick(impl, NOW)).toEqual({ killed: [], failed: [] });
    expect(requested).toEqual([]);
    expect(tornDown).toEqual([]);
  });

  it("kills a mission at windowEnd", async () => {
    const { impl, requested, tornDown } = deps([mission({ windowEnd: new Date("2026-12-09T02:59:00.000Z") })], new Date("2026-12-09T02:30:00.000Z"));
    const result = await watchdogTick(impl, NOW);
    expect(result.killed).toEqual([mission().id]);
    expect(requested).toEqual([{ id: mission().id, reason: "window_end" }]);
    expect(tornDown).toEqual([mission().id]);
  });

  it("kills a mission once maxSandboxMinutes is spent, paused time included", async () => {
    const paused = mission({ status: "paused", policy: { budgets: { maxSandboxMinutes: 20 } } });
    const { impl, requested } = deps([paused], new Date("2026-12-09T02:30:00.000Z"));
    await watchdogTick(impl, NOW);
    expect(requested).toEqual([{ id: paused.id, reason: "max_sandbox_minutes" }]);
  });

  it("retries teardown of a stuck kill_requested mission past its deadline and reports failures", async () => {
    const stuck = mission({ status: "kill_requested", windowEnd: new Date("2026-12-09T01:00:00.000Z") });
    const failing = deps([stuck], new Date("2026-12-09T00:30:00.000Z"), { teardownFails: true });
    expect(await watchdogTick(failing.impl, NOW)).toEqual({ killed: [], failed: [stuck.id] });
    expect(failing.requested).toEqual([]);
    const healthy = deps([stuck], new Date("2026-12-09T00:30:00.000Z"));
    expect(await watchdogTick(healthy.impl, NOW)).toEqual({ killed: [stuck.id], failed: [] });
  });
});
