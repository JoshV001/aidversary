import { describe, expect, it } from "vitest";
import {
  adapterRequest,
  complete,
  completeWithOllamaFallback,
  configuredHostedProviders,
  GatewayError,
  hostedKeyEnv,
  isModelSubstitution,
  resolveOllamaModel,
  slotModelHints,
  resolveOllamaProfile,
  scrub,
  stubComplete,
} from "../src/index";

const missionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

describe("model gateway", () => {
  it("scrubs secrets, meters the call, and refuses a shared profile, air gap, or exhausted budget", async () => {
    const seen: Array<{ url: string; authorization: string }> = [];
    const result = await complete(
      {
        missionId,
        profileName: "red",
        profile: { providerId: "openai", model: "gpt-5" },
        counterpart: { providerId: "anthropic", model: "claude-sonnet" },
        airGap: false,
        prompt: "confirm the lab root responds",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        fetch: async (url, init) => {
          seen.push({ url, authorization: init.headers.authorization });
          return { status: 200, text: JSON.stringify({ choices: [{ message: { content: "ok sk-live-secret-value" } }] }) };
        },
      },
    );
    expect(result.text).toBe("ok [redacted]");
    expect(result.mode).toBe("live");
    expect(result.text).not.toContain("sk-live");
    expect(result.meter).toMatchObject({ missionId, profile: "red", providerId: "openai", model: "gpt-5" });
    expect(JSON.stringify(result.meter)).not.toContain("sk-");
    expect(seen[0]?.authorization).toBe("Bearer __OPENAI_KEY__");
    expect(seen[0]?.url).toContain("api.openai.com");
    await expect(
      complete(
        {
          missionId,
          profileName: "red",
          profile: { providerId: "openai", model: "gpt-5" },
          counterpart: { providerId: "openai", model: "gpt-5" },
          airGap: false,
          prompt: "x",
          maxModelUsd: 1,
          spentUsd: 0,
        },
        { fetch: async () => ({ status: 200, text: "{}" }) },
      ),
    ).rejects.toBeInstanceOf(GatewayError);
    await expect(
      complete(
        {
          missionId,
          profileName: "red",
          profile: { providerId: "openai", model: "gpt-5" },
          airGap: true,
          prompt: "x",
          maxModelUsd: 1,
          spentUsd: 0,
        },
        { fetch: async () => ({ status: 200, text: "{}" }) },
      ),
    ).rejects.toMatchObject({ code: "AIR_GAP" });
    await expect(
      complete(
        {
          missionId,
          profileName: "validator",
          profile: { providerId: "anthropic", model: "claude-sonnet" },
          airGap: false,
          prompt: "x",
          maxModelUsd: 0.001,
          spentUsd: 0,
        },
        { fetch: async () => ({ status: 200, text: "{}" }) },
      ),
    ).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect(scrub("{{ANTHROPIC_KEY}}")).toBe("[redacted]");
    await expect(
      complete(
        {
          missionId,
          profileName: "blue",
          profile: { providerId: "openai", model: "gpt-5" },
          counterpart: { providerId: "openai", model: "gpt-5" },
          airGap: false,
          prompt: "x",
          maxModelUsd: 1,
          spentUsd: 0,
        },
        { fetch: async () => ({ status: 200, text: "{}" }) },
      ),
    ).rejects.toMatchObject({ code: "PROFILE_COLLISION" });
  });

  it("shapes Ollama and OpenAI-compatible adapters and stubs without paid keys", async () => {
    expect(hostedKeyEnv("openai")).toBe("OPENAI_API_KEY");
    expect(adapterRequest({ providerId: "ollama", model: "smollm2:135m" }, "ping").url).toContain("11434/v1/chat/completions");
    expect(adapterRequest({ providerId: "groq", model: "llama" }, "ping").url).toContain("api.groq.com");
    const bedrock = adapterRequest({ providerId: "bedrock", model: "anthropic.claude-3-haiku-20240307-v1:0" }, "ping");
    expect(bedrock.url).toContain("bedrock-runtime.us-east-1.amazonaws.com/model/");
    expect(bedrock.headers.authorization).toBe("Bearer __BEDROCK_KEY__");
    expect(bedrock.body).not.toMatch(/sk-|playbook/i);
    expect(JSON.parse(bedrock.body).messages[0].content).toBe("ping");
    const vertex = adapterRequest(
      { providerId: "vertex", model: "gemini-1.5-flash" },
      "ping",
      "http://127.0.0.1:11434/v1",
      undefined,
      { env: { VERTEX_LOCATION: "europe-west1", VERTEX_PROJECT: "lab-project" } },
    );
    expect(vertex.url).toContain("europe-west1-aiplatform.googleapis.com");
    expect(vertex.headers.authorization).toBe("Bearer __VERTEX_KEY__");
    const bedrockStub = await complete(
      {
        missionId,
        profileName: "red",
        profile: { providerId: "bedrock", model: "anthropic.claude-3-haiku-20240307-v1:0" },
        airGap: false,
        prompt: "lab",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      { preferStub: true, fetch: async () => ({ status: 200, text: "{}" }) },
    );
    expect(bedrockStub.mode).toBe("stub");
    expect(bedrockStub.text).toContain("bedrock");
    await expect(
      complete(
        {
          missionId,
          profileName: "validator",
          profile: { providerId: "vertex", model: "gemini-1.5-flash" },
          airGap: true,
          prompt: "x",
          maxModelUsd: 1,
          spentUsd: 0,
        },
        { fetch: async () => ({ status: 200, text: "{}" }) },
      ),
    ).rejects.toMatchObject({ code: "AIR_GAP" });
    const liveBedrock = await complete(
      {
        missionId,
        profileName: "blue",
        profile: { providerId: "bedrock", model: "anthropic.claude-3-haiku-20240307-v1:0" },
        airGap: false,
        prompt: "say ok",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        fetch: async (url, init) => {
          expect(url).toContain("bedrock-runtime");
          expect(init.headers.authorization).toContain("__BEDROCK_KEY__");
          return {
            status: 200,
            text: JSON.stringify({ content: [{ text: "ok sk-live-secret-value" }] }),
          };
        },
      },
    );
    expect(liveBedrock).toMatchObject({ text: "ok [redacted]", mode: "live", meter: { providerId: "bedrock" } });
    const stub = stubComplete({
      missionId,
      profileName: "red",
      profile: { providerId: "openai", model: "gpt-5" },
      airGap: false,
      prompt: "lab",
      maxModelUsd: 1,
      spentUsd: 0,
    });
    expect(stub.mode).toBe("stub");
    expect(stub.meter.usd).toBe(0);
    expect(stub.text).toContain("lab-observation-ok");
    const liveOllama = await complete(
      {
        missionId,
        profileName: "validator",
        profile: { providerId: "ollama", model: "smollm2:135m" },
        airGap: true,
        prompt: "say ok",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        compatibleBase: "http://127.0.0.1:11434/v1",
        fetch: async () => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content: "ok" } }] }) }),
      },
    );
    expect(liveOllama).toMatchObject({ text: "ok", mode: "live", meter: { usd: 0, providerId: "ollama" } });
    const fallback = await completeWithOllamaFallback(
      {
        missionId,
        profileName: "red",
        profile: { providerId: "ollama", model: "missing" },
        airGap: true,
        prompt: "x",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      { ollamaModels: [], fetch: async () => ({ status: 500, text: "down" }) },
    );
    expect(fallback.mode).toBe("stub");
    const hostedStub = await completeWithOllamaFallback(
      {
        missionId,
        profileName: "blue",
        profile: { providerId: "openai", model: "gpt-5" },
        airGap: false,
        prompt: "x",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      { env: {}, fetch: async () => ({ status: 200, text: "{}" }) },
    );
    expect(hostedStub.mode).toBe("stub");
    const hostedLive = await completeWithOllamaFallback(
      {
        missionId,
        profileName: "blue",
        profile: { providerId: "openai", model: "gpt-5" },
        airGap: false,
        prompt: "x",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        env: { OPENAI_API_KEY: "sk-test-not-a-real-secret" },
        fetch: async (_url, init) => {
          expect(init.headers.authorization).toContain("sk-test-not-a-real-secret");
          expect(init.headers.authorization).not.toContain("__OPENAI_KEY__");
          return { status: 200, text: JSON.stringify({ choices: [{ message: { content: "live-ok" } }] }) };
        },
      },
    );
    expect(hostedLive).toMatchObject({ text: "live-ok", mode: "live", meter: { providerId: "openai" } });
  });

  it("reports configured hosted providers by env name without echoing secrets", () => {
    expect(hostedKeyEnv("openai")).toBe("OPENAI_API_KEY");
    expect(hostedKeyEnv("cursor")).toBe("CURSOR_API_KEY");
    expect(hostedKeyEnv("openai-compatible")).toBe("OPENAI_COMPATIBLE_KEY");
    expect(configuredHostedProviders({})).toEqual([]);
    expect(configuredHostedProviders({ OPENAI_API_KEY: "sk-test", GEMINI_API_KEY: "x", ANTHROPIC_API_KEY: "" })).toEqual([
      "openai",
      "gemini",
    ]);
  });

  it("honours operator slot hints and otherwise falls back to the first installed tag", () => {
    const available = ["alpha:1b", "beta:2b", "gamma:3b"];
    expect(resolveOllamaModel("missing", available, "red")).toMatchObject({ model: "alpha:1b", resolvedFrom: "missing" });
    const prior = process.env.AIDVERSARY_MODEL_HINTS_RED;
    process.env.AIDVERSARY_MODEL_HINTS_RED = "nope, beta";
    try {
      expect(slotModelHints("red")).toEqual(["nope", "beta"]);
      expect(resolveOllamaModel("missing", available, "red").model).toBe("beta:2b");
    } finally {
      if (prior === undefined) delete process.env.AIDVERSARY_MODEL_HINTS_RED;
      else process.env.AIDVERSARY_MODEL_HINTS_RED = prior;
    }
    expect(resolveOllamaModel(undefined, [], "red")).toMatchObject({ model: "", available: false });
  });

  it("resolves missing Ollama tags onto installed models", () => {
    const available = ["smollm2:135m", "smollm2-fix:135m"];
    expect(resolveOllamaModel("llama", available, "red")).toMatchObject({
      model: "smollm2:135m",
      resolvedFrom: "llama",
      available: true,
    });
    expect(resolveOllamaModel("smollm2:135m", available, "red").resolvedFrom).toBeNull();
    const validator = resolveOllamaProfile({ providerId: "ollama", model: "llama" }, available, "validator", "smollm2:135m");
    expect(validator.profile).toEqual({ providerId: "ollama", model: "smollm2-fix:135m" });
    const hosted = resolveOllamaProfile({ providerId: "openai", model: "gpt-5" }, available, "red");
    expect(hosted.profile.providerId).toBe("ollama");
    expect(hosted.profile.model).toBe("smollm2:135m");
  });

  it("distinguishes tag resolution from real model substitution", () => {
    expect(isModelSubstitution(null, "a:1")).toBe(false);
    expect(isModelSubstitution("a", "a:latest")).toBe(false);
    expect(isModelSubstitution("a:1", "a:1")).toBe(false);
    expect(isModelSubstitution("a:2", "a:1")).toBe(true);
    expect(isModelSubstitution("missing", "other:1")).toBe(true);
    expect(isModelSubstitution("openai/gpt", "local:1")).toBe(true);
  });
});
