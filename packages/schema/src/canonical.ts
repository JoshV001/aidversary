import { createHash } from "node:crypto";

function canonicalize(value: unknown, exclude: ReadonlySet<string> | undefined, depth: number): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("canonical JSON rejects non-finite numbers");
    }
    return JSON.stringify(value);
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    return `[${value
      .map((entry) => (entry === undefined ? "null" : canonicalize(entry, undefined, depth + 1)))
      .join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined && !(depth === 0 && exclude?.has(key)))
      .sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key], undefined, depth + 1)}`)
      .join(",")}}`;
  }
  throw new Error(`canonical JSON rejects ${typeof value}`);
}

/** Sorted keys, UTF-8, no insignificant whitespace. */
export function canonicalJson(value: unknown, excludeKeys: readonly string[] = []): string {
  return canonicalize(value, new Set(excludeKeys), 0);
}

export function sha256Hex(utf8: string): string {
  return createHash("sha256").update(utf8, "utf8").digest("hex");
}

/** SHA-256 hex of the canonical JSON form. Listed keys are omitted at the root only. */
export function canonicalHash(value: unknown, excludeKeys: readonly string[] = []): string {
  return sha256Hex(canonicalJson(value, excludeKeys));
}

export function hashExploitChain(chain: unknown): string {
  return canonicalHash(chain, ["contentHash"]);
}
