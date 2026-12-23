import { isDeepStrictEqual } from "node:util";
import Ajv, { type ValidateFunction } from "ajv";

export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };
/** JSON Schema draft-07. References must resolve locally within the document. */
export type JsonSchema = JsonObject;

export type GatewayTool = { name: string; description?: string; parameters: JsonSchema };
export type GatewayToolChoice = "auto" | "none" | "required" | { name: string };
export type GatewayResponseSchema = { name: string; schema: JsonSchema; strict?: boolean };
export type GatewayCompletionOptions = {
  tools?: readonly GatewayTool[];
  toolChoice?: GatewayToolChoice;
  responseSchema?: GatewayResponseSchema;
  maxOutputTokens?: number;
  temperature?: number;
  reasoningEffort?: "none" | "low" | "medium" | "high";
};

/** Untrusted model output. A valid call conforms to its schema; it is not authorization to execute it. */
export type GatewayToolCall =
  | { valid: true; id: string; name: string; arguments: JsonObject }
  | { valid: false; id?: string; name?: string; reason: "malformed_call" | "unknown_tool" | "unexpected_tool" | "invalid_json" | "schema_mismatch" | "duplicate_id" | "redacted_arguments" };

export type GatewayStructuredOutput =
  | { valid: true; value: JsonValue }
  | { valid: false; reason: "missing_output" | "invalid_json" | "schema_mismatch" | "incomplete_output" };

const FUNCTION_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

function record(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

export function hasStructuredFeatures(options?: GatewayCompletionOptions): boolean {
  return Boolean(options?.tools?.length || options?.toolChoice || options?.responseSchema);
}

/** Normalize wire-specific fields here, keeping the call and result types provider-neutral. */
export function openAiOptions(options?: GatewayCompletionOptions): Record<string, unknown> {
  const { tools, toolChoice, responseSchema, maxOutputTokens, temperature, reasoningEffort } = options ?? {};
  return {
    ...(maxOutputTokens !== undefined ? { max_tokens: maxOutputTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
    ...(tools?.length ? {
      tools: tools.map(({ name, description, parameters }) => ({
        type: "function",
        function: { name, description, parameters },
      })),
    } : {}),
    ...(toolChoice ? {
      tool_choice: typeof toolChoice === "string" ? toolChoice : { type: "function", function: { name: toolChoice.name } },
    } : {}),
    ...(responseSchema ? { response_format: { type: "json_schema", json_schema: responseSchema } } : {}),
  };
}

/** Compiled before sending a request. No remote schema retrieval, coercion or default insertion. */
export function compileCompletion(options: GatewayCompletionOptions) {
  const schemaValidator = new Ajv({ ownProperties: true, strict: true, strictRequired: false });
  const tools = new Map<string, ValidateFunction>();
  for (const tool of options.tools ?? []) {
    if (!FUNCTION_NAME.test(tool.name) || tools.has(tool.name) || tool.parameters.type !== "object") {
      throw new Error("Invalid or duplicate tool definition");
    }
    tools.set(tool.name, schemaValidator.compile(tool.parameters));
  }
  if ((options.toolChoice && !tools.size) ||
    (typeof options.toolChoice === "object" && !tools.has(options.toolChoice.name))) {
    throw new Error("Tool choice does not match the offered tools");
  }
  const response = options.responseSchema;
  if (response && !FUNCTION_NAME.test(response.name)) throw new Error("Invalid response schema name");
  if (options.maxOutputTokens !== undefined && (!Number.isSafeInteger(options.maxOutputTokens) || options.maxOutputTokens <= 0)) {
    throw new Error("Invalid maximum output token count");
  }
  if (options.temperature !== undefined && (!Number.isFinite(options.temperature) || options.temperature < 0 || options.temperature > 2)) {
    throw new Error("Invalid temperature");
  }
  return { tools, output: response ? schemaValidator.compile(response.schema) : undefined, toolChoice: options.toolChoice };
}

function sanitize(value: JsonValue, scrub: (value: string) => string): JsonValue {
  if (typeof value === "string") return scrub(value);
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Non-finite number");
  if (Array.isArray(value)) return value.map((item) => sanitize(item, scrub));
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).map(([key, child]) => [scrub(key), sanitize(child, scrub)] as const);
    if (new Set(entries.map(([key]) => key)).size !== entries.length) throw new Error("Duplicate scrubbed keys");
    return Object.fromEntries(entries);
  }
  return value;
}

function parseValue(text: unknown, scrub: (value: string) => string):
  | { valid: true; raw: JsonValue; value: JsonValue }
  | { valid: false; reason: "missing_output" | "invalid_json" | "schema_mismatch" } {
  if (typeof text !== "string" || !text.trim()) return { valid: false, reason: "missing_output" };
  let raw: JsonValue;
  try {
    raw = JSON.parse(text);
  } catch {
    return { valid: false, reason: "invalid_json" };
  }
  try {
    return { valid: true, raw, value: sanitize(raw, scrub) };
  } catch {
    return { valid: false, reason: "schema_mismatch" };
  }
}

export function readOpenAiCompletion(
  raw: string,
  compiled: ReturnType<typeof compileCompletion>,
  scrub: (value: string) => string,
) {
  const body = record(JSON.parse(raw));
  const choice = record(Array.isArray(body?.choices) ? body.choices[0] : undefined);
  const message = record(choice?.message);
  if (!message) throw new Error("Missing assistant message");
  const text = typeof message.content === "string" ? scrub(message.content) : "";

  const wireCalls = Array.isArray(message.tool_calls) ? message.tool_calls
    : message.tool_calls == null ? [] : [null];
  const ids = new Map<string, number>();
  for (const wireCall of wireCalls) {
    const id = record(wireCall)?.id;
    if (typeof id === "string") ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  const toolCalls = wireCalls.map((wireCall): GatewayToolCall => {
    const call = record(wireCall);
    const fn = record(call?.function);
    const id = typeof call?.id === "string" && call.id.trim() && scrub(call.id) === call.id ? call.id : undefined;
    const name = typeof fn?.name === "string" && FUNCTION_NAME.test(fn.name) && scrub(fn.name) === fn.name ? fn.name : undefined;
    if (!id || !name || call?.type !== "function" || choice?.finish_reason === "length") {
      return { valid: false, id, name, reason: "malformed_call" };
    }
    if ((ids.get(id) ?? 0) > 1) return { valid: false, id, name, reason: "duplicate_id" };
    const validator = compiled.tools.get(name);
    if (!validator) return { valid: false, id, name, reason: "unknown_tool" };
    if (compiled.toolChoice === "none" || (typeof compiled.toolChoice === "object" && compiled.toolChoice.name !== name)) {
      return { valid: false, id, name, reason: "unexpected_tool" };
    }
    const args = parseValue(fn?.arguments, scrub);
    if (!args.valid) return { valid: false, id, name, reason: args.reason === "schema_mismatch" ? args.reason : "invalid_json" };
    if (!record(args.value) || !validator(args.raw)) {
      return { valid: false, id, name, reason: "schema_mismatch" };
    }
    if (!isDeepStrictEqual(args.raw, args.value)) return { valid: false, id, name, reason: "redacted_arguments" };
    return { valid: true, id, name, arguments: args.value as JsonObject };
  });

  let structuredOutput: GatewayStructuredOutput | undefined;
  if (compiled.output) {
    const value = parseValue(message.content, scrub);
    if (choice?.finish_reason === "length") structuredOutput = { valid: false, reason: "incomplete_output" };
    else if (!value.valid) structuredOutput = value;
    else if (!compiled.output(value.raw) || !compiled.output(value.value)) structuredOutput = { valid: false, reason: "schema_mismatch" };
    else structuredOutput = { valid: true, value: value.value };
  }
  const usage = record(body?.usage);
  const tokenCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  return {
    text,
    toolCalls,
    ...(structuredOutput ? { structuredOutput } : {}),
    inputTokens: tokenCount(usage?.prompt_tokens),
    outputTokens: tokenCount(usage?.completion_tokens),
  };
}
