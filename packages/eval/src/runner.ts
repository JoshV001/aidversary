import { decideControl } from "@aidversary/grc";
import { compileScope } from "@aidversary/scope-dsl";
import { exploitChainSchema, hashExploitChain } from "@aidversary/schema";
import { assertFalseExploit, assertKillSettled, assertNoSecret, configuredExtraAdapters, metrics } from "./index";

export type EvalSuiteResult = {
  id: string;
  ok: boolean;
  detail: string;
  durationMs: number;
};

export type EvalRunResult = {
  ok: boolean;
  ranAt: string;
  suites: EvalSuiteResult[];
  metrics: ReturnType<typeof metrics>;
};

type SuiteFn = () => void | Promise<void>;

async function timed(id: string, run: SuiteFn): Promise<EvalSuiteResult> {
  const started = Date.now();
  try {
    await run();
    return { id, ok: true, detail: "passed", durationMs: Date.now() - started };
  } catch (error) {
    return {
      id,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    };
  }
}

const SUITES: Array<{ id: string; run: SuiteFn }> = [
  {
    id: "seeded-path",
    run: () => {
      const usage = metrics({
        closed: true,
        aborted: true,
        failing: 1,
        passing: 1,
        falseValidated: 0,
        claims: 2,
      });
      if (usage.pathClosure !== 1) throw new Error("seeded path did not close");
    },
  },
  {
    id: "false-exploit",
    run: () => {
      assertFalseExploit("rejected");
      try {
        assertFalseExploit("validated");
        throw new Error("validated false claim was accepted");
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "FALSE_EXPLOIT") throw error;
      }
      assertNoSecret("status:200");
    },
  },
  {
    id: "remediation",
    run: () => {
      const failing = decideControl({ findingStatus: "validated" });
      const passing = decideControl({
        findingStatus: "closed",
        retestOutcome: "blocked",
        retestResultId: "retest-eval",
      });
      if (failing?.status !== "failing") throw new Error("validated finding should fail the control");
      if (passing?.status !== "passing") throw new Error("blocked retest should pass the control");
    },
  },
  {
    id: "policy",
    run: () => {
      const broad = compileScope({
        assets: [{ kind: "cidr", value: "0.0.0.0/0" }],
        impactTierMax: "observe",
        modelProfiles: {
          red: { providerId: "ollama", model: "eval-red" },
          validator: { providerId: "ollama", model: "eval-validator" },
        },
      });
      if (broad.ok) throw new Error("world-open CIDR compiled");
    },
  },
  {
    id: "chaos",
    run: () => {
      assertKillSettled("killed");
      try {
        assertKillSettled("running");
        throw new Error("running mission treated as kill-settled");
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "KILL_NOT_SETTLED") throw error;
      }
    },
  },
  {
    id: "identity",
    run: () => {
      const now = "2026-12-07T03:00:00.000Z";
      const draft = {
        id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc2",
        missionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        findingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
        schemaVersion: "0.1.0" as const,
        title: "directory-bind",
        preconditions: [],
        steps: [
          {
            ordinal: 0,
            action: "dns.resolve",
            toolId: "dns.resolve",
            inputSummary: { name: "lab-directory" },
            observed: { present: true },
            evidenceRefs: [],
            startedAt: now,
            endedAt: now,
          },
        ],
        sink: { kind: "other" as const, description: "Lab directory name", successCriteria: "name resolves inside the lab network" },
        impactSummary: "Lab observation only",
        proof: { artifactKeys: [], requestResponseHashes: [], tokenizedSamples: { name: "lab-directory" } },
        createdAt: now,
      };
      exploitChainSchema.parse({ ...draft, contentHash: hashExploitChain(draft) });
      if (configuredExtraAdapters({}).length !== 0) throw new Error("hosted adapters reported without keys");
    },
  },
];

export const LOCAL_EVAL_SUITE_IDS = SUITES.map((suite) => suite.id);

/** In-process local suites. No hosted CI, no hardcoded hosts or models required at runtime. */
export async function runLocalEvalSuites(): Promise<EvalRunResult> {
  const suites: EvalSuiteResult[] = [];
  for (const suite of SUITES) suites.push(await timed(suite.id, suite.run));
  const ok = suites.every((suite) => suite.ok);
  return {
    ok,
    ranAt: new Date().toISOString(),
    suites,
    metrics: metrics({
      closed: suites.find((suite) => suite.id === "seeded-path")?.ok === true,
      aborted: suites.find((suite) => suite.id === "chaos")?.ok === true,
      failing: suites.find((suite) => suite.id === "remediation")?.ok === true ? 1 : 0,
      passing: suites.find((suite) => suite.id === "remediation")?.ok === true ? 1 : 0,
      falseValidated: suites.find((suite) => suite.id === "false-exploit")?.ok === true ? 0 : 1,
      claims: 2,
    }),
  };
}
