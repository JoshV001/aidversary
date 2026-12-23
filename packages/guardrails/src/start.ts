import type { GuardrailConfig } from "./config";
import { platformCidrDenyReason, platformDenyReason } from "./platform";

export type GuardedDestination = { kind?: string; value: string; host?: string; port?: number };

export type GuardedPolicy = {
  destinations?: GuardedDestination[];
  budgets?: { maxTargets?: number; maxSandboxMinutes?: number };
  timeWindow?: { start?: string; end?: string } | null;
};

export type StartGuard =
  | "policy_missing"
  | "kill_switch_disarmed"
  | "window_missing"
  | "window_not_started"
  | "window_ended"
  | "max_targets"
  | "sandbox_budget"
  | "platform_target";

export type StartViolation = { guard: StartGuard; message: string; detail?: Record<string, unknown> };

type DateLike = Date | string | null | undefined;

function toDate(value: DateLike): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Mission columns win over the compiled policy copy of the window. */
export function resolveWindow(input: { windowStart?: DateLike; windowEnd?: DateLike; policy?: GuardedPolicy | null }) {
  return {
    start: toDate(input.windowStart) ?? toDate(input.policy?.timeWindow?.start),
    end: toDate(input.windowEnd) ?? toDate(input.policy?.timeWindow?.end),
  };
}

/** Distinct hosts (or values for host-less assets); several ports on one host are one target. */
export function distinctTargets(destinations: GuardedDestination[]): string[] {
  return [...new Set(destinations.map((destination) => (destination.host ?? destination.value).trim().toLowerCase()))];
}

export function destinationDenyReason(destination: GuardedDestination, config: Pick<GuardrailConfig, "platform">): string | null {
  if (destination.kind === "cidr") return platformCidrDenyReason(destination.value, config);
  if (destination.host) return platformDenyReason(destination.host, config);
  if (destination.kind === "repo" || destination.kind === "service") return null;
  return platformDenyReason(destination.value, config);
}

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Every reason a mission must not (re)start now. Empty means allowed.
 * `startedAt` is set on resume so a spent maxSandboxMinutes budget also blocks.
 */
export function evaluateStart(input: {
  killSwitchArmed: boolean;
  windowStart?: DateLike;
  windowEnd?: DateLike;
  policy: GuardedPolicy | null | undefined;
  startedAt?: Date | null;
  now: Date;
  config: GuardrailConfig;
}): StartViolation[] {
  const violations: StartViolation[] = [];
  if (!input.killSwitchArmed) violations.push({ guard: "kill_switch_disarmed", message: "Kill switch is not armed" });
  const policy = input.policy;
  if (!policy) {
    violations.push({ guard: "policy_missing", message: "Mission has no compiled policy" });
    return violations;
  }

  const window = resolveWindow({ windowStart: input.windowStart, windowEnd: input.windowEnd, policy });
  if (!window.start && !window.end && input.config.start.requireTimeWindow) {
    violations.push({ guard: "window_missing", message: "A time window is required to start" });
  }
  if (window.start && input.now < window.start) {
    violations.push({ guard: "window_not_started", message: "Time window has not started", detail: { windowStart: window.start.toISOString() } });
  }
  if (window.end && input.now >= window.end) {
    violations.push({ guard: "window_ended", message: "Time window has ended", detail: { windowEnd: window.end.toISOString() } });
  }

  const destinations = policy.destinations ?? [];
  const targets = distinctTargets(destinations);
  const maxTargets = policy.budgets?.maxTargets;
  if (typeof maxTargets !== "number" || targets.length > maxTargets) {
    violations.push({ guard: "max_targets", message: "Scope exceeds maxTargets", detail: { targets: targets.length, maxTargets: maxTargets ?? null } });
  }

  const minutes = positive(policy.budgets?.maxSandboxMinutes);
  if (!minutes) {
    violations.push({ guard: "sandbox_budget", message: "maxSandboxMinutes must be positive", detail: { maxSandboxMinutes: policy.budgets?.maxSandboxMinutes ?? null } });
  } else if (input.startedAt && input.now.getTime() >= input.startedAt.getTime() + minutes * 60_000) {
    violations.push({ guard: "sandbox_budget", message: "maxSandboxMinutes is spent", detail: { startedAt: input.startedAt.toISOString(), maxSandboxMinutes: minutes } });
  }

  for (const destination of destinations) {
    const reason = destinationDenyReason(destination, input.config);
    if (reason) {
      violations.push({ guard: "platform_target", message: "Scope names a platform service", detail: { value: destination.value, reason } });
    }
  }
  return violations;
}

export type MissionDeadline = { at: Date; reason: "window_end" | "max_sandbox_minutes" };

/** When a running sandbox must be torn down. A missing budget counts as zero minutes (fail closed). */
export function missionDeadline(input: { startedAt: Date; windowEnd?: DateLike; policy: GuardedPolicy | null | undefined }): MissionDeadline {
  const minutes = positive(input.policy?.budgets?.maxSandboxMinutes) ?? 0;
  const budgetEnd = new Date(input.startedAt.getTime() + minutes * 60_000);
  const windowEnd = resolveWindow({ windowEnd: input.windowEnd, policy: input.policy }).end;
  if (windowEnd && windowEnd < budgetEnd) return { at: windowEnd, reason: "window_end" };
  return { at: budgetEnd, reason: "max_sandbox_minutes" };
}

/** Earliest authorized→running transition in `mission.status` audit rows, else `fallback`. */
export function sandboxStartedAt(events: Array<{ createdAt: Date; payload: unknown }>, fallback: Date): Date {
  let earliest: Date | null = null;
  for (const event of events) {
    const payload = event.payload as { from?: unknown; to?: unknown } | null;
    if (payload?.to !== "running" || payload.from !== "authorized") continue;
    if (!earliest || event.createdAt < earliest) earliest = event.createdAt;
  }
  return earliest ?? fallback;
}
