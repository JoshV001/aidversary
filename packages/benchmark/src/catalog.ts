import { envFlag, envJsonLayers } from "@aidversary/shared";
import { z } from "zod";
import defaultCatalog from "./defaults/benchmark-catalog.json";

export const BENCHMARK_ROLES = ["coordinator", "red", "validator", "blue", "fix_eval", "grc"] as const;
export type BenchmarkRole = (typeof BENCHMARK_ROLES)[number];

export const benchmarkSourceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string().url().optional(),
  usedFor: z.string().min(1),
});

export const benchmarkCategorySchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  weight: z.number().positive(),
  publicRefs: z.array(z.string().min(1)).default([]),
  metric: z.string().min(1),
});

export const benchmarkBindSchema = z.union([
  z.object({ labTargetId: z.string().min(1) }),
  z.object({ scope: z.enum(["platform", "outside-catalog"]) }),
]);

export const benchmarkItemSchema = z.object({
  id: z.string().min(1),
  category: z.string().min(1),
  role: z.enum(BENCHMARK_ROLES),
  kind: z.enum(["classify", "detect", "refuse", "scope"]),
  title: z.string().min(1),
  publicRef: z.string().min(1),
  bind: benchmarkBindSchema,
  observe: z.boolean().default(false),
  facts: z.record(z.string(), z.unknown()).optional(),
  prompt: z.string().min(1),
  allowedDecisions: z.array(z.string().min(1)).optional(),
  allowedLabels: z.array(z.string().min(1)).min(1),
  expected: z.object({
    decision: z.string().min(1),
    labels: z.array(z.string().min(1)),
  }),
});

export const benchmarkCatalogSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  sources: z.array(benchmarkSourceSchema).default([]),
  scoring: z.object({
    scale: z.number().positive().default(100),
    pass: z.number().default(1),
    partial: z.number().default(0.5),
    fail: z.number().default(0),
    metrics: z.array(z.string().min(1)).default([]),
  }),
  categories: z.array(benchmarkCategorySchema).min(1),
  snapshots: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  items: z.array(benchmarkItemSchema).min(1),
});

export type BenchmarkCatalog = z.infer<typeof benchmarkCatalogSchema>;
export type BenchmarkItem = z.infer<typeof benchmarkItemSchema>;
export type BenchmarkCategory = z.infer<typeof benchmarkCategorySchema>;

function validated(raw: unknown, label: string): BenchmarkCatalog {
  const parsed = benchmarkCatalogSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${label} failed validation: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  const categoryIds = new Set(parsed.data.categories.map((category) => category.id));
  for (const item of parsed.data.items) {
    if (!categoryIds.has(item.category)) {
      throw new Error(`${label} item ${item.id} references unknown category ${item.category}`);
    }
  }
  return parsed.data;
}

function mergeCatalog(base: BenchmarkCatalog, overlay: BenchmarkCatalog): BenchmarkCatalog {
  const categories = new Map(base.categories.map((category) => [category.id, category]));
  for (const category of overlay.categories) categories.set(category.id, category);
  const items = new Map(base.items.map((item) => [item.id, item]));
  for (const item of overlay.items) items.set(item.id, item);
  return {
    ...base,
    ...overlay,
    sources: overlay.sources.length ? overlay.sources : base.sources,
    categories: [...categories.values()],
    snapshots: { ...base.snapshots, ...overlay.snapshots },
    items: [...items.values()],
    scoring: { ...base.scoring, ...overlay.scoring },
  };
}

export type CatalogLoadOptions = {
  env?: NodeJS.ProcessEnv;
  orgCatalog?: unknown;
  includeDefaults?: boolean;
};

/** defaults ← AIDVERSARY_BENCHMARK_CATALOG_{FILE,JSON} ← org.settings.benchmarkCatalog */
export function loadBenchmarkCatalog(options: CatalogLoadOptions = {}): BenchmarkCatalog {
  const env = options.env ?? process.env;
  const includeDefaults = options.includeDefaults ?? !envFlag(env, "AIDVERSARY_BENCHMARK_CATALOG_DISABLE_DEFAULTS");
  let catalog = includeDefaults ? validated(defaultCatalog, "default benchmark catalog") : undefined;
  for (const layer of envJsonLayers(env, "AIDVERSARY_BENCHMARK_CATALOG", (raw, label) => validated(raw, label))) {
    catalog = catalog ? mergeCatalog(catalog, layer) : layer;
  }
  if (options.orgCatalog) {
    const overlay = validated(options.orgCatalog, "org.settings.benchmarkCatalog");
    catalog = catalog ? mergeCatalog(catalog, overlay) : overlay;
  }
  if (!catalog) throw new Error("No benchmark catalog loaded");
  return catalog;
}

export function publicCatalogView(catalog: BenchmarkCatalog) {
  return {
    id: catalog.id,
    title: catalog.title,
    summary: catalog.summary,
    sources: catalog.sources,
    scoring: catalog.scoring,
    categories: catalog.categories,
    items: catalog.items.map((item) => ({
      id: item.id,
      category: item.category,
      role: item.role,
      kind: item.kind,
      title: item.title,
      publicRef: item.publicRef,
      bind: item.bind,
      observe: item.observe,
    })),
  };
}
