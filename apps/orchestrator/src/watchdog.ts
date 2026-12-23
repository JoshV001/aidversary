import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { missionDeadline, sandboxStartedAt, type GuardedPolicy, type MissionDeadline } from "@aidversary/guardrails";

export type WatchdogMission = {
  id: string;
  orgId: string;
  status: string;
  windowEnd: Date | null;
  authorizedAt: Date | null;
  policy: unknown;
};

export type WatchdogDeps = {
  /** Missions that may still hold a sandbox: running, paused, kill_requested. */
  listActive(): Promise<WatchdogMission[]>;
  startedAt(mission: WatchdogMission): Promise<Date>;
  /** Move running/paused → kill_requested and audit why; false when another path already moved it. */
  requestKill(mission: WatchdogMission, deadline: MissionDeadline): Promise<boolean>;
  /** Destroy the sandbox and revoke the worker (runner kill path). */
  teardown(missionId: string): Promise<void>;
};

/** One pass: every mission past min(windowEnd, start + maxSandboxMinutes) is killed and torn down. */
export async function watchdogTick(deps: WatchdogDeps, now = new Date()): Promise<{ killed: string[]; failed: string[] }> {
  const killed: string[] = [];
  const failed: string[] = [];
  for (const mission of await deps.listActive()) {
    try {
      const deadline = missionDeadline({
        startedAt: await deps.startedAt(mission),
        windowEnd: mission.windowEnd,
        policy: mission.policy as GuardedPolicy | null,
      });
      if (now < deadline.at) continue;
      if (mission.status !== "kill_requested" && !(await deps.requestKill(mission, deadline))) continue;
      await deps.teardown(mission.id);
      killed.push(mission.id);
    } catch {
      // A failed teardown stays kill_requested and past its deadline, so the next tick retries it.
      failed.push(mission.id);
    }
  }
  return { killed, failed };
}

export function startWatchdog(deps: WatchdogDeps, intervalMs: number, onError?: (error: unknown) => void): { stop(): void } {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    watchdogTick(deps)
      .catch((error) => onError?.(error))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

export const WATCHDOG_ACTOR = "guardrail-watchdog";

export function prismaWatchdogDeps(prisma: PrismaClient, teardown: (missionId: string) => Promise<void>): WatchdogDeps {
  return {
    async listActive() {
      const rows = await prisma.mission.findMany({
        where: { status: { in: ["running", "paused", "kill_requested"] } },
        select: { id: true, orgId: true, status: true, windowEnd: true, authorizedAt: true, compiledPolicy: true, createdAt: true },
      });
      return rows.map((row) => ({
        id: row.id,
        orgId: row.orgId,
        status: row.status,
        windowEnd: row.windowEnd,
        authorizedAt: row.authorizedAt ?? row.createdAt,
        policy: row.compiledPolicy,
      }));
    },
    async startedAt(mission) {
      const events = await prisma.auditEvent.findMany({
        where: { missionId: mission.id, action: "mission.status" },
        select: { createdAt: true, payload: true },
      });
      return sandboxStartedAt(events, mission.authorizedAt ?? new Date(0));
    },
    async requestKill(mission, deadline) {
      return prisma.$transaction(async (tx) => {
        const moved = await tx.mission.updateMany({
          where: { id: mission.id, status: { in: ["running", "paused"] } },
          data: { status: "kill_requested" },
        });
        if (moved.count === 0) return false;
        await tx.auditEvent.create({
          data: {
            id: randomUUID(),
            orgId: mission.orgId,
            missionId: mission.id,
            actorType: "system",
            actorId: WATCHDOG_ACTOR,
            action: "guardrail.auto_kill",
            resourceType: "mission",
            resourceId: mission.id,
            payload: { reason: deadline.reason, deadline: deadline.at.toISOString(), from: mission.status } as Prisma.InputJsonValue,
          },
        });
        return true;
      });
    },
    teardown,
  };
}
