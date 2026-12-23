import {
  interpolate,
  providerSpec,
  requestBaseUrl,
  resolveProject,
  resolveRegion,
  type ProviderSpec,
} from "./catalog";
import { openAiOptions, type GatewayCompletionOptions } from "./structured";

export type AdapterRequest = {
  url: string;
  placeholder: string;
  body: string;
  headers: Record<string, string>;
  protocol: ProviderSpec["protocol"];
};

function placeholderFor(spec: ProviderSpec, providerId: string): string {
  return spec.placeholder ?? `__${providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_KEY__`;
}

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

function authHeaders(spec: ProviderSpec, placeholder: string): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(spec.extraHeaders ?? {}) };
  if (spec.auth === "bearer") headers.authorization = `Bearer ${placeholder}`;
  if (spec.auth === "x-api-key") {
    headers["x-api-key"] = placeholder;
    headers.authorization = `Bearer ${placeholder}`;
  }
  if (spec.auth === "x-goog-api-key") headers["x-goog-api-key"] = placeholder;
  return headers;
}

function anthropicTools(options?: GatewayCompletionOptions): Record<string, unknown> {
  const tools = options?.tools?.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  }));
  const choice = options?.toolChoice;
  return {
    ...(tools?.length ? { tools } : {}),
    ...(choice
      ? {
          tool_choice:
            choice === "auto" ? { type: "auto" }
            : choice === "none" ? { type: "none" }
            : choice === "required" ? { type: "any" }
            : { type: "tool", name: choice.name },
        }
      : {}),
  };
}

function geminiTools(options?: GatewayCompletionOptions): Record<string, unknown> {
  const tools = options?.tools?.length
    ? [{ functionDeclarations: options.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })) }]
    : undefined;
  const choice = options?.toolChoice;
  return {
    ...(tools ? { tools } : {}),
    ...(choice
      ? {
          toolConfig: {
            functionCallingConfig:
              choice === "none" ? { mode: "NONE" }
              : choice === "required" || typeof choice === "object" ? { mode: "ANY", allowedFunctionNames: typeof choice === "object" ? [choice.name] : undefined }
              : { mode: "AUTO" },
          },
        }
      : {}),
  };
}

function generationConfig(spec: ProviderSpec, options?: GatewayCompletionOptions): Record<string, unknown> {
  const maxOutputTokens = options?.maxOutputTokens ?? spec.defaultMaxOutputTokens;
  return {
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options?.responseSchema ? { responseMimeType: "application/json", responseSchema: options.responseSchema.schema } : {}),
  };
}

export function buildAdapterRequest(
  profile: { providerId: string; model: string },
  prompt: string,
  options: GatewayCompletionOptions | undefined,
  ctx: {
    catalog: Record<string, ProviderSpec>;
    env?: NodeJS.ProcessEnv;
    compatibleBase?: string;
  },
): AdapterRequest {
  const spec = providerSpec(profile.providerId, ctx.catalog);
  if (!spec) throw Object.assign(new Error("PROVIDER_UNCONFIGURED"), { code: "PROVIDER_UNCONFIGURED" });
  if (spec.protocol === "claude-cli") {
    throw Object.assign(new Error("PROVIDER_UNCONFIGURED"), { code: "PROVIDER_UNCONFIGURED" });
  }
  const env = ctx.env ?? process.env;
  const placeholder = placeholderFor(spec, profile.providerId);
  const headers = authHeaders(spec, placeholder);
  const maxTokens = options?.maxOutputTokens ?? spec.defaultMaxOutputTokens ?? 256;

  if (spec.protocol === "anthropic-messages") {
    const base = requestBaseUrl(spec, ctx.compatibleBase);
    if (!base || !spec.chatPath) throw Object.assign(new Error("PROVIDER_UNCONFIGURED"), { code: "PROVIDER_UNCONFIGURED" });
    return {
      url: joinUrl(base, spec.chatPath),
      placeholder,
      protocol: spec.protocol,
      headers,
      body: JSON.stringify({
        model: profile.model,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: prompt }],
        ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...anthropicTools(options),
      }),
    };
  }

  if (spec.protocol === "gemini-generate") {
    const base = requestBaseUrl(spec, ctx.compatibleBase);
    if (!base || !spec.chatPath) throw Object.assign(new Error("PROVIDER_UNCONFIGURED"), { code: "PROVIDER_UNCONFIGURED" });
    return {
      url: joinUrl(base, interpolate(spec.chatPath, { model: encodeURIComponent(profile.model) })),
      placeholder,
      protocol: spec.protocol,
      headers,
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: generationConfig(spec, options),
        ...geminiTools(options),
      }),
    };
  }

  if (spec.protocol === "bedrock-invoke") {
    const region = resolveRegion(spec, undefined, env);
    if (!region || !spec.baseUrlTemplate || !spec.chatPath) {
      throw Object.assign(new Error("PROVIDER_UNCONFIGURED"), { code: "PROVIDER_UNCONFIGURED" });
    }
    const model = encodeURIComponent(profile.model);
    return {
      url: `${interpolate(spec.baseUrlTemplate, { region }).replace(/\/$/, "")}${interpolate(spec.chatPath, { model })}`,
      placeholder,
      protocol: spec.protocol,
      headers: { ...headers, "x-amz-bedrock-key": placeholder },
      body: JSON.stringify({
        anthropic_version: spec.anthropicVersion,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: prompt }],
      }),
    };
  }

  if (spec.protocol === "vertex-generate") {
    const location = resolveRegion(spec, undefined, env);
    const project = resolveProject(spec, env);
    if (!location || !project || !spec.baseUrlTemplate || !spec.chatPath) {
      throw Object.assign(new Error("PROVIDER_UNCONFIGURED"), { code: "PROVIDER_UNCONFIGURED" });
    }
    const model = encodeURIComponent(profile.model);
    return {
      url: `${interpolate(spec.baseUrlTemplate, { location }).replace(/\/$/, "")}${interpolate(spec.chatPath, { project, location, model })}`,
      placeholder,
      protocol: spec.protocol,
      headers,
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: generationConfig(spec, options),
      }),
    };
  }

  const base = requestBaseUrl(spec, ctx.compatibleBase);
  if (!base || !spec.chatPath) throw Object.assign(new Error("PROVIDER_UNCONFIGURED"), { code: "PROVIDER_UNCONFIGURED" });
  return {
    url: joinUrl(base, spec.chatPath),
    placeholder,
    protocol: spec.protocol,
    headers,
    body: JSON.stringify({
      model: profile.model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxTokens,
      ...openAiOptions(options),
    }),
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

/** Normalize native provider payloads into an OpenAI chat-completions shape for local validators. */
export function normalizeProviderResponse(protocol: ProviderSpec["protocol"], raw: string): string {
  if (protocol === "openai-chat" || protocol === "claude-cli") {
    if (protocol === "claude-cli") {
      return JSON.stringify({ choices: [{ message: { content: raw } }] });
    }
    return raw;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }
  const body = record(parsed);
  if (!body) return raw;

  if (protocol === "anthropic-messages" || protocol === "bedrock-invoke") {
    const content = Array.isArray(body.content) ? body.content : [];
    const texts: string[] = [];
    const toolCalls: Array<Record<string, unknown>> = [];
    for (const part of content) {
      const row = record(part);
      if (!row) continue;
      if (typeof row.text === "string" && (row.type === "text" || row.type === undefined)) texts.push(row.text);
      if (row.type === "tool_use") {
        toolCalls.push({
          type: "function",
          id: typeof row.id === "string" ? row.id : "",
          function: { name: row.name, arguments: JSON.stringify(row.input ?? {}) },
        });
      }
    }
    const usage = record(body.usage);
    return JSON.stringify({
      choices: [{
        message: { content: texts.join(""), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
        finish_reason: body.stop_reason === "max_tokens" ? "length" : "stop",
      }],
      usage: {
        prompt_tokens: usage?.input_tokens,
        completion_tokens: usage?.output_tokens,
      },
    });
  }

  if (protocol === "gemini-generate" || protocol === "vertex-generate") {
    const candidate = record(Array.isArray(body.candidates) ? body.candidates[0] : undefined);
    const content = record(candidate?.content);
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const texts: string[] = [];
    const toolCalls: Array<Record<string, unknown>> = [];
    let index = 0;
    for (const part of parts) {
      const row = record(part);
      if (!row) continue;
      if (typeof row.text === "string") texts.push(row.text);
      const call = record(row.functionCall);
      if (call) {
        index += 1;
        toolCalls.push({
          type: "function",
          id: typeof call.id === "string" ? call.id : `gemini-call-${index}`,
          function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
        });
      }
    }
    const usage = record(body.usageMetadata);
    return JSON.stringify({
      choices: [{
        message: { content: texts.join(""), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
        finish_reason: candidate?.finishReason === "MAX_TOKENS" ? "length" : "stop",
      }],
      usage: {
        prompt_tokens: usage?.promptTokenCount,
        completion_tokens: usage?.candidatesTokenCount,
      },
    });
  }

  return raw;
}

export function extractPlainText(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as {
      choices?: Array<{ message?: { content?: string } }>;
      content?: Array<{ text?: string }>;
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return parsed.choices?.[0]?.message?.content ?? parsed.content?.[0]?.text ?? parsed.candidates?.[0]?.content?.parts?.[0]?.text ?? raw;
  } catch {
    return raw;
  }
}
