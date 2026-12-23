import { describe, expect, it } from "vitest";
import { compileOpenShellPolicy } from "@aidversary/scope-dsl";
import { OpenShellSandbox } from "../src/index";

const HASH = "cd".repeat(32);

describe("OpenShell driver", () => {
  it("refuses best_effort and a binary hash mismatch before the binary is called", () => {
    const called = { value: false };
    const sandbox = new OpenShellSandbox({
      expectedSha256: HASH,
      binaryExists: () => {
        called.value = true;
        return true;
      },
    });
    const policy = compileOpenShellPolicy({ binaryPath: "/usr/local/bin/openshell", binarySha256: HASH, readPaths: ["/workspace"] });
    expect(() => sandbox.create({ missionId: "m1", policy: { ...policy, mode: "best_effort" } })).toThrow(/best_effort/);
    expect(() => sandbox.create({ missionId: "m1", policy: { ...policy, binary: { path: policy.binary.path, sha256: "aa".repeat(32) } } })).toThrow(/hash mismatch/);
    expect(called.value).toBe(false);
    expect(sandbox.create({ missionId: "m1", policy })).toEqual({ missionId: "m1", driver: "openshell" });
    const launched = { value: false };
    const launching = new OpenShellSandbox({
      expectedSha256: HASH,
      binaryExists: () => true,
      launch: () => {
        launched.value = true;
        return { sandbox: "should-not-run" };
      },
    });
    expect(() => launching.launch({ missionId: "m1", policy: { ...policy, mode: "best_effort" } })).toThrow(/best_effort/);
    expect(launched.value).toBe(false);
    expect(() => sandbox.replaceFilesystem()).toThrow(/immutable/);
    expect(() => sandbox.reloadNetwork("m1", policy)).not.toThrow();
  });

  it("does not start when the OpenShell binary is absent", () => {
    const sandbox = new OpenShellSandbox({ expectedSha256: HASH, binaryExists: () => false });
    const policy = compileOpenShellPolicy({ binaryPath: "/usr/local/bin/openshell", binarySha256: HASH, readPaths: ["/workspace"] });
    expect(() => sandbox.create({ missionId: "m1", policy })).toThrow(/not installed/);
  });

  it("creates via launch and revokes on destroy", () => {
    const destroyed: string[] = [];
    const policy = compileOpenShellPolicy({ binaryPath: "/usr/local/bin/openshell", binarySha256: HASH, readPaths: ["/workspace"] });
    const sandbox = new OpenShellSandbox({
      expectedSha256: HASH,
      binaryExists: () => true,
      launch: ({ missionId }) => ({ sandbox: `aidv-${missionId}` }),
      destroy: (name) => destroyed.push(name),
    });
    expect(() => sandbox.destroy("missing")).toThrow(/not created/);
    const started = sandbox.launch({ missionId: "m-create", policy });
    expect(started).toEqual({ missionId: "m-create", driver: "openshell", sandbox: "aidv-m-create" });
    expect(sandbox.destroy("m-create")).toEqual({ missionId: "m-create", revoked: true, sandbox: "aidv-m-create" });
    expect(destroyed).toEqual(["aidv-m-create"]);
    expect(() => sandbox.reloadNetwork("m-create", policy)).toThrow(/not created/);
  });
});