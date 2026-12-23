import { spawn } from "node:child_process";
import { constants, accessSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { resolveCliBin, type ProviderSpec } from "./catalog";

function canExecute(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Resolve a configured CLI binary from an absolute path or PATH. Never invents a binary name. */
export function findCliBinary(spec: ProviderSpec, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const name = resolveCliBin(spec, env);
  if (!name) return undefined;
  if (isAbsolute(name) || name.includes("/") || name.includes("\\")) return canExecute(name) ? name : undefined;
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (canExecute(candidate)) return candidate;
  }
}

export function cliAvailable(spec: ProviderSpec, env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(findCliBinary(spec, env));
}

export async function runCliCompletion(
  spec: ProviderSpec,
  prompt: string,
  model: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ status: number; text: string }> {
  const bin = findCliBinary(spec, env);
  if (!bin) return { status: 503, text: "cli binary is not available" };
  const args = [...(spec.cliArgs ?? [])];
  if (model.trim()) args.push("--model", model.trim());
  if (spec.cliDisallowedTools?.length) args.push("--disallowedTools", spec.cliDisallowedTools.join(","));
  const timeout = spec.cliTimeoutMs && spec.cliTimeoutMs > 0 ? spec.cliTimeoutMs : 120_000;
  return await new Promise((resolve) => {
    const child = spawn(bin, args, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeout);
    child.stdout.on("data", (chunk) => stdout.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ status: 503, text: "cli spawn failed" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const text = Buffer.concat(stdout).toString("utf8").trim();
      if (code === 0 && text) resolve({ status: 200, text });
      else resolve({ status: code && code > 0 ? 502 : 503, text: text || Buffer.concat(stderr).toString("utf8").trim() || "cli completion failed" });
    });
    child.stdin.end(prompt);
  });
}
