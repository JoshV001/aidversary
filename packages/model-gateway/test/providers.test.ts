import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { adapterRequest, complete, completeWithOllamaFallback, loadProviderCatalog } from "../src/index";

const missionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

describe("configurable hosted providers", () => {
  it("honours a catalog base URL override instead of a baked-in host", async () => {
    const catalog = loadProviderCatalog({
      AIDVERSARY_PROVIDER_CATALOG_JSON: JSON.stringify({
        openai: {
          protocol: "openai-chat",
          hosted: true,
          missionForm: true,
          requiresKey: true,
          keyEnv: "OPENAI_API_KEY",
          placeholder: "__OPENAI_KEY__",
          baseUrl: "https://llm.example.test/v1",
          chatPath: "/chat/completions",
          modelsPath: "/models",
          auth: "bearer",
        },
      }),
    });
    const request = adapterRequest({ providerId: "openai", model: "lab-model" }, "ping", undefined, undefined, { catalog });
    expect(request.url).toBe("https://llm.example.test/v1/chat/completions");
    expect(request.url).not.toContain("api.openai.com");
  });

  it("sends Anthropic and Gemini requests and reads native text", async () => {
    const anthropic = adapterRequest({ providerId: "anthropic", model: "claude-lab" }, "ping");
    expect(anthropic.url).toContain("/v1/messages");
    expect(anthropic.headers["x-api-key"]).toBe("__ANTHROPIC_KEY__");
    const gemini = adapterRequest({ providerId: "google", model: "gemini-lab" }, "ping");
    expect(gemini.url).toContain(":generateContent");
    expect(gemini.url).not.toContain("key=");
    expect(gemini.headers["x-goog-api-key"]).toBe("__GOOGLE_KEY__");

    const anthropicLive = await complete(
      {
        missionId,
        profileName: "red",
        profile: { providerId: "anthropic", model: "claude-lab" },
        airGap: false,
        prompt: "ping",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        fetch: async () => ({
          status: 200,
          text: JSON.stringify({ content: [{ type: "text", text: "claude-ok" }] }),
        }),
      },
    );
    expect(anthropicLive).toMatchObject({ text: "claude-ok", mode: "live" });

    const geminiLive = await complete(
      {
        missionId,
        profileName: "validator",
        profile: { providerId: "gemini", model: "gemini-lab" },
        counterpart: { providerId: "openai", model: "other" },
        airGap: false,
        prompt: "ping",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        fetch: async () => ({
          status: 200,
          text: JSON.stringify({ candidates: [{ content: { parts: [{ text: "gemini-ok" }] } }] }),
        }),
      },
    );
    expect(geminiLive).toMatchObject({ text: "gemini-ok", mode: "live" });
  });

  it("runs a configured Claude Code CLI binary and never echoes secrets", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aidversary-claude-"));
    const bin = join(dir, "claude-fake");
    writeFileSync(bin, "#!/bin/sh\nread prompt\necho cli-ok\n");
    chmodSync(bin, 0o755);
    const result = await completeWithOllamaFallback(
      {
        missionId,
        profileName: "red",
        profile: { providerId: "claude-code", model: "cli-default" },
        airGap: false,
        prompt: "ping",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        env: { AIDVERSARY_CLAUDE_CODE_BIN: bin, PATH: dir },
        fetch: async () => {
          throw new Error("cli provider must not HTTP fetch");
        },
      },
    );
    expect(result).toMatchObject({ text: "cli-ok", mode: "live", meter: { providerId: "claude-code" } });
    expect(JSON.stringify(result)).not.toMatch(/sk-/);
  });

  it("keeps hosted provider hosts when a local compatible base is also configured", async () => {
    const seen: string[] = [];
    const openai = adapterRequest(
      { providerId: "openai", model: "lab-model" },
      "ping",
      "http://127.0.0.1:11434/v1",
    );
    expect(openai.url).toContain("/chat/completions");
    expect(openai.url).not.toContain("11434");

    const anthropic = adapterRequest(
      { providerId: "anthropic", model: "claude-lab" },
      "ping",
      "http://127.0.0.1:11434/v1",
    );
    expect(anthropic.url).toContain("/v1/messages");
    expect(anthropic.url).not.toContain("11434");

    const gemini = adapterRequest(
      { providerId: "google", model: "gemini-lab" },
      "ping",
      "http://127.0.0.1:11434/v1",
    );
    expect(gemini.url).toContain(":generateContent");
    expect(gemini.url).not.toContain("11434");

    const ollama = adapterRequest(
      { providerId: "ollama", model: "smollm2:135m" },
      "ping",
      "http://ollama.example.test:11434/v1",
    );
    expect(ollama.url).toBe("http://ollama.example.test:11434/v1/chat/completions");

    const live = await completeWithOllamaFallback(
      {
        missionId,
        profileName: "blue",
        profile: { providerId: "openai", model: "lab-model" },
        airGap: false,
        prompt: "ping",
        maxModelUsd: 1,
        spentUsd: 0,
      },
      {
        env: { OPENAI_API_KEY: "sk-test-not-a-real-secret" },
        compatibleBase: "http://127.0.0.1:11434/v1",
        fetch: async (url) => {
          seen.push(url);
          return { status: 200, text: JSON.stringify({ choices: [{ message: { content: "hosted-ok" } }] }) };
        },
      },
    );
    expect(live).toMatchObject({ text: "hosted-ok", mode: "live" });
    expect(seen[0]).toContain("/chat/completions");
    expect(seen[0]).not.toContain("11434");
  });
});
