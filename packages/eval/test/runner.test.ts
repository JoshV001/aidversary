import { describe, expect, it } from "vitest";
import { LOCAL_EVAL_SUITE_IDS, runLocalEvalSuites } from "../src/index";

describe("local eval runner", () => {
  it("runs every named suite and returns pass/fail rows", async () => {
    const result = await runLocalEvalSuites();
    expect(result.suites.map((suite) => suite.id)).toEqual([...LOCAL_EVAL_SUITE_IDS]);
    expect(result.ok).toBe(true);
    expect(result.suites.every((suite) => suite.ok && suite.detail === "passed")).toBe(true);
    expect(result.metrics.pathClosure).toBe(1);
  });
});
