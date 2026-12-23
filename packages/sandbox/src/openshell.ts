import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertOpenShellPolicy, type OpenShellPolicy } from "@aidversary/scope-dsl";

export function renderOpenShellDocument(policy: OpenShellPolicy): string {
  const [user, group] = policy.user.split(":");
  const reads = policy.fs.read.map((path) => `    - ${path}`).join("\n");
  return [
    "version: 1",
    "filesystem_policy:",
    "  include_workdir: true",
    "  read_only:",
    reads,
    "  read_write:",
    "    - /tmp",
    "landlock:",
    "  compatibility: hard_requirement",
    "process:",
    `  run_as_user: "${user}"`,
    `  run_as_group: "${group}"`,
    "",
  ].join("\n");
}

export function launchOpenShellCli(input: {
  missionId: string;
  policy: OpenShellPolicy;
  gateway?: string;
}): { sandbox: string } {
  const binary = readFileSync(input.policy.binary.path);
  const actual = createHash("sha256").update(binary).digest("hex");
  if (actual !== input.policy.binary.sha256) throw new Error("binary hash mismatch");
  const dir = mkdtempSync(join(tmpdir(), "aidv-openshell-"));
  const policyPath = join(dir, "policy.yaml");
  const name = `aidv-${input.missionId.replace(/[^a-z0-9]/gi, "").slice(0, 12).toLowerCase()}`;
  try {
    writeFileSync(policyPath, renderOpenShellDocument(input.policy));
    const result = spawnSync(
      input.policy.binary.path,
      ["--gateway", input.gateway ?? "local", "sandbox", "create", "--name", name, "--policy", policyPath, "--detach", "--no-tty", "--timeout", "180", "--", "sleep", "60"],
      { encoding: "utf8" },
    );
    if (result.status !== 0) {
      const detail = result.stderr || result.stdout || "OpenShell sandbox create failed";
      if (/launch-scoped gateway authentication/i.test(detail)) {
        throw new Error(
          `${detail.trim()} (gateway must mint sandbox JWTs: start with OPENSHELL_LOCAL_TLS_DIR set, see infra/openshell/start-local-gateway.sh)`,
        );
      }
      throw new Error(detail);
    }
    return { sandbox: name };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export class OpenShellSandbox {
  private readonly fsFrozen = new Set<string>();
  private readonly names = new Map<string, string>();

  constructor(
    private readonly options: {
      expectedSha256: string;
      binaryExists?: () => boolean;
      launch?: (input: { missionId: string; policy: OpenShellPolicy }) => { sandbox: string };
      destroy?: (sandbox: string) => void;
    },
  ) {}

  create(input: { missionId: string; policy: OpenShellPolicy }): { missionId: string; driver: "openshell" } {
    assertOpenShellPolicy(input.policy, this.options.expectedSha256);
    if (!(this.options.binaryExists ?? (() => false))()) {
      throw new Error("OpenShell binary is not installed");
    }
    this.fsFrozen.add(input.missionId);
    return { missionId: input.missionId, driver: "openshell" };
  }

  launch(input: { missionId: string; policy: OpenShellPolicy }): { missionId: string; driver: "openshell"; sandbox: string } {
    assertOpenShellPolicy(input.policy, this.options.expectedSha256);
    if (!(this.options.binaryExists ?? (() => false))()) {
      throw new Error("OpenShell binary is not installed");
    }
    if (!this.options.launch) throw new Error("OpenShell launcher is not configured");
    const started = this.options.launch(input);
    this.fsFrozen.add(input.missionId);
    this.names.set(input.missionId, started.sandbox);
    return { missionId: input.missionId, driver: "openshell", sandbox: started.sandbox };
  }

  /** Revoke/delete a previously launched sandbox. Safe no-op when create-only (no name). */
  destroy(missionId: string): { missionId: string; revoked: boolean; sandbox: string | null } {
    const name = this.names.get(missionId) ?? null;
    if (!this.fsFrozen.has(missionId) && !name) {
      throw new Error("sandbox is not created");
    }
    if (name && this.options.destroy) this.options.destroy(name);
    this.fsFrozen.delete(missionId);
    this.names.delete(missionId);
    return { missionId, revoked: true, sandbox: name };
  }

  replaceFilesystem(): void {
    throw new Error("filesystem policy is immutable");
  }

  reloadNetwork(missionId: string, policy: OpenShellPolicy): void {
    assertOpenShellPolicy(policy, this.options.expectedSha256);
    if (!this.fsFrozen.has(missionId)) throw new Error("sandbox is not created");
    if (!policy.networkReloadable) throw new Error("network policy is not reloadable");
  }
}
