import { describe, expect, it } from "vitest";
import {
  SCHEMA_VERSION,
  canonicalHash,
  canonicalJson,
  controlImpactRecordSchema,
  exploitChainSchema,
  exportJsonSchemas,
  findingSchema,
  hashExploitChain,
  missionSchema,
  modelProfilesSchema,
} from "../src/index";

const ORG = "00000000-0000-4000-8000-000000000001";
const USER = "22222222-2222-4222-8222-222222222222";
const MISSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FINDING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHAIN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RETEST = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const RED_AGENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const VAL_AGENT = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const NOW = "2026-12-07T02:00:00.000Z";

const profiles = {
  red: { providerId: "openai", model: "gpt-5", params: { temperature: 0 } },
  validator: { providerId: "anthropic", model: "claude-sonnet" },
  blue: { providerId: "openai", model: "gpt-5" },
  fix_eval: { providerId: "google", model: "gemini-2" },
};

function mission(overrides: Record<string, unknown> = {}) {
  return {
    id: MISSION,
    schemaVersion: SCHEMA_VERSION,
    orgId: ORG,
    name: "Lab web",
    status: "draft",
    impactTierMax: "observe",
    scope: {
      assets: [{ kind: "host", value: "juice-shop" }],
      impactTierMax: "observe",
      approvers: [],
    },
    modelProfiles: profiles,
    budgets: {},
    createdBy: USER,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("canonical hash", () => {
  it("sorts keys and emits no insignificant whitespace", () => {
    expect(canonicalJson({ b: 1, a: "x" })).toBe('{"a":"x","b":1}');
    expect(canonicalJson({ z: { b: 1, a: 2 } })).toBe('{"z":{"a":2,"b":1}}');
    expect(canonicalHash({ b: 1, a: "x" })).toBe(
      "cdab067e9f3beb32d1252cfd63e492592fecbf591b0d08cadb24bb17f3864246",
    );
  });

  it("ignores key order and excludes the hash field", () => {
    const left = canonicalHash({ b: 1, a: { d: true, c: "ü" } });
    const right = canonicalHash({ a: { c: "ü", d: true }, b: 1 });
    expect(left).toBe(right);
    expect(canonicalHash({ contentHash: "deadbeef", b: 1, a: "x" }, ["contentHash"])).toBe(
      canonicalHash({ a: "x", b: 1 }),
    );
  });
});

describe("schema refinements", () => {
  it("rejects validator/red and fix_eval/blue collisions even when params differ", () => {
    const collided = modelProfilesSchema.safeParse({
      red: { providerId: "openai", model: "gpt-5", params: { temperature: 0 } },
      validator: { providerId: "openai", model: "gpt-5", params: { temperature: 1 } },
    });
    expect(collided.success).toBe(false);

    const fixEval = modelProfilesSchema.safeParse({
      blue: { providerId: "anthropic", model: "claude" },
      fix_eval: { providerId: "anthropic", model: "claude" },
    });
    expect(fixEval.success).toBe(false);

    const distinct = modelProfilesSchema.safeParse(profiles);
    expect(distinct.success).toBe(true);
  });

  it("rejects a mission whose validator profile matches red", () => {
    const parsed = missionSchema.safeParse(
      mission({
        modelProfiles: {
          ...profiles,
          validator: { providerId: "openai", model: "gpt-5" },
        },
      }),
    );
    expect(parsed.success).toBe(false);
  });

  it("rejects matching agent ids and closed or passing records that lack a retest", () => {
    const baseFinding = {
      id: FINDING,
      missionId: MISSION,
      title: "Seeded issue",
      summary: "Lab finding",
      severity: "high",
      assetRefs: [{ kind: "host", value: "juice-shop" }],
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(
      findingSchema.safeParse({
        ...baseFinding,
        status: "candidate",
        createdByAgentId: RED_AGENT,
        validatedByAgentId: RED_AGENT,
      }).success,
    ).toBe(false);
    expect(
      findingSchema.safeParse({
        ...baseFinding,
        status: "validated",
        exploitChainId: CHAIN,
        createdByAgentId: RED_AGENT,
        validatedByAgentId: VAL_AGENT,
      }).success,
    ).toBe(true);
    expect(findingSchema.safeParse({ ...baseFinding, status: "closed" }).success).toBe(false);
    expect(
      findingSchema.safeParse({
        ...baseFinding,
        status: "closed",
        exploitChainId: CHAIN,
        closedRetestId: RETEST,
      }).success,
    ).toBe(true);
    expect(
      findingSchema.safeParse({
        ...baseFinding,
        status: "candidate",
        createdByAgentId: RED_AGENT,
      }).success,
    ).toBe(true);

    const control = {
      id: "99999999-9999-4999-8999-999999999999",
      missionId: MISSION,
      findingId: FINDING,
      framework: "nist-csf-2.0",
      controlIds: ["PR.DS-01"],
      evidenceHashes: [],
      updatedAt: NOW,
    };
    expect(controlImpactRecordSchema.safeParse({ ...control, status: "passing" }).success).toBe(false);
    expect(
      controlImpactRecordSchema.safeParse({
        ...control,
        status: "passing",
        retestResultId: RETEST,
      }).success,
    ).toBe(true);
    expect(controlImpactRecordSchema.safeParse({ ...control, status: "failing" }).success).toBe(true);
  });

  it("requires the exploit chain content hash to match the canonical payload", () => {
    const chain = {
      id: CHAIN,
      missionId: MISSION,
      findingId: FINDING,
      schemaVersion: SCHEMA_VERSION,
      title: "Lab path",
      preconditions: ["lab target"],
      steps: [
        {
          ordinal: 0,
          action: "http.get",
          toolId: "http.get",
          inputSummary: { path: "/", token: "__SAMPLE__" },
          observed: { status: 200 },
          evidenceRefs: [],
          startedAt: NOW,
          endedAt: NOW,
        },
      ],
      sink: {
        kind: "http_sink",
        description: "Lab response",
        successCriteria: "status indicates the sink",
      },
      impactSummary: "Lab only",
      proof: {
        artifactKeys: ["proof/1"],
        requestResponseHashes: ["abc"],
        tokenizedSamples: { authorization: "__TOKEN__" },
      },
      createdAt: NOW,
    };
    const contentHash = hashExploitChain(chain);
    expect(exploitChainSchema.safeParse({ ...chain, contentHash }).success).toBe(true);
    expect(exploitChainSchema.safeParse({ ...chain, contentHash: "a".repeat(64) }).success).toBe(false);
    const reordered = hashExploitChain({
      ...chain,
      steps: [{ ...chain.steps[0], inputSummary: { token: "__SAMPLE__", path: "/" } }],
    });
    expect(reordered).toBe(contentHash);
  });
});

describe("JSON Schema export", () => {
  it("publishes schemaVersion 0.1.0 and the v0 types", () => {
    const exported = exportJsonSchemas();
    expect(exported.schemaVersion).toBe("0.1.0");
    expect(Object.keys(exported.schemas).sort()).toEqual(
      [
        "AssetRef",
        "AuditEvent",
        "ChainStep",
        "ControlImpactRecord",
        "ExploitChain",
        "Finding",
        "Mission",
        "MissionBudgets",
        "ModelProfileRef",
        "Proof",
        "RetestResult",
        "SinkDescription",
      ].sort(),
    );
  });
});
