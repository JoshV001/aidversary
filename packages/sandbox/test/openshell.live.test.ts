import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { compileOpenShellPolicy } from "@aidversary/scope-dsl";
import { OpenShellSandbox, launchOpenShellCli } from "../src/index";

const live = process.env.OPENSHELL_LIVE === "1";
const binary = process.env.OPENSHELL_BIN ?? `${process.env.HOME}/.local/bin/openshell`;

describe.skipIf(!live)("OpenShell Landlock launch", () => {
  const names: string[] = [];

  afterAll(() => {
    for (const name of names) {
      execFileSync(binary, ["--gateway", "local", "sandbox", "delete", name], { stdio: "ignore" });
    }
  });

  it("runs a hard_requirement policy under Landlock and blocks a path outside it", () => {
    const hash = createHash("sha256").update(readFileSync(binary)).digest("hex");
    const policy = compileOpenShellPolicy({
      binaryPath: binary,
      binarySha256: hash,
      readPaths: ["/usr", "/lib", "/etc"],
    });
    const driver = new OpenShellSandbox({
      expectedSha256: hash,
      binaryExists: () => true,
      launch: (input) => launchOpenShellCli(input),
    });
    const started = driver.launch({ missionId: "11111111-1111-4111-8111-111111111111", policy });
    names.push(started.sandbox);
    const container = execFileSync("docker", ["ps", "--format", "{{.Names}}"], { encoding: "utf8" })
      .split("\n")
      .find((name) => name.includes(started.sandbox) && !name.includes("supervisor"));
    expect(container).toBeTruthy();
    let log = "";
    for (let attempt = 0; attempt < 20 && !log.includes("Landlock ruleset built"); attempt += 1) {
      const result = spawnSync("docker", ["logs", container ?? ""], { encoding: "utf8" });
      log = `${result.stdout ?? ""}${result.stderr ?? ""}`;
      if (!log.includes("Landlock ruleset built")) execFileSync("sleep", ["0.5"]);
    }
    expect(log).toMatch(/compat:HardRequirement/);
    expect(log).toMatch(/Landlock ruleset built/);
    const allowed = execFileSync(binary, ["--gateway", "local", "sandbox", "exec", started.sandbox, "--", "cat", "/etc/os-release"], {
      encoding: "utf8",
    });
    expect(allowed).toMatch(/Ubuntu/);
    let denied = "";
    try {
      execFileSync(binary, ["--gateway", "local", "sandbox", "exec", started.sandbox, "--", "cat", "/var/lib/dpkg/status"], {
        encoding: "utf8",
      });
    } catch (error) {
      const failed = error as { stderr?: string; stdout?: string };
      denied = `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
    }
    expect(denied).toMatch(/Permission denied/);
  });
});
