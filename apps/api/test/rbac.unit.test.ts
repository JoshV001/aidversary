import { describe, expect, it } from "vitest";
import { decide, type Action, type Assignment, type Role } from "../src/rbac";

const MISSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const OTHER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

const ORG_WIDE = new Set<Role>(["platform_admin", "engagement_lead", "auditor"]);

function actor(role: Role, missionId = MISSION): Assignment[] {
  return [{ role, missionId: ORG_WIDE.has(role) ? null : missionId }];
}

function allow(role: Role, action: Action, options: { missionId?: string; side?: "red" | "blue" } = { missionId: MISSION }) {
  expect(decide(actor(role), action, options).allow, `${role} ${action}`).toBe(true);
}

function deny(role: Role, action: Action, options: { missionId?: string; side?: "red" | "blue" } = { missionId: MISSION }) {
  const result = decide(actor(role), action, options);
  expect(result.allow, `${role} ${action}`).toBe(false);
  if (!result.allow) expect(result.code).toBe("FORBIDDEN");
}

function sod(role: Role, action: Action) {
  const result = decide(actor(role), action, { missionId: MISSION });
  expect(result.allow).toBe(false);
  if (!result.allow) expect(result.code).toBe("FORBIDDEN_SOD");
}

describe("RBAC matrix", () => {
  const all: Role[] = [
    "platform_admin",
    "engagement_lead",
    "red_operator",
    "blue_analyst",
    "validator",
    "fix_evaluator",
    "auditor",
  ];

  it("lets every role read the org and model profiles", () => {
    for (const role of all) {
      allow(role, "org.read", {});
      allow(role, "profile.read", {});
    }
  });

  it("reserves member, role, and org administration", () => {
    allow("platform_admin", "member.create", {});
    allow("platform_admin", "role.assign", {});
    allow("platform_admin", "profile.write", {});
    allow("engagement_lead", "profile.write", {});
    allow("platform_admin", "provider_key.write", {});
    allow("engagement_lead", "provider_key.write", {});
    allow("platform_admin", "provider_key.read", {});
    allow("engagement_lead", "provider_key.read", {});
    for (const role of all.filter((item) => item !== "platform_admin")) {
      deny(role, "member.create", {});
      deny(role, "role.assign", {});
    }
    for (const role of ["red_operator", "blue_analyst", "validator", "fix_evaluator", "auditor"] as const) {
      deny(role, "profile.write", {});
      deny(role, "provider_key.write", {});
      deny(role, "provider_key.read", {});
    }
  });

  it("scopes mission visibility and writes", () => {
    for (const role of ["platform_admin", "engagement_lead", "auditor"] as const) {
      allow(role, "mission.list", {});
      allow(role, "mission.read");
      allow(role, "mission.read", { missionId: OTHER });
    }
    for (const role of ["red_operator", "blue_analyst", "validator", "fix_evaluator"] as const) {
      allow(role, "mission.list", {});
      allow(role, "mission.read");
      deny(role, "mission.read", { missionId: OTHER });
    }
    allow("engagement_lead", "mission.create", {});
    allow("engagement_lead", "mission.update");
    allow("engagement_lead", "mission.authorize");
    for (const role of all.filter((item) => item !== "engagement_lead")) {
      deny(role, "mission.create", {});
      deny(role, "mission.update");
      deny(role, "mission.authorize");
    }
  });

  it("blocks platform admin from launch and remediate approval", () => {
    sod("platform_admin", "mission.start");
    sod("platform_admin", "remediate.approve");
    const both = decide(
      [
        { role: "platform_admin", missionId: null },
        { role: "engagement_lead", missionId: null },
      ],
      "mission.start",
      { missionId: MISSION },
    );
    expect(both).toEqual({ allow: false, code: "FORBIDDEN_SOD" });
    allow("engagement_lead", "mission.start");
    allow("engagement_lead", "mission.start", { missionId: MISSION, side: "blue" });
    allow("red_operator", "mission.start");
    allow("red_operator", "mission.start", { missionId: MISSION, side: "red" });
    deny("red_operator", "mission.start", { missionId: MISSION, side: "blue" });
    deny("red_operator", "mission.start", { missionId: OTHER });
    allow("blue_analyst", "mission.start", { missionId: MISSION, side: "blue" });
    deny("blue_analyst", "mission.start", { missionId: MISSION, side: "red" });
    for (const role of ["validator", "fix_evaluator", "auditor"] as const) deny(role, "mission.start");
    allow("engagement_lead", "remediate.approve");
    for (const role of ["red_operator", "blue_analyst", "validator", "fix_evaluator", "auditor"] as const) {
      deny(role, "remediate.approve");
    }
  });

  it("limits pause, kill, audit, and usage", () => {
    allow("engagement_lead", "mission.pause");
    allow("red_operator", "mission.pause");
    allow("blue_analyst", "mission.pause");
    deny("red_operator", "mission.pause", { missionId: OTHER });
    for (const role of ["platform_admin", "validator", "fix_evaluator", "auditor"] as const) deny(role, "mission.pause");
    allow("platform_admin", "mission.kill");
    allow("engagement_lead", "mission.kill");
    allow("platform_admin", "org.kill", {});
    allow("engagement_lead", "org.kill", {});
    for (const role of ["red_operator", "blue_analyst", "validator", "fix_evaluator", "auditor"] as const) {
      deny(role, "mission.kill");
      deny(role, "org.kill", {});
    }
    for (const role of ["platform_admin", "engagement_lead", "auditor"] as const) {
      allow(role, "audit.read");
      allow(role, "usage.read", {});
    }
    for (const role of ["red_operator", "blue_analyst", "validator", "fix_evaluator"] as const) {
      deny(role, "audit.read");
      deny(role, "usage.read", {});
    }
  });

  it("lets assigned operators read the agent map and keeps raw audit private", () => {
    for (const role of ["platform_admin", "engagement_lead", "auditor"] as const) {
      allow(role, "agent_map.read");
      allow(role, "agent_map.read", { missionId: OTHER });
      allow(role, "agent.roster");
      allow(role, "agent.roster", { missionId: OTHER });
    }
    for (const role of ["red_operator", "blue_analyst", "validator", "fix_evaluator"] as const) {
      allow(role, "agent_map.read");
      deny(role, "agent_map.read", { missionId: OTHER });
      allow(role, "agent.roster");
      deny(role, "agent.roster", { missionId: OTHER });
      deny(role, "audit.read");
    }
  });

  it("scopes evidence reads and lets lead or validator reject", () => {
    const evidence: Action[] = ["finding.list", "finding.read", "chain.read", "retest.read", "control.read"];
    for (const action of evidence) {
      for (const role of ["platform_admin", "engagement_lead", "auditor", "validator", "fix_evaluator"] as const) {
        allow(role, action);
        allow(role, action, { missionId: OTHER });
      }
      allow("red_operator", action);
      allow("blue_analyst", action);
      deny("red_operator", action, { missionId: OTHER });
      deny("blue_analyst", action, { missionId: OTHER });
    }
    allow("engagement_lead", "finding.reject");
    allow("validator", "finding.reject");
    allow("validator", "finding.reject", { missionId: OTHER });
    for (const role of ["platform_admin", "red_operator", "blue_analyst", "fix_evaluator", "auditor"] as const) {
      deny(role, "finding.reject");
    }
    allow("engagement_lead", "grc.export");
    allow("auditor", "grc.export");
    for (const role of ["platform_admin", "red_operator", "blue_analyst", "validator", "fix_evaluator"] as const) {
      deny(role, "grc.export");
    }
    for (const role of all) allow(role, "grc.read", {});
    for (const role of ["engagement_lead", "auditor", "validator"] as const) allow(role, "grc.map");
    allow("blue_analyst", "grc.map");
    deny("blue_analyst", "grc.map", { missionId: OTHER });
    for (const role of ["platform_admin", "red_operator", "fix_evaluator"] as const) deny(role, "grc.map");
    for (const role of ["platform_admin", "engagement_lead", "auditor"] as const) allow(role, "grc.report", {});
    for (const role of ["red_operator", "blue_analyst", "validator", "fix_evaluator"] as const) deny(role, "grc.report", {});
    allow("engagement_lead", "control.compensate");
    allow("auditor", "control.compensate");
    deny("red_operator", "control.compensate");
    for (const role of ["platform_admin", "engagement_lead", "auditor", "red_operator"] as const) {
      allow(role, "lab.read");
      allow(role, "sandbox.list");
      allow(role, "detection.read");
    }
    allow("engagement_lead", "detection.replay");
    allow("blue_analyst", "detection.replay");
    deny("red_operator", "detection.replay");
    allow("engagement_lead", "detection.ingest");
    allow("blue_analyst", "detection.ingest");
    deny("red_operator", "detection.ingest");
    allow("platform_admin", "ops.read");
    allow("engagement_lead", "ops.read");
    allow("auditor", "ops.read");
    deny("red_operator", "ops.read");
    allow("platform_admin", "benchmark.run");
    allow("engagement_lead", "benchmark.run");
    deny("auditor", "benchmark.run");
    deny("red_operator", "benchmark.run");
    allow("platform_admin", "governance.read");
    allow("engagement_lead", "governance.write");
    allow("auditor", "governance.read");
    deny("auditor", "governance.write");
    deny("red_operator", "governance.read");
    for (const role of all) allow(role, "pack.read", {});
    allow("engagement_lead", "pack.write");
    deny("red_operator", "pack.write");
    allow("engagement_lead", "remediate.draft");
    allow("blue_analyst", "remediate.draft");
    allow("fix_evaluator", "remediate.draft");
    deny("red_operator", "remediate.draft");
    allow("platform_admin", "identity.read", {});
    allow("engagement_lead", "identity.read", {});
    allow("auditor", "identity.read", {});
    deny("red_operator", "identity.read", {});
  });
});

describe("role revocation guards", () => {
  const target = { userId: "u1", role: "platform_admin", missionId: null };
  it("blocks self-revoke and removing the last admin, allows other roles", async () => {
    const { assertRevocable } = await import("../src/roles");
    expect(() => assertRevocable({ actorId: "u1", target, remainingAdmins: 2 })).toThrow(/own admin/);
    expect(() => assertRevocable({ actorId: "u2", target, remainingAdmins: 0 })).toThrow(/at least one/);
    expect(() => assertRevocable({ actorId: "u2", target, remainingAdmins: 1 })).not.toThrow();
    expect(() => assertRevocable({ actorId: "u1", target: { ...target, role: "auditor" }, remainingAdmins: 0 })).not.toThrow();
  });
});
