import {
  ToolTimeoutError,
  destinationDenyReason,
  platformDenyReason,
  platformNetworkDenied,
  toolTimeoutMs,
  withTimeout,
  type GuardedDestination,
  type GuardrailConfig,
  type TargetLimiter,
} from "@aidversary/guardrails";

export type ExecTarget = { tool: string; host: string | null };

export class GuardrailError extends Error {
  constructor(
    readonly guard: string,
    detail: string,
  ) {
    super(`guardrail denied ${guard}: ${detail}`);
    this.name = "GuardrailError";
  }
}

/** Maps a worker command to the tool and host it reaches. An exec without a target is refused. */
export function describeExec(command: string[]): ExecTarget {
  for (const arg of command) {
    if (!/^https?:\/\//i.test(arg)) continue;
    const methodFlag = command.findIndex((part) => part === "-X" || part === "--request");
    const tool = methodFlag >= 0 ? "http.request" : "http.get";
    try {
      return { tool, host: new URL(arg).hostname.replace(/^\[|\]$/g, "") };
    } catch {
      return { tool, host: null };
    }
  }
  if (command[0] === "getent" && command.length >= 3) return { tool: "dns.resolve", host: command[command.length - 1] };
  return { tool: command[0] ?? "unknown", host: null };
}

export type GuardAudit = (missionId: string, action: string, payload: Record<string, unknown>) => Promise<void>;

export type SandboxGuardDeps = {
  config: GuardrailConfig;
  limiter: TargetLimiter;
  audit: GuardAudit;
  /** Docker networks a named container is attached to; null when there is no such container. */
  containerNetworks?: (name: string) => Promise<string[] | null>;
  describe?: (command: string[]) => ExecTarget;
};

type GuardableSandbox = {
  create(input: { missionId: string; policy: { destinations: GuardedDestination[] } }): Promise<unknown>;
  exec(missionId: string, command: string[]): Promise<string>;
};

/**
 * Wraps a sandbox driver in place: create refuses platform containers/networks as peers, exec refuses
 * platform or unidentifiable targets, takes a shared per-target rate/concurrency slot and is time-limited.
 */
export function guardSandbox<T extends GuardableSandbox>(sandbox: T, deps: SandboxGuardDeps): T {
  const create = sandbox.create.bind(sandbox);
  const exec = sandbox.exec.bind(sandbox);
  const describe = deps.describe ?? describeExec;

  async function deny(missionId: string, guard: string, detail: string, payload: Record<string, unknown>): Promise<never> {
    await deps.audit(missionId, "guardrail.deny", { guard, ...payload }).catch(() => undefined);
    throw new GuardrailError(guard, detail);
  }

  sandbox.create = (async (input: Parameters<T["create"]>[0]) => {
    for (const destination of input.policy.destinations) {
      const reason = destinationDenyReason(destination, deps.config);
      if (reason) {
        await deny(input.missionId, "platform_target", `${destination.value} (${reason})`, { phase: "sandbox.create", value: destination.value, reason });
      }
      if (!destination.host || !deps.containerNetworks) continue;
      const networks = await deps.containerNetworks(destination.host);
      const network = networks ? platformNetworkDenied(networks, deps.config) : null;
      if (network) {
        await deny(input.missionId, "platform_network", `${destination.host} is attached to ${network}`, {
          phase: "sandbox.create",
          value: destination.value,
          network,
        });
      }
    }
    return create(input);
  }) as T["create"];

  sandbox.exec = async (missionId: string, command: string[]) => {
    const target = describe(command);
    if (!target.host) {
      return deny(missionId, "unknown_exec_target", `no target in ${target.tool}`, { phase: "exec", tool: target.tool });
    }
    const platform = platformDenyReason(target.host, deps.config);
    if (platform) {
      return deny(missionId, "platform_target", `${target.host} (${platform})`, { phase: "exec", tool: target.tool, target: target.host, reason: platform });
    }
    const admission = await deps.limiter.acquire(target.host);
    if (!admission.ok) {
      return deny(missionId, admission.guard, `${admission.target} (limit ${admission.limit})`, {
        phase: "exec",
        tool: target.tool,
        target: admission.target,
        limit: admission.limit,
      });
    }
    const work = exec(missionId, command);
    // The slot follows the real exec, not the time limit, so an abandoned call still counts until it ends.
    work.then(admission.release, admission.release).catch(() => undefined);
    const timeoutMs = toolTimeoutMs(target.tool, deps.config);
    try {
      return await withTimeout(work, timeoutMs, target.tool);
    } catch (error) {
      if (error instanceof ToolTimeoutError) {
        await deps.audit(missionId, "guardrail.timeout", { tool: target.tool, target: target.host, timeoutMs }).catch(() => undefined);
      }
      throw error;
    }
  };

  return sandbox;
}
