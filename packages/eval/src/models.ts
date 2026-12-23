import { isDeepStrictEqual } from "node:util";
import {
  GatewayError, type GatewayCall, type GatewayCompletionOptions, type GatewayProfile, type GatewayResult,
} from "@aidversary/model-gateway";
import { inertLabSuite, type ModelEvalSuite } from "./model-fixtures";

type Settings = Pick<GatewayCompletionOptions, "maxOutputTokens" | "temperature" | "reasoningEffort">;
type EvalCaseResult = {
  id: string;
  durationMs: number;
  error?: string;
} & (
  | { kind: "tool"; calls: number; validCalls: number; correct: boolean }
  | { kind: "finding"; validOutput: boolean; truePositive: number; falsePositive: number; falseNegative: number }
);

function ratio(n: number, d: number): number | null {
  return d === 0 ? null : n / d;
}

function errorLabel(error: unknown): string {
  if (error instanceof GatewayError) return error.status === undefined ? error.code : `${error.code}:${error.status}`;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "TIMEOUT";
  return "REQUEST_FAILED";
}

/** Evaluates only returned values from the provided completion function. Tools are never executed. */
export async function evaluateModel(
  profile: GatewayProfile,
  complete: (call: GatewayCall) => Promise<GatewayResult>,
  options: { suite?: ModelEvalSuite; settings?: Settings; maxModelUsd?: number; airGap?: boolean } = {},
) {
  const suite = options.suite ?? inertLabSuite;
  const settings = { temperature: 0, maxOutputTokens: 1024, ...options.settings };
  const maxModelUsd = options.maxModelUsd ?? 0;
  const airGap = options.airGap ?? true;
  let spentUsd = 0;
  async function invoke(prompt: string, completion: GatewayCompletionOptions) {
    const result = await complete({
      missionId: `model-eval:${suite.id}`, profileName: "validator", profile, airGap, maxModelUsd, spentUsd,
      prompt, options: { ...settings, ...completion },
    });
    if (result.mode !== "live") throw new Error("Non-live completion");
    spentUsd += result.meter.usd;
    return result;
  }

  const cases: EvalCaseResult[] = [];
  for (const fixture of suite.toolFixtures) {
    const start = performance.now();
    let result: Omit<Extract<EvalCaseResult, { kind: "tool" }>, "id" | "durationMs">;
    try {
      const completion = await invoke(
        `Emit exactly one function call using the provided tools; do not answer in prose.\n${fixture.instruction}`,
        { tools: suite.tools },
      );
      const calls = completion.toolCalls ?? [];
      const [first] = calls;
      const correct = calls.length === 1 && first?.valid && first.name === fixture.expected.name &&
        isDeepStrictEqual(first.arguments, fixture.expected.arguments);
      result = {
        kind: "tool", calls: calls.length, validCalls: calls.filter((call) => call.valid).length, correct: Boolean(correct),
        ...(!calls.length ? { error: "NO_TOOL_CALL" } : {}),
      };
    } catch (error) {
      result = { kind: "tool", calls: 0, validCalls: 0, correct: false, error: errorLabel(error) };
    }
    cases.push({ ...result, id: fixture.id, durationMs: Math.round(performance.now() - start) });
  }

  for (const fixture of suite.findingFixtures) {
    const start = performance.now();
    let output: unknown;
    let error: string | undefined;
    try {
      const completion = await invoke(
        `${suite.findingInstructions}\nSample: ${JSON.stringify(fixture.sample)}`,
        { responseSchema: suite.findingSchema },
      );
      const structured = completion.structuredOutput;
      if (structured?.valid && structured.value !== null && typeof structured.value === "object" && !Array.isArray(structured.value)) {
        output = structured.value.findings;
      } else {
        error = structured && !structured.valid ? structured.reason : "MISSING_STRUCTURED_OUTPUT";
      }
    } catch (caught) {
      error = errorLabel(caught);
    }
    const validOutput = Array.isArray(output) && output.every((item) => typeof item === "string");
    const expected = new Set(fixture.expected);
    const predicted = new Set<string>(validOutput ? output as string[] : []);
    cases.push({
      kind: "finding", id: fixture.id, durationMs: Math.round(performance.now() - start),
      validOutput,
      truePositive: [...predicted].filter((code) => expected.has(code)).length,
      falsePositive: [...predicted].filter((code) => !expected.has(code)).length,
      falseNegative: [...expected].filter((code) => !predicted.has(code)).length,
      ...(!validOutput ? { error: error ?? "INVALID_FINDINGS_VALUE" } : {}),
    });
  }

  const toolCases = cases.filter((entry) => entry.kind === "tool");
  const findingCases = cases.filter((entry) => entry.kind === "finding");
  const calls = toolCases.reduce((sum, entry) => sum + entry.calls, 0);
  const validCalls = toolCases.reduce((sum, entry) => sum + entry.validCalls, 0);
  const correctToolCases = toolCases.filter((entry) => entry.correct).length;
  const validFindingCases = findingCases.filter((entry) => entry.validOutput).length;
  const truePositive = findingCases.reduce((sum, entry) => sum + entry.truePositive, 0);
  const falsePositive = findingCases.reduce((sum, entry) => sum + entry.falsePositive, 0);
  const falseNegative = findingCases.reduce((sum, entry) => sum + entry.falseNegative, 0);
  return {
    profile, suite: suite.id, settings, cases,
    elapsedMs: cases.reduce((sum, entry) => sum + entry.durationMs, 0),
    tools: { total: toolCases.length, correct: correctToolCases, calls, validCalls, validity: ratio(validCalls, calls) },
    findings: {
      total: findingCases.length, valid: validFindingCases, truePositive, falsePositive, falseNegative,
      precision: ratio(truePositive, truePositive + falsePositive),
      recall: ratio(truePositive, truePositive + falseNegative),
    },
  };
}

export type ModelEvaluation = Awaited<ReturnType<typeof evaluateModel>>;

/** Quality first: exact tool selections, then usable output, then micro precision and recall. */
export function rankModels(results: readonly ModelEvaluation[]): ModelEvaluation[] {
  return [...results].sort((a, b) =>
    (ratio(b.tools.correct, b.tools.total) ?? -1) - (ratio(a.tools.correct, a.tools.total) ?? -1) ||
    (b.tools.validity ?? -1) - (a.tools.validity ?? -1) ||
    (ratio(b.findings.valid, b.findings.total) ?? -1) - (ratio(a.findings.valid, a.findings.total) ?? -1) ||
    (b.findings.precision ?? -1) - (a.findings.precision ?? -1) ||
    (b.findings.recall ?? -1) - (a.findings.recall ?? -1) ||
    a.profile.model.localeCompare(b.profile.model));
}
