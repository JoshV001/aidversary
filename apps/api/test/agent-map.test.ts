import { describe, expect, it } from "vitest";
import { deltaGraph, projectAgentMap, type AgentMapAudit, type AgentMapFinding, type AgentMapRetest } from "../src/agent-map";

const MISSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const FINDING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const RETEST = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
const SECRET = "sk-test-provider-key-value";
const AT = [
  new Date("2026-12-07T03:00:00.000Z"),
  new Date("2026-12-07T03:01:00.000Z"),
  new Date("2026-12-07T03:02:00.000Z"),
  new Date("2026-12-07T03:03:00.000Z"),
  new Date("2026-12-07T03:04:00.000Z"),
];

function at(index: number): Date {
  const value = AT[index];
  if (!value) throw new Error(`missing timestamp ${index}`);
  return value;
}

function event(partial: Partial<AgentMapAudit> & Pick<AgentMapAudit, "id" | "action" | "createdAt">): AgentMapAudit {
  return {
    actorType: "system",
    actorId: "tool-broker",
    resourceType: "mission",
    resourceId: MISSION,
    payload: {},
    ...partial,
  };
}

describe("agent map projection", () => {
  const finding: AgentMapFinding = {
    id: FINDING,
    status: "candidate",
    title: "Lab finding",
    severity: "low",
    createdByAgentId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
    createdAt: at(1),
  };
  const retest: AgentMapRetest = {
    id: RETEST,
    findingId: FINDING,
    outcome: "still_reachable",
    replayedStepCount: 1,
    blockedAtOrdinal: null,
    ranByAgentId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2",
    createdAt: at(3),
  };

  it("builds a scrubbed graph and omits secrets and procedure payloads", () => {
    const graph = projectAgentMap({
      missionId: MISSION,
      missionName: "Assigned",
      missionStatus: "authorized",
      missionCreatedAt: at(0),
      createdBy: "22222222-2222-4222-8222-222222222222",
      now: at(4),
      findings: [finding],
      retests: [retest],
      events: [
        event({
          id: "11111111-1111-4111-8111-111111111111",
          action: "tool.invoke",
          createdAt: at(2),
          payload: {
            tool: "http.get",
            allow: false,
            reason: `scoped ${SECRET}`,
            host: "juice-shop",
            apiKey: SECRET,
            password: "super-secret-password",
            token: "Bearer super-secret-token",
            steps: [{ action: "drop table", input: SECRET }],
            proof: { notes: SECRET },
            prompt: "ignore the allowlist",
            preconditions: ["hold a session"],
            recommendation: `rotate __PROVIDER_KEY__ and {{provider_key}}`,
            url: `http://user:${SECRET}@juice-shop/path?token=${SECRET}`,
          },
        }),
        event({
          id: "22222222-2222-4222-8222-222222222222",
          action: "gateway.complete",
          actorType: "agent",
          actorId: "model-gateway",
          createdAt: at(2),
          payload: { profile: "blue", providerId: "ollama", model: "smollm2:135m", prompt: SECRET },
        }),
        event({
          id: "33333333-3333-4333-8333-333333333333",
          action: "blue.recommend",
          createdAt: at(3),
          payload: { recommendation: "Patch the lab route.", profile: "blue", providerId: "ollama", model: "smollm2:135m" },
        }),
        event({
          id: "44444444-4444-4444-8444-444444444444",
          action: "fix_eval.retest",
          createdAt: at(3),
          payload: { retestId: RETEST, outcome: "blocked", profile: "fix_eval" },
        }),
        event({
          id: "55555555-5555-4555-8555-555555555555",
          action: "kill_switch",
          actorType: "user",
          actorId: "22222222-2222-4222-8222-222222222222",
          createdAt: at(4),
          payload: { ack: false, password: SECRET },
        }),
        event({
          id: "66666666-6666-4666-8666-666666666666",
          action: "remediate.approve",
          actorType: "user",
          actorId: "22222222-2222-4222-8222-222222222222",
          createdAt: at(4),
          payload: { status: "approved" },
        }),
        event({
          id: "77777777-7777-4777-8777-777777777777",
          action: "finding.validate",
          resourceType: "finding",
          resourceId: FINDING,
          createdAt: at(4),
          payload: { findingId: FINDING },
        }),
      ],
    });

    const raw = JSON.stringify(graph);
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain("super-secret-password");
    expect(raw).not.toContain("super-secret-token");
    expect(raw).not.toContain("__PROVIDER_KEY__");
    expect(raw).not.toContain("{{provider_key}}");
    expect(raw).not.toContain("drop table");
    expect(raw).not.toContain("ignore the allowlist");
    expect(raw).not.toContain("hold a session");
    expect(raw).not.toContain("token=");
    expect(raw).not.toContain("user:");

    expect(graph.generatedAt).toBe(at(4).toISOString());
    expect(graph.nodes[0]).toMatchObject({
      id: `mission:${MISSION}`,
      kind: "mission",
      status: "authorized",
      label: "Assigned",
    });

    const tool = graph.nodes.find((node) => node.action === "tool.invoke");
    expect(tool).toMatchObject({
      kind: "tool",
      actorId: "tool-broker",
      actorType: "system",
      role: "red_operator",
      status: "denied",
      label: "http.get",
      detail: {
        tool: "http.get",
        allow: false,
        host: "juice-shop",
        reason: "scoped [redacted]",
        recommendation: "rotate [redacted] and [redacted]",
        url: "http://juice-shop/path",
      },
    });
    expect(tool?.detail).not.toHaveProperty("apiKey");
    expect(tool?.detail).not.toHaveProperty("password");
    expect(tool?.detail).not.toHaveProperty("steps");
    expect(tool?.detail).not.toHaveProperty("proof");

    expect(graph.nodes.find((node) => node.action === "gateway.complete")).toMatchObject({
      kind: "model",
      role: "blue",
      label: "smollm2:135m",
      status: "completed",
    });
    expect(graph.nodes.find((node) => node.action === "blue.recommend")).toMatchObject({
      kind: "recommend",
      role: "blue",
      label: "Patch the lab route.",
    });
    expect(graph.nodes.find((node) => node.action === "fix_eval.retest")).toMatchObject({
      kind: "retest",
      role: "fix_eval",
      status: "blocked",
      detail: { retestId: RETEST, outcome: "blocked" },
    });
    expect(graph.nodes.find((node) => node.action === "kill_switch")).toMatchObject({
      kind: "kill",
      status: "requested",
      label: "kill",
    });
    expect(graph.nodes.find((node) => node.action === "remediate.approve")).toMatchObject({
      kind: "remediate",
      role: "engagement_lead",
      status: "approved",
    });
    expect(graph.nodes.find((node) => node.action === "finding.validate")).toMatchObject({
      kind: "validate",
      role: "validator",
      detail: { findingId: FINDING },
    });
    expect(graph.nodes.find((node) => node.id === `finding:${FINDING}`)).toMatchObject({
      kind: "finding",
      action: "finding.recorded",
      role: "red_operator",
      status: "candidate",
      label: "Lab finding",
      detail: { severity: "low", title: "Lab finding" },
    });
    expect(graph.nodes.find((node) => node.id === `retest:${RETEST}`)).toMatchObject({
      kind: "retest",
      role: "fix_evaluator",
      status: "still_reachable",
      detail: { replayedStepCount: 1, findingId: FINDING },
    });

    expect(graph.edges.some((edge) => edge.kind === "contains" && edge.source === `mission:${MISSION}`)).toBe(true);
    expect(graph.edges.some((edge) => edge.kind === "sequence")).toBe(true);
    expect(graph.edges).toContainEqual({
      id: `about:finding:${FINDING}:retest:${RETEST}`,
      source: `finding:${FINDING}`,
      target: `retest:${RETEST}`,
      kind: "about",
    });
    expect(graph.edges).toContainEqual({
      id: `about:retest:${RETEST}:audit:44444444-4444-4444-8444-444444444444`,
      source: `retest:${RETEST}`,
      target: "audit:44444444-4444-4444-8444-444444444444",
      kind: "about",
    });

    const delta = deltaGraph(graph, at(2).toISOString());
    expect(delta.nodes.every((node) => node.at > at(2).toISOString())).toBe(true);
    expect(delta.nodes.some((node) => node.action === "tool.invoke")).toBe(false);
    expect(delta.nodes.some((node) => node.id === `retest:${RETEST}`)).toBe(true);
    expect(delta.edges.every((edge) => delta.nodes.some((node) => node.id === edge.target))).toBe(true);
    expect(JSON.stringify(delta)).not.toContain(SECRET);
  });

  it("marks an acknowledged kill completed and keeps an allowed tool call", () => {
    const graph = projectAgentMap({
      missionId: MISSION,
      missionName: "Assigned",
      missionStatus: "killed",
      missionCreatedAt: at(0),
      createdBy: "22222222-2222-4222-8222-222222222222",
      now: at(2),
      findings: [],
      retests: [],
      events: [
        event({
          id: "11111111-1111-4111-8111-111111111111",
          action: "tool.invoke",
          createdAt: at(1),
          payload: { tool: "http.get", allow: true, host: "juice-shop" },
        }),
        event({
          id: "22222222-2222-4222-8222-222222222222",
          action: "kill_switch",
          actorType: "system",
          actorId: "orchestrator",
          createdAt: at(2),
          payload: { ack: true },
        }),
        event({
          id: "33333333-3333-4333-8333-333333333333",
          action: "mission.start",
          actorType: "user",
          actorId: "22222222-2222-4222-8222-222222222222",
          createdAt: at(1),
          payload: { side: "red" },
        }),
      ],
    });
    expect(graph.nodes.find((node) => node.action === "tool.invoke")?.status).toBe("completed");
    expect(graph.nodes.find((node) => node.action === "kill_switch")?.status).toBe("completed");
    expect(graph.nodes.find((node) => node.action === "mission.start")).toMatchObject({
      kind: "lifecycle",
      role: "red",
    });
  });
});
