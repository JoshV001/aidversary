import Docker from "dockerode";
import { assertNetworkPolicy } from "@aidversary/scope-dsl";

export type SandboxDestination = { kind?: string; value: string; host?: string };

export type SandboxPolicy = { destinations: SandboxDestination[] };

export type SandboxCreateInput = {
  missionId: string;
  policy: SandboxPolicy;
  image?: string;
  env?: Record<string, string>;
  callbackContainer?: string;
};

export type CreatedSandbox = { id: string; name: string; network: string };

export interface SandboxProvider {
  create(input: SandboxCreateInput): Promise<CreatedSandbox>;
  updateNetworkPolicy(missionId: string, policy: SandboxPolicy): Promise<void>;
  destroy(missionId: string): Promise<string[]>;
  /** Freeze/thaw the mission workload without destroying it. Optional per driver. */
  pause?(missionId: string): Promise<void>;
  resume?(missionId: string): Promise<void>;
  getAuditLog(containerId: string): Promise<string>;
}

const SECRET_ENV = /key|secret|token|password|credential/i;

export function assertWorkerEnv(env: Record<string, string> | undefined): void {
  for (const [key, value] of Object.entries(env ?? {})) {
    if (SECRET_ENV.test(key) || SECRET_ENV.test(value)) {
      throw new Error("provider key refused");
    }
  }
}

type ListedContainer = {
  Id: string;
  Names?: string[];
  Labels?: Record<string, string>;
  State?: string;
  Status?: string;
  HostConfig?: { NetworkMode?: string };
};

export type LiveSandbox = {
  id: string;
  name: string;
  missionId: string;
  state: string;
  network: string;
  driver: "docker";
};

export type DockerPort = {
  createNetwork(spec: {
    Name: string;
    Internal: boolean;
    CheckDuplicate: boolean;
    Labels: Record<string, string>;
  }): Promise<unknown>;
  createContainer(spec: Record<string, unknown>): Promise<{ id: string; start(): Promise<unknown> }>;
  listContainers(options: { all: boolean; filters: Record<string, string[]> }): Promise<ListedContainer[]>;
  getContainer(id: string): {
    remove(options: { force: boolean }): Promise<unknown>;
    pause(): Promise<unknown>;
    unpause(): Promise<unknown>;
    inspect(): Promise<{ Config?: { Env?: string[] | null; User?: string }; HostConfig?: Record<string, unknown>; State?: { Paused?: boolean } }>;
    logs(options: { stdout: boolean; stderr: boolean }): Promise<Buffer>;
    exec(options: { Cmd: string[]; AttachStdout: boolean; AttachStderr: boolean; User?: string; Tty?: boolean }): Promise<{
      start(options: { Detach: boolean; Tty: boolean }): Promise<NodeJS.ReadableStream>;
      inspect(): Promise<{ ExitCode: number }>;
    }>;
  };
  getNetwork(name: string): {
    remove(): Promise<unknown>;
    connect(options: { Container: string }): Promise<unknown>;
    disconnect(options: { Container: string; Force?: boolean }): Promise<unknown>;
    inspect(): Promise<{ Containers?: Record<string, { Name: string }> }>;
  };
};

export class DockerSandbox implements SandboxProvider {
  constructor(
    private readonly docker: DockerPort,
    private readonly defaults: { image: string; callbackContainer?: string },
  ) {}

  async create(input: SandboxCreateInput): Promise<CreatedSandbox> {
    assertNetworkPolicy(input.policy);
    assertWorkerEnv(input.env);
    // Drop any prior worker/network for this mission so peer leftovers cannot
    // pin aidversary-sbx-* bridges and exhaust Docker's default address pools.
    await this.destroy(input.missionId);
    const network = networkName(input.missionId);
    const name = containerName(input.missionId);
    await this.docker.createNetwork({
      Name: network,
      Internal: true,
      CheckDuplicate: true,
      Labels: { "aidversary.mission": input.missionId },
    });
    const container = await this.docker.createContainer({
      Image: input.image ?? this.defaults.image,
      name,
      User: "65532:65532",
      Env: [`AIDVERSARY_MISSION_ID=${input.missionId}`, "AIDVERSARY_ROLE=red_operator", "AIDVERSARY_TIER=observe"],
      Labels: { "aidversary.mission": input.missionId, "aidversary.role": "red_operator" },
      Cmd: ["sleep", "infinity"],
      HostConfig: {
        ReadonlyRootfs: true,
        CapDrop: ["ALL"],
        Privileged: false,
        SecurityOpt: ["no-new-privileges:true"],
        NetworkMode: network,
        Tmpfs: {
          "/workspace": "rw,nosuid,size=33554432",
          "/tmp": "rw,noexec,nosuid,size=16777216",
        },
      },
    });
    await container.start();
    const peers = new Set<string>();
    for (const destination of input.policy.destinations) {
      if (destination.host) peers.add(destination.host);
    }
    const callback = input.callbackContainer ?? this.defaults.callbackContainer;
    if (callback) peers.add(callback);
    for (const peer of peers) {
      const id = await this.findContainer(peer);
      if (!id) continue;
      await this.docker.getNetwork(network).connect({ Container: id });
    }
    return { id: container.id, name, network };
  }

  async updateNetworkPolicy(missionId: string, policy: SandboxPolicy): Promise<void> {
    assertNetworkPolicy(policy);
    const network = this.docker.getNetwork(networkName(missionId));
    const info = await network.inspect();
    const allowed = new Set(policy.destinations.map((destination) => destination.host).filter((host): host is string => Boolean(host)));
    const worker = containerName(missionId);
    for (const container of Object.values(info.Containers ?? {})) {
      if (container.Name === worker || allowed.has(container.Name)) continue;
      await network.disconnect({ Container: container.Name, Force: true });
    }
    for (const host of allowed) {
      const id = await this.findContainer(host);
      if (id) await network.connect({ Container: id });
    }
  }

  async pause(missionId: string): Promise<void> {
    const container = this.docker.getContainer(containerName(missionId));
    if (!(await this.isPaused(container))) await container.pause();
  }

  async resume(missionId: string): Promise<void> {
    const container = this.docker.getContainer(containerName(missionId));
    if (await this.isPaused(container)) await container.unpause();
  }

  private async isPaused(container: { inspect(): Promise<{ State?: { Paused?: boolean } }> }): Promise<boolean> {
    const info = await container.inspect();
    return Boolean(info.State?.Paused);
  }

  async destroy(missionId: string): Promise<string[]> {
    const listed = await this.docker.listContainers({
      all: true,
      filters: { label: [`aidversary.mission=${missionId}`] },
    });
    const removed: string[] = [];
    for (const item of listed) {
      try {
        await this.docker.getContainer(item.Id).remove({ force: true });
      } catch (error) {
        // Already gone or being removed elsewhere: still tear the network down below.
        const code = (error as { statusCode?: number }).statusCode;
        if (code !== 404 && code !== 409) throw error;
      }
      removed.push(item.Id);
    }
    await this.removeNetwork(networkName(missionId));
    return removed;
  }

  /** Disconnect every endpoint (workers + lab peers) before deleting the bridge. */
  private async removeNetwork(name: string): Promise<void> {
    const network = this.docker.getNetwork(name);
    let info: { Containers?: Record<string, { Name: string }> };
    try {
      info = await network.inspect();
    } catch {
      return;
    }
    for (const containerId of Object.keys(info.Containers ?? {})) {
      await network.disconnect({ Container: containerId, Force: true }).catch(() => undefined);
    }
    await network.remove().catch(() => undefined);
  }

  async exec(missionId: string, command: string[]): Promise<string> {
    const session = await this.docker.getContainer(containerName(missionId)).exec({
      Cmd: command,
      AttachStdout: true,
      AttachStderr: true,
      User: "65532:65532",
      Tty: true,
    });
    const stream = await session.start({ Detach: false, Tty: true });
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      stream.on("data", (chunk: Buffer | string) => chunks.push(Buffer.from(chunk)));
      stream.on("end", () => resolve());
      stream.on("error", reject);
    });
    const output = Buffer.concat(chunks).toString("utf8");
    const info = await session.inspect();
    if (info.ExitCode !== 0) throw new Error(output || `command failed (${info.ExitCode})`);
    return output;
  }

  async getAuditLog(containerId: string): Promise<string> {
    const logs = await this.docker.getContainer(containerId).logs({ stdout: true, stderr: true });
    return logs.toString("utf8");
  }

  async listWorkers(): Promise<LiveSandbox[]> {
    const listed = await this.docker.listContainers({
      all: true,
      filters: { label: ["aidversary.role=red_operator"] },
    });
    const items: LiveSandbox[] = [];
    for (const item of listed) {
      const missionId = item.Labels?.["aidversary.mission"];
      if (!missionId) continue;
      const name = (item.Names ?? []).map((entry) => entry.replace(/^\//, "")).find(Boolean) ?? containerName(missionId);
      items.push({
        id: item.Id,
        name,
        missionId,
        state: item.State ?? item.Status ?? "unknown",
        network: item.HostConfig?.NetworkMode ?? networkName(missionId),
        driver: "docker",
      });
    }
    return items;
  }

  private async findContainer(name: string): Promise<string | null> {
    const listed = await this.docker.listContainers({ all: true, filters: { name: [name] } });
    const match = listed.find((item) => (item.Names ?? []).some((entry) => entry === `/${name}` || entry.endsWith(`/${name}`)));
    return match?.Id ?? null;
  }
}

export function createDockerSandbox(options: { image: string; callbackContainer?: string; socketPath?: string }): DockerSandbox {
  const docker = new Docker({ socketPath: options.socketPath ?? "/var/run/docker.sock" });
  return new DockerSandbox(docker as unknown as DockerPort, options);
}

function networkName(missionId: string): string {
  return `aidversary-sbx-${missionId}`;
}

function containerName(missionId: string): string {
  return `aidversary-worker-${missionId}`;
}

export { OpenShellSandbox, launchOpenShellCli, renderOpenShellDocument } from "./openshell";
