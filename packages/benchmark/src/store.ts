import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type BenchmarkStore = {
  load(orgId: string): unknown[];
  save(orgId: string, runs: unknown[]): void;
};

const memory = new Map<string, unknown[]>();

export function createBenchmarkStore(env: NodeJS.ProcessEnv = process.env): BenchmarkStore {
  const dir = (env.AIDVERSARY_BENCHMARK_STORE ?? "").trim();
  if (!dir) {
    return {
      load: (orgId) => memory.get(orgId) ?? [],
      save: (orgId, runs) => {
        memory.set(orgId, runs);
      },
    };
  }
  mkdirSync(dir, { recursive: true });
  const fileFor = (orgId: string) => join(dir, `${orgId}.json`);
  return {
    load(orgId) {
      const path = fileFor(orgId);
      if (!existsSync(path)) return [];
      try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },
    save(orgId, runs) {
      writeFileSync(fileFor(orgId), JSON.stringify(runs, null, 2));
    },
  };
}
