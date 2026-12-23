import { describe, expect, it, vi } from "vitest";
import { DockerSandbox, type DockerPort } from "../src/index";

function fakeDocker(): DockerPort {
  return {
    createNetwork: vi.fn(async () => ({})),
    createContainer: vi.fn(async () => {
      throw new Error("docker create should not run");
    }),
    listContainers: vi.fn(async () => []),
    getContainer: vi.fn(),
    getNetwork: vi.fn(),
  };
}

describe("sandbox policy", () => {
  it("refuses a default route before creating a container", async () => {
    const docker = fakeDocker();
    const sandbox = new DockerSandbox(docker, { image: "aidversary-worker:0.1.0" });
    await expect(
      sandbox.create({
        missionId: "11111111-1111-4111-8111-111111111111",
        policy: { destinations: [{ value: "0.0.0.0/0" }] },
      }),
    ).rejects.toThrow(/default route/);
    expect(docker.createNetwork).not.toHaveBeenCalled();
    expect(docker.createContainer).not.toHaveBeenCalled();
  });

  it("refuses a missing allowlist and a provider key in the environment", async () => {
    const docker = fakeDocker();
    const sandbox = new DockerSandbox(docker, { image: "aidversary-worker:0.1.0" });
    await expect(
      sandbox.create({ missionId: "11111111-1111-4111-8111-111111111111", policy: { destinations: [] } }),
    ).rejects.toThrow(/allowlist/);
    await expect(
      sandbox.create({
        missionId: "11111111-1111-4111-8111-111111111111",
        policy: { destinations: [{ host: "juice-shop", value: "juice-shop" }] },
        env: { OPENAI_API_KEY: "sk-test" },
      }),
    ).rejects.toThrow(/provider key/);
    expect(docker.createContainer).not.toHaveBeenCalled();
  });

  it("lists live Docker workers from aidversary labels", async () => {
    const missionId = "22222222-2222-4222-8222-222222222222";
    const docker = fakeDocker();
    docker.listContainers = vi.fn(async () => [
      {
        Id: "abc123",
        Names: [`/aidversary-worker-${missionId}`],
        Labels: { "aidversary.mission": missionId, "aidversary.role": "red_operator" },
        State: "running",
        HostConfig: { NetworkMode: `aidversary-sbx-${missionId}` },
      },
    ]);
    const sandbox = new DockerSandbox(docker, { image: "aidversary-worker:0.1.0" });
    await expect(sandbox.listWorkers()).resolves.toEqual([
      {
        id: "abc123",
        name: `aidversary-worker-${missionId}`,
        missionId,
        state: "running",
        network: `aidversary-sbx-${missionId}`,
        driver: "docker",
      },
    ]);
  });

  it("disconnects peer containers before removing the sandbox network", async () => {
    const missionId = "33333333-3333-4333-8333-333333333333";
    const workerId = "worker-1";
    const juiceId = "juice-1";
    const disconnect = vi.fn(async () => undefined);
    const remove = vi.fn(async () => undefined);
    const removeContainer = vi.fn(async () => undefined);
    const docker = fakeDocker();
    docker.listContainers = vi.fn(async () => [
      {
        Id: workerId,
        Names: [`/aidversary-worker-${missionId}`],
        Labels: { "aidversary.mission": missionId, "aidversary.role": "red_operator" },
      },
    ]);
    docker.getContainer = vi.fn(() => ({
      remove: removeContainer,
      inspect: vi.fn(),
      logs: vi.fn(),
      exec: vi.fn(),
    }));
    docker.getNetwork = vi.fn(() => ({
      inspect: vi.fn(async () => ({
        Containers: {
          [workerId]: { Name: `aidversary-worker-${missionId}` },
          [juiceId]: { Name: "juice-shop" },
        },
      })),
      connect: vi.fn(),
      disconnect,
      remove,
    }));
    const sandbox = new DockerSandbox(docker, { image: "aidversary-worker:0.1.0" });
    await expect(sandbox.destroy(missionId)).resolves.toEqual([workerId]);
    expect(removeContainer).toHaveBeenCalledWith({ force: true });
    expect(disconnect).toHaveBeenCalledWith({ Container: workerId, Force: true });
    expect(disconnect).toHaveBeenCalledWith({ Container: juiceId, Force: true });
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("pauses and resumes the worker idempotently", async () => {
    const missionId = "22222222-2222-4222-8222-222222222222";
    let paused = false;
    const pause = vi.fn(async () => {
      paused = true;
    });
    const unpause = vi.fn(async () => {
      paused = false;
    });
    const docker = fakeDocker();
    docker.getContainer = vi.fn(() => ({
      pause,
      unpause,
      inspect: vi.fn(async () => ({ State: { Paused: paused } })),
    })) as unknown as DockerPort["getContainer"];
    const sandbox = new DockerSandbox(docker, { image: "aidversary-worker:0.1.0" });
    await sandbox.pause(missionId);
    await sandbox.pause(missionId);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(docker.getContainer).toHaveBeenCalledWith(`aidversary-worker-${missionId}`);
    await sandbox.resume(missionId);
    await sandbox.resume(missionId);
    expect(unpause).toHaveBeenCalledTimes(1);
  });

  it("still removes the network when the worker container is already being removed", async () => {
    const missionId = "33333333-3333-4333-8333-333333333333";
    const docker = fakeDocker();
    docker.listContainers = vi.fn(async () => [{ Id: "w1", Names: [`/aidversary-worker-${missionId}`] }]);
    docker.getContainer = vi.fn(() => ({
      remove: vi.fn(async () => {
        throw Object.assign(new Error("removal in progress"), { statusCode: 409 });
      }),
    })) as unknown as DockerPort["getContainer"];
    const remove = vi.fn(async () => ({}));
    docker.getNetwork = vi.fn(() => ({
      inspect: vi.fn(async () => ({ Containers: {} })),
      connect: vi.fn(),
      disconnect: vi.fn(),
      remove,
    }));
    const sandbox = new DockerSandbox(docker, { image: "aidversary-worker:0.1.0" });
    await expect(sandbox.destroy(missionId)).resolves.toEqual(["w1"]);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
