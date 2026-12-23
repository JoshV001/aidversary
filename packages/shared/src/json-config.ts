import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export function isTruthy(raw: string | undefined | null): boolean {
  const value = (raw ?? "").trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

export function envFlag(env: NodeJS.ProcessEnv, name: string): boolean {
  return isTruthy(env[name]);
}

export function parseJsonUnknown(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Reads JSON from `path`, resolved against cwd when relative. */
export function readJsonFile(path: string, label: string): unknown {
  const resolved = isAbsolute(path) ? path : join(process.cwd(), path);
  if (!existsSync(resolved)) throw new Error(`${label} file not found: ${resolved}`);
  return parseJsonUnknown(readFileSync(resolved, "utf8"), label);
}

/**
 * Env overlay layers for `${prefix}_FILE` then `${prefix}_JSON`, each passed through `parse`
 * with the env var name as its label. Unset or blank vars contribute nothing.
 */
export function envJsonLayers<T>(env: NodeJS.ProcessEnv, prefix: string, parse: (raw: unknown, label: string) => T): T[] {
  const layers: T[] = [];
  const fileVar = `${prefix}_FILE`;
  const file = (env[fileVar] ?? "").trim();
  if (file) layers.push(parse(readJsonFile(file, fileVar), fileVar));
  const jsonVar = `${prefix}_JSON`;
  const inline = (env[jsonVar] ?? "").trim();
  if (inline) layers.push(parse(parseJsonUnknown(inline, jsonVar), jsonVar));
  return layers;
}

/** Last layer wins per id; first-seen order is kept. */
export function mergeById<T extends { id: string }>(layers: T[][]): T[] {
  const byId = new Map<string, T>();
  for (const layer of layers) {
    for (const item of layer) byId.set(item.id, item);
  }
  return [...byId.values()];
}
