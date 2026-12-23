import { complete } from "@aidversary/model-gateway";
import { describe, expect, it, vi } from "vitest";
import { evaluateModel, inertLabSuite, rankModels } from "../src/index";

const profile = { providerId: "ollama", model: "fixture-model:pin" };
const reply = (message: object) => ({ status: 200, text: JSON.stringify({ choices: [{ message }] }) });

describe("inert model evaluation", () => {
  it("measures exact tool selection separately from validity and scores finding labels", async () => {
    let toolIndex = 0;
    let findingIndex = 0;
    const fetch = vi.fn(async (_url: string, init: { body: string }) => {
      const request = JSON.parse(init.body);
      expect(request.model).toBe(profile.model);
      if (request.tools) {
        const index = toolIndex++;
        const expected = inertLabSuite.toolFixtures[index].expected;
        if (index === 0) return reply({ content: "No call emitted" });
        const args = index === 1 ? { ...expected.arguments, fixture_id: "a-different-fixture" }
          : index === 2 ? { ...expected.arguments, extra_property: true } : expected.arguments;
        return reply({ tool_calls: [{ id: "c1", type: "function", function: { name: expected.name, arguments: JSON.stringify(args) } }] });
      }
      expect(request.response_format.type).toBe("json_schema");
      const index = findingIndex++;
      const expected = inertLabSuite.findingFixtures[index].expected;
      if (index === 0) return reply({ content: '{"findings":["debug-logging-enabled","missing-owner"]}' });
      if (index === 2) return reply({ content: "Not valid JSON" });
      return reply({ content: JSON.stringify({ findings: expected }) });
    });
    const result = await evaluateModel(profile, (call) => complete(call, { fetch }));
    expect(fetch).toHaveBeenCalledTimes(12);
    expect(result.profile).toEqual(profile);
    expect(result.tools).toEqual({ total: 6, correct: 3, calls: 5, validCalls: 4, validity: 0.8 });
    expect(result.findings).toEqual({
      total: 6, valid: 5, truePositive: 6, falsePositive: 1, falseNegative: 2, precision: 6 / 7, recall: 0.75,
    });
    expect(result.cases.filter((row) => row.error).map((row) => row.error)).toEqual(["NO_TOOL_CALL", "invalid_json"]);
  });

  it("does not award perfect precision to an unsupported model or a model that predicts nothing", async () => {
    const unsupported = await evaluateModel(profile, (call) => complete(call, {
      fetch: async () => ({ status: 400, text: "not supported" }),
    }));
    expect(unsupported.tools).toMatchObject({ correct: 0, calls: 0, validity: null });
    expect(unsupported.findings).toMatchObject({ valid: 0, falseNegative: 8, precision: null, recall: 0 });
    expect(unsupported.cases.every((row) => row.error === "UPSTREAM:400")).toBe(true);

    const empty = await evaluateModel({ ...profile, model: "other-profile" }, (call) => complete(call, {
      fetch: async () => reply({ content: '{"findings":[]}' }),
    }));
    expect(empty.findings).toMatchObject({ valid: 6, precision: null, recall: 0 });
    expect(rankModels([unsupported, empty]).map((row) => row.profile.model)).toEqual(["other-profile", profile.model]);
  });
});
