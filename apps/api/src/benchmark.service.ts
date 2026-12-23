import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import {
  createBenchmarkStore,
  loadBenchmarkCatalog,
  publicCatalogView,
  rankContestants,
  runBenchmark,
  type BenchmarkRun,
  type ContestantInput,
} from "@aidversary/benchmark";
import { loadLabTargets } from "@aidversary/lab-catalog";
import {
  complete,
  HOSTED_KEY_ENV,
  isOllamaProvider,
  listOllamaModels,
  ollamaRoot,
  type GatewayCall,
} from "@aidversary/model-gateway";
import { decryptSecret, type AppConfig } from "@aidversary/shared";
import { z } from "zod";
import { ApiError } from "./errors";
import type { Actor } from "./guards";
import { PrismaService } from "./prisma.service";
import { assertAllowed } from "./rbac";
import { APP_CONFIG } from "./tokens";

const profileRef = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

const contestantSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("model"),
    id: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
    providerId: z.string().min(1),
    model: z.string().min(1),
  }),
  z.object({
    kind: z.literal("profile"),
    id: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
    name: z.string().min(1),
    profiles: z.record(z.string(), profileRef).optional(),
  }),
]);

const startSchema = z.object({
  suiteId: z.string().min(1).optional(),
  contestants: z.array(contestantSchema).min(1).max(12),
});

@Injectable()
export class BenchmarkService {
  private readonly store = createBenchmarkStore();
  private readonly running = new Set<string>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  catalog(actor: Actor) {
    assertAllowed(actor.assignments, "ops.read");
    return this.loadCatalog(actor.orgId).then((catalog) => publicCatalogView(catalog));
  }

  async listRuns(actor: Actor, orgId: string) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "ops.read");
    const runs = this.runs(orgId);
    return {
      items: runs.map((run) => this.summary(run)),
    };
  }

  async getRun(actor: Actor, orgId: string, runId: string) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "ops.read");
    const run = this.runs(orgId).find((entry) => entry.id === runId);
    if (!run) throw new ApiError("NOT_FOUND", "Benchmark run not found", 404);
    return { ...run, results: rankContestants(run.results) };
  }

  async startRun(actor: Actor, orgId: string, body: unknown) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "benchmark.run");
    if (this.running.has(orgId)) throw new ApiError("CONFLICT", "A benchmark run is already in progress", 409);
    const parsed = startSchema.safeParse(body);
    if (!parsed.success) throw new ApiError("VALIDATION", "Invalid benchmark contestants", 400);
    const org = await this.prisma.org.findUnique({ where: { id: orgId } });
    if (!org) throw new ApiError("NOT_FOUND", "Org not found", 404);
    const settings = (org.settings ?? {}) as Record<string, unknown>;
    const catalog = await this.loadCatalog(orgId);
    if (parsed.data.suiteId && parsed.data.suiteId !== catalog.id) {
      throw new ApiError("VALIDATION", "Unknown benchmark suite", 400, { suiteId: parsed.data.suiteId });
    }
    const contestants = await this.resolveContestants(orgId, parsed.data.contestants);
    const runId = randomUUID();
    const queued: BenchmarkRun = {
      id: runId,
      orgId,
      suiteId: catalog.id,
      status: "queued",
      createdAt: new Date().toISOString(),
      labTargets: loadLabTargets({ orgLabTargets: settings.labTargets }).map((target) => ({
        id: target.id,
        name: target.name ?? target.id,
      })),
      contestants: contestants.map((contestant) =>
        contestant.kind === "model"
          ? {
              id: contestant.id ?? `model:${contestant.providerId}:${contestant.model}`,
              kind: "model",
              label: contestant.label ?? `${contestant.providerId}/${contestant.model}`,
              providerId: contestant.providerId,
              model: contestant.model,
            }
          : {
              id: contestant.id ?? `profile:${contestant.name}`,
              kind: "profile",
              label: contestant.label ?? contestant.name,
              name: contestant.name,
              profiles: contestant.profiles,
            },
      ),
      results: [],
    };
    this.write(orgId, [queued, ...this.runs(orgId)].slice(0, 40));
    this.running.add(orgId);
    void this.execute(orgId, runId, catalog, contestants, Boolean(org.airGap), settings.labTargets).finally(() => {
      this.running.delete(orgId);
    });
    return queued;
  }

  private async execute(
    orgId: string,
    runId: string,
    catalog: Awaited<ReturnType<BenchmarkService["loadCatalog"]>>,
    contestants: ContestantInput[],
    airGap: boolean,
    orgLabTargets: unknown,
  ) {
    const timeoutMs = Number(process.env.AIDVERSARY_BENCHMARK_MODEL_TIMEOUT_MS ?? 60_000);
    const ollama = this.config.OLLAMA_URL ?? process.env.OLLAMA_URL ?? "http://127.0.0.1:11434";
    try {
      await runBenchmark({
        orgId,
        runId,
        catalog,
        contestants,
        airGap,
        orgLabTargets,
        complete: (call) => this.completeCall(orgId, call, ollama, timeoutMs),
        onProgress: (run) => this.replace(orgId, run),
      });
    } catch (error) {
      const current = this.runs(orgId).find((run) => run.id === runId);
      if (current) {
        this.replace(orgId, {
          ...current,
          status: "failed",
          error: error instanceof Error ? error.message : "BENCHMARK_FAILED",
          finishedAt: new Date().toISOString(),
        });
      }
    }
  }

  private async completeCall(orgId: string, call: GatewayCall, ollama: string, timeoutMs: number) {
    const key = await this.resolveProviderApiKey(orgId, call.profile.providerId);
    return complete(call, {
      compatibleBase: isOllamaProvider(call.profile.providerId) ? `${ollamaRoot(ollama)}/v1` : process.env.OPENAI_COMPATIBLE_BASE,
      fetch: async (url, init) => {
        const headers = { ...init.headers };
        if (key) {
          for (const [name, value] of Object.entries(headers)) {
            headers[name] = value.replace(/__[A-Z0-9_]+__/g, key);
          }
        }
        const target = key ? url.replace(/([?&]key=)[^&]+/, `$1${encodeURIComponent(key)}`) : url;
        const response = await fetch(target, {
          method: init.method,
          headers,
          body: init.body,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        });
        return { status: response.status, text: await response.text() };
      },
    });
  }

  private async resolveContestants(orgId: string, contestants: z.infer<typeof contestantSchema>[]): Promise<ContestantInput[]> {
    const stored = await this.prisma.orgModelProfile.findMany({ where: { orgId } });
    const orgProfiles: Record<string, { providerId: string; model: string }> = {};
    for (const row of stored) orgProfiles[row.name] = { providerId: row.providerId, model: row.model };
    const resolved: ContestantInput[] = [];
    for (const contestant of contestants) {
      if (contestant.kind === "model") {
        resolved.push(contestant);
        continue;
      }
      let profiles = contestant.profiles && Object.keys(contestant.profiles).length ? contestant.profiles : orgProfiles;
      if (!Object.keys(profiles).length) profiles = await this.inventoryProfiles();
      if (!Object.keys(profiles).length) {
        throw new ApiError("VALIDATION", "Profile contestant has no model profiles", 400, { name: contestant.name });
      }
      resolved.push({ ...contestant, profiles });
    }
    return resolved;
  }

  private async loadCatalog(orgId: string) {
    const org = await this.prisma.org.findUnique({ where: { id: orgId } });
    const settings = (org?.settings ?? {}) as Record<string, unknown>;
    return loadBenchmarkCatalog({ orgCatalog: settings.benchmarkCatalog });
  }

  /** When the org has no stored profiles, compare the first available local inventory tags. */
  private async inventoryProfiles(): Promise<Record<string, { providerId: string; model: string }>> {
    const ollama = this.config.OLLAMA_URL ?? process.env.OLLAMA_URL ?? "http://127.0.0.1:11434";
    const models = await listOllamaModels(ollama);
    if (!models.length) return {};
    const first = models[0]!;
    const second = models[1] ?? first;
    return {
      red: { providerId: "ollama", model: first },
      validator: { providerId: "ollama", model: second },
      blue: { providerId: "ollama", model: first },
      fix_eval: { providerId: "ollama", model: second },
    };
  }

  private runs(orgId: string): BenchmarkRun[] {
    return this.store.load(orgId) as BenchmarkRun[];
  }

  private write(orgId: string, runs: BenchmarkRun[]) {
    this.store.save(orgId, runs);
  }

  private replace(orgId: string, run: BenchmarkRun) {
    const next = this.runs(orgId).map((entry) => (entry.id === run.id ? run : entry));
    if (!next.some((entry) => entry.id === run.id)) next.unshift(run);
    this.write(orgId, next);
  }

  private summary(run: BenchmarkRun) {
    return {
      id: run.id,
      suiteId: run.suiteId,
      status: run.status,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
      contestants: run.contestants.map((contestant) => ({ id: contestant.id, kind: contestant.kind, label: contestant.label })),
      ranking: rankContestants(run.results).map((row) => ({
        id: row.contestant.id,
        label: row.contestant.label,
        kind: row.contestant.kind,
        overall: row.overall,
      })),
    };
  }

  private sameOrg(actor: Actor, orgId: string) {
    if (actor.orgId !== orgId) throw new ApiError("FORBIDDEN", "Org context does not match the path", 403);
  }

  private async resolveProviderApiKey(orgId: string, providerId: string): Promise<string | null> {
    const aliases = providerId === "google" || providerId === "gemini" ? ["google", "gemini"] : [providerId];
    for (const id of aliases) {
      const envName = HOSTED_KEY_ENV[id];
      const fromEnv = envName ? process.env[envName]?.trim() : undefined;
      if (fromEnv) return fromEnv;
    }
    const row = await this.prisma.providerKey.findFirst({
      where: { orgId, providerId: { in: aliases } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    if (!row) return null;
    try {
      return decryptSecret(this.config.secretsKey, row.ciphertext);
    } catch {
      return null;
    }
  }
}
