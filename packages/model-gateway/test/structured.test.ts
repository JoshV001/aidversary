import { describe, expect, it, vi } from "vitest";
import {
  complete, completeWithOllamaFallback, resolveOllamaProfile, type GatewayCall, type GatewayTool,
} from "../src/index";

const profile = { providerId: "ollama", model: "fixture-model:1" };
const request: GatewayCall = {
  missionId: "test",
  profileName: "validator",
  profile,
  airGap: true,
  prompt: "Describe the saved fixture.",
  maxModelUsd: 1,
  spentUsd: 0,
};
const tool: GatewayTool = {
  name: "lookup_fixture",
  description: "Read a saved fixture",
  parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
};
const options: NonNullable<GatewayCall["options"]> = {
  tools: [tool],
  toolChoice: { name: tool.name },
  responseSchema: {
    name: "findings",
    schema: { type: "object", properties: { result: { type: "string" } }, required: ["result"], additionalProperties: false },
    strict: true,
  },
  maxOutputTokens: 512,
  temperature: 0,
};
const wireCall = (id: string, args: unknown, name = tool.name) => ({
  type: "function", id, function: { name, arguments: args },
});
const upstream = (message: Record<string, unknown>, finish_reason?: string) => ({
  status: 200, text: JSON.stringify({ choices: [{ message, finish_reason }], usage: { prompt_tokens: 17, completion_tokens: 9 } }),
});

describe("typed completions", () => {
  it("uses the same tool and response contract for Ollama and hosted OpenAI-style APIs", async () => {
    for (const [providerId, url] of [
      ["ollama", "http://127.0.0.1:11434/v1/chat/completions"],
      ["openai-compatible", "http://127.0.0.1:11434/v1/chat/completions"],
      ["mistral", "https://api.mistral.ai/v1/chat/completions"],
    ]) {
      const result = await complete({ ...request, airGap: false, profile: { ...profile, providerId }, options }, {
        fetch: async (actual, init) => {
          expect(actual).toBe(url);
          expect(JSON.parse(init.body)).toEqual({
            model: profile.model, messages: [{ role: "user", content: request.prompt }], max_tokens: 512, temperature: 0,
            tools: [{ type: "function", function: tool }],
            tool_choice: { type: "function", function: { name: tool.name } },
            response_format: { type: "json_schema", json_schema: options.responseSchema },
          });
          return upstream({ content: '{"result":"ok"}', tool_calls: [wireCall("call1", '{"id":"one"}')] });
        },
      });
      expect(result).toMatchObject({
        text: '{"result":"ok"}',
        toolCalls: [{ valid: true, id: "call1", name: tool.name, arguments: { id: "one" } }],
        structuredOutput: { valid: true, value: { result: "ok" } },
        meter: { inputTokens: 17, outputTokens: 9 },
      });
    }
  });

  it("keeps typed failures distinct and does not return their raw arguments", async () => {
    const fetch = async () => upstream({
      content: "not JSON",
      tool_calls: [
        wireCall("c1", '{"id":"secret","unexpected":true}'),
        wireCall("c2", '{"id":42}'),
        wireCall("c3", "{"),
        wireCall("c4", '{"id":"one"}', "not_offered"),
        wireCall("duplicate", '{"id":"one"}'),
        wireCall("duplicate", '{"id":"two"}'),
        wireCall("", '{"id":"one"}'),
        wireCall("c5", '{"id":"sk-sensitive-string"}'),
      ],
    });
    const result = await complete({ ...request, options }, { fetch });
    expect(result.toolCalls?.map((row) => row.valid ? row.arguments : row.reason)).toEqual([
      "schema_mismatch", "schema_mismatch", "invalid_json", "unknown_tool", "duplicate_id", "duplicate_id", "malformed_call", "redacted_arguments",
    ]);
    expect(result.structuredOutput).toEqual({ valid: false, reason: "invalid_json" });
    expect(JSON.stringify(result)).not.toContain("sk-sensitive-string");
    expect(JSON.stringify(result)).not.toContain("unexpected");
  });

  it("allows tool-only responses without treating them as structured results", async () => {
    const message = { content: null, tool_calls: [wireCall("c1", '{"id":"one"}')] };
    const result = await complete({ ...request, options }, { fetch: async () => upstream(message, "tool_calls") });
    expect(result).toMatchObject({ text: "", toolCalls: [{ valid: true }], structuredOutput: { valid: false, reason: "missing_output" } });
    const stopped = await complete({ ...request, options }, { fetch: async () => upstream({ content: '{"result":"ok"}' }, "length") });
    expect(stopped.structuredOutput).toEqual({ valid: false, reason: "incomplete_output" });
    const malformed = await complete({ ...request, options }, { fetch: async () => upstream({ content: '{"result":5}' }) });
    expect(malformed.structuredOutput).toEqual({ valid: false, reason: "schema_mismatch" });
  });

  it("validates request schemas locally and does not downgrade typed requests to text", async () => {
    const fetch = vi.fn(async () => ({ status: 200, text: "{}" }));
    await expect(complete({ ...request, options: { tools: [tool, tool] } }, { fetch })).rejects.toMatchObject({ code: "INVALID_COMPLETION_OPTIONS" });
    await expect(complete({ ...request, options: { tools: [tool], toolChoice: { name: "missing" } } }, { fetch })).rejects.toMatchObject({ code: "INVALID_COMPLETION_OPTIONS" });
    await expect(complete({ ...request, options: { responseSchema: { name: "unsafe_ref", schema: { $ref: "https://example.test/schema" } } } }, { fetch }))
      .rejects.toMatchObject({ code: "INVALID_COMPLETION_OPTIONS" });
    const anthropic = await complete(
      { ...request, airGap: false, profile: { providerId: "anthropic", model: "test" }, options },
      {
        fetch: async (_url, init) => {
          expect(JSON.parse(init.body).tools[0].name).toBe(tool.name);
          return {
            status: 200,
            text: JSON.stringify({
              content: [{ type: "tool_use", id: "c1", name: tool.name, input: { id: "one" } }, { type: "text", text: '{"result":"ok"}' }],
              stop_reason: "end_turn",
              usage: { input_tokens: 3, output_tokens: 2 },
            }),
          };
        },
      },
    );
    expect(anthropic).toMatchObject({ text: '{"result":"ok"}', mode: "live", toolCalls: [{ valid: true, name: tool.name }] });
    await expect(complete({ ...request, options }, { fetch, preferStub: true })).rejects.toMatchObject({ code: "PROVIDER_UNCONFIGURED" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(complete({ ...request, options }, { fetch })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    await expect(completeWithOllamaFallback({ ...request, options }, {
      fetch: async () => ({ status: 400, text: "unsupported" }), ollamaModels: ["other:latest"],
    })).rejects.toMatchObject({ code: "UPSTREAM", status: 400 });
  });
});

describe("strict profile resolution", () => {
  const available = ["fixture-model:1", "fixture-model:latest", "alternative:1"];
  it("requires a configured, installed profile and recognizes only the implicit latest tag", () => {
    expect(resolveOllamaProfile(profile, available, "validator", undefined, "strict")).toMatchObject({ profile, available: true });
    expect(resolveOllamaProfile({ ...profile, model: "fixture-model" }, available, "validator", undefined, "strict"))
      .toMatchObject({ profile: { model: "fixture-model:latest" }, available: true });
    expect(resolveOllamaProfile({ ...profile, model: "fixture-model" }, ["fixture-model:1"], "validator", undefined, "strict"))
      .toMatchObject({ available: false });
    expect(resolveOllamaProfile(undefined, available, "validator", undefined, "strict")).toMatchObject({ available: false });
    expect(resolveOllamaProfile({ ...profile, providerId: "openai" }, available, "validator", undefined, "strict"))
      .toMatchObject({ available: false });
    expect(resolveOllamaProfile(profile, available, "validator", profile.model, "strict")).toMatchObject({ available: false });
  });

  it("rejects a missing pin before sending and never stubs on upstream failure", async () => {
    const fetch = vi.fn(async (_url: string, _init: { body: string }) => ({ status: 404, text: "missing" }));
    const deps = { modelResolution: "strict" as const, ollamaModels: available, fetch };
    await expect(completeWithOllamaFallback({ ...request, profile: { ...profile, model: "not-installed" } }, deps))
      .rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
    await expect(completeWithOllamaFallback({ ...request, counterpart: { ...profile, providerId: "openai-compatible" } }, deps))
      .rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(completeWithOllamaFallback(request, deps)).rejects.toMatchObject({ code: "UPSTREAM", status: 404 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0]?.[1]?.body ?? "{}").model).toBe(profile.model);
  });
});
