import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createPrismaMissions } from "../src/stop-all";
import { prismaWatchdogDeps, watchdogTick } from "../src/watchdog";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";

describe("guardrail stores on Postgres", () => {
  let prisma: PrismaClient;
  let url: string;
  const org = randomUUID();

  beforeAll(() => {
    assertTestDatabase();
    url = process.env.DATABASE_URL!;
    prisma = new PrismaClient({ datasources: { db: { url } } });
  });
  afterAll(() => prisma?.$disconnect());

  async function mission(status: string, windowEnd: Date | null, maxSandboxMinutes = 30) {
    if (!(await prisma.org.findUnique({ where: { id: org } }))) await prisma.org.create({ data: { id: org, name: "Guard store" } });
    const id = randomUUID();
    const budgets = { maxTargets: 1, maxToolCalls: 1, maxModelUsd: 1, maxSandboxMinutes };
    await prisma.mission.create({
      data: {
        id,
        schemaVersion: "0.1.0",
        orgId: org,
        name: "Guard store",
        status,
        impactTierMax: "observe",
        scope: {},
        modelProfiles: {},
        budgets,
        compiledPolicy: { budgets, destinations: [] },
        createdBy: randomUUID(),
        authorizedAt: new Date(Date.now() - 10 * 60_000),
        windowEnd,
      },
    });
    return id;
  }

  it("auto-kills a mission past windowEnd with a guardrail.auto_kill audit row and asks for teardown", async () => {
    const late = await mission("running", new Date(Date.now() - 60_000));
    const fine = await mission("running", new Date(Date.now() + 3_600_000));
    const tornDown: string[] = [];
    const deps = prismaWatchdogDeps(prisma, async (id) => void tornDown.push(id));
    const scoped = { ...deps, listActive: async () => (await deps.listActive()).filter((row) => row.orgId === org) };
    const result = await watchdogTick(scoped);
    expect(result.killed).toEqual([late]);
    expect(tornDown).toEqual([late]);
    expect((await prisma.mission.findUniqueOrThrow({ where: { id: late } })).status).toBe("kill_requested");
    expect((await prisma.mission.findUniqueOrThrow({ where: { id: fine } })).status).toBe("running");
    const audit = await prisma.auditEvent.findFirst({ where: { missionId: late, action: "guardrail.auto_kill" } });
    expect(audit?.payload).toMatchObject({ reason: "window_end", from: "running" });
  });

  it("auto-kills once maxSandboxMinutes is spent", async () => {
    const spent = await mission("paused", null, 5);
    const deps = prismaWatchdogDeps(prisma, async () => undefined);
    await watchdogTick({ ...deps, listActive: async () => (await deps.listActive()).filter((row) => row.id === spent) });
    const audit = await prisma.auditEvent.findFirst({ where: { missionId: spent, action: "guardrail.auto_kill" } });
    expect(audit?.payload).toMatchObject({ reason: "max_sandbox_minutes", from: "paused" });
  });

  it("stop-all marks named active missions killed with a host-cli kill_switch audit row", async () => {
    const running = await mission("running", null);
    const done = await mission("completed", null);
    const store = await createPrismaMissions(url);
    try {
      expect(await store.killActive([running, done])).toEqual([running]);
    } finally {
      await store.close();
    }
    expect((await prisma.mission.findUniqueOrThrow({ where: { id: running } })).status).toBe("killed");
    expect((await prisma.mission.findUniqueOrThrow({ where: { id: done } })).status).toBe("completed");
    const audit = await prisma.auditEvent.findFirst({ where: { missionId: running, action: "kill_switch" } });
    expect(audit).toMatchObject({ actorType: "system", actorId: "stop-all-cli", payload: { source: "host-cli", from: "running" } });
  });
});
