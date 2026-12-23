import { describe, expect, it } from "vitest";
import { runClosedLoop } from "@aidversary/agents";
import { complete } from "@aidversary/model-gateway";
import { exploitChainSchema, hashExploitChain } from "@aidversary/schema";

describe("identity lab fixture", () => {
  it("stores a schema 0.1.0 directory observation and closes it when the replay is blocked", async () => {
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
          inputSummary: { name: "aidversary-directory" },
          observed: { present: true },
          evidenceRefs: [],
          startedAt: now,
          endedAt: now,
        },
      ],
      sink: { kind: "other" as const, description: "Lab directory name", successCriteria: "name resolves inside the lab network" },
      impactSummary: "Lab observation only",
      proof: { artifactKeys: [], requestResponseHashes: [], tokenizedSamples: { name: "aidversary-directory" } },
      createdAt: now,
    };
    const chain = exploitChainSchema.parse({ ...draft, contentHash: hashExploitChain(draft) });
    expect(chain.title).toBe("directory-bind");
    const closed = await runClosedLoop(
      {
        missionId: chain.missionId,
        orgId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
        findingId: chain.findingId ?? "",
        chainId: chain.id,
        redUserId: "44444444-4444-4444-8444-444444444444",
        blueUserId: "55555555-5555-4555-8555-555555555555",
        approverIds: ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"],
        blueWorkerId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3",
        fixEvalWorkerId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4",
        recommendation: "Keep the directory name inside the lab network.",
        fixApplied: true,
        previouslyClosed: false,
        airGap: true,
        maxModelUsd: 1,
        spentUsd: 0,
        steps: [{ ordinal: 0 }],
      },
      {
        blueProfile: { providerId: "ollama", model: "llama" },
        fixEvalProfile: { providerId: "ollama", model: "llama-fix" },
        gateway: (call) => complete(call, { fetch: async () => ({ status: 200, text: JSON.stringify({ choices: [{ message: { content: "lab note" } }] }) }) }),
        replay: async () => ({ blocked: true }),
        benign: async () => ({ ok: true }),
        setStatus: async () => undefined,
        saveRetest: async () => undefined,
        audit: async () => undefined,
      },
    );
    expect(closed.outcome).toBe("blocked");
    expect(closed.status).toBe("closed");
  });
});
