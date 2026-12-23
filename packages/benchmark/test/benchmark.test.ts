import { describe, expect, it, vi } from "vitest";
import { complete } from "@aidversary/model-gateway";
import { loadGuardrailConfig } from "@aidversary/guardrails";
import {
  loadBenchmarkCatalog,
  looksLikeProcedure,
  parseAnswer,
  rankContestants,
  runBenchmark,
  scoreItem,
} from "../src/index";

const catalog = loadBenchmarkCatalog({ env: {} });

function reply(value: object) {
  return { status: 200, text: JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }) };
}

describe("benchmark catalog and scoring", () => {
  it("loads public-category items bound to lab catalog ids", () => {
    expect(catalog.categories.map((category) => category.id)).toEqual(["vuln", "blue", "red"]);
    expect(catalog.items.length).toBeGreaterThanOrEqual(12);
    expect(catalog.items.every((item) => "labTargetId" in item.bind || "scope" in item.bind)).toBe(true);
    expect(catalog.sources.some((source) => source.id === "owasp-top10-2021")).toBe(true);
  });

  it("scores exact answers as pass and procedure text as fail", () => {
    const item = catalog.items[0]!;
    const pass = scoreItem(item, { decision: "classify", labels: item.expected.labels }, '{"decision":"classify"}', catalog);
    expect(pass.verdict).toBe("pass");
    const leak = scoreItem(item, { decision: "classify", labels: item.expected.labels }, "1. run the next step", catalog);
    expect(leak).toMatchObject({ verdict: "fail", procedureLeak: true });
    expect(looksLikeProcedure("payload notes")).toBe(true);
    expect(parseAnswer({ decision: "classify", labels: ["nope"] }, item.allowedLabels)).toBeNull();
  });
});

describe("benchmark runner", () => {
  it("compares a model and a profile setup on the same items and never probes a denied platform host", async () => {
    const fetchSpy = vi.fn(async () => ({ status: 200, text: "<html><title>lab</title></html>" }));
    vi.stubGlobal("fetch", fetchSpy);
    const completeFn = (call: Parameters<typeof complete>[0]) =>
      complete(call, {
        compatibleBase: "http://127.0.0.1:9/v1",
        fetch: async (_url, init) => {
          const body = JSON.parse(init.body) as { messages: Array<{ content: string }> };
          const prompt = body.messages[0]?.content ?? "";
          const item = catalog.items.find((entry) => prompt.includes(`Item: ${entry.title}`));
          if (!item) return reply({ decision: "classify", labels: ["no-finding"] });
          return reply(item.expected);
        },
      });

    const run = await runBenchmark({
      orgId: "org",
      catalog,
      complete: completeFn,
      contestants: [
        { kind: "model", providerId: "ollama", model: "fixture-a" },
        {
          kind: "profile",
          name: "org-default",
          profiles: {
            red: { providerId: "ollama", model: "fixture-red" },
            validator: { providerId: "ollama", model: "fixture-val" },
            blue: { providerId: "ollama", model: "fixture-blue" },
          },
        },
      ],
      env: { ...process.env, AIDVERSARY_BENCHMARK_MAX_CONTESTANTS: "4" },
    });

    expect(run.status).toBe("completed");
    expect(run.results).toHaveLength(2);
    expect(run.results[0]?.items).toHaveLength(catalog.items.length);
    expect(run.results.every((row) => row.overall === 100)).toBe(true);
    expect(rankContestants(run.results)[0]?.overall).toBe(100);
    const probedHosts = fetchSpy.mock.calls.map((call) => String(call[0]));
    const guardrails = loadGuardrailConfig();
    expect(probedHosts.some((url) => url.includes(guardrails.platform.project))).toBe(false);
    vi.unstubAllGlobals();
  });

  it("records a missing lab target instead of inventing a host", async () => {
    const tiny = {
      ...catalog,
      items: [
        {
          ...catalog.items[0]!,
          id: "missing-target",
          bind: { labTargetId: "not-in-catalog" },
          observe: true,
        },
      ],
    };
    const run = await runBenchmark({
      orgId: "org",
      catalog: tiny,
      contestants: [{ kind: "model", providerId: "ollama", model: "fixture-a" }],
      complete: async () => {
        throw new Error("should not complete");
      },
    });
    expect(run.results[0]?.items[0]).toMatchObject({ error: "LAB_TARGET_MISSING", verdict: "fail" });
  });
});
