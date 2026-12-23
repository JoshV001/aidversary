import { ApiError } from "./errors";

export const ROLES = [
  "platform_admin",
  "engagement_lead",
  "red_operator",
  "blue_analyst",
  "validator",
  "fix_evaluator",
  "auditor",
] as const;

export type Role = (typeof ROLES)[number];

export const ORG_WIDE_ROLES = new Set<Role>(["platform_admin", "engagement_lead", "auditor"]);

export type Assignment = { role: Role; missionId: string | null };

export type Action =
  | "org.read"
  | "member.create"
  | "role.assign"
  | "role.revoke"
  | "role.list"
  | "mission.list"
  | "mission.create"
  | "mission.read"
  | "mission.update"
  | "mission.archive"
  | "mission.authorize"
  | "mission.start"
  | "mission.pause"
  | "mission.kill"
  | "org.kill"
  | "audit.read"
  | "agent_map.read"
  | "finding.list"
  | "finding.read"
  | "finding.reject"
  | "chain.read"
  | "retest.read"
  | "remediate.approve"
  | "remediate.draft"
  | "control.read"
  | "grc.export"
  | "grc.read"
  | "grc.map"
  | "grc.report"
  | "profile.read"
  | "profile.write"
  | "provider_key.read"
  | "provider_key.write"
  | "agent.roster"
  | "usage.read"
  | "sandbox.list"
  | "lab.read"
  | "proof.list"
  | "detection.read"
  | "detection.replay"
  | "detection.ingest"
  | "control.compensate"
  | "ops.read"
  | "benchmark.run"
  | "governance.read"
  | "governance.write"
  | "pack.read"
  | "pack.write"
  | "identity.read";

type Cell = "allow" | "assigned" | "start_red" | "start_blue";

const ALL_READ: Partial<Record<Role, Cell>> = {
  platform_admin: "allow",
  engagement_lead: "allow",
  red_operator: "allow",
  blue_analyst: "allow",
  validator: "allow",
  fix_evaluator: "allow",
  auditor: "allow",
};

const MISSION_READ: Partial<Record<Role, Cell>> = {
  platform_admin: "allow",
  engagement_lead: "allow",
  auditor: "allow",
  red_operator: "assigned",
  blue_analyst: "assigned",
  validator: "assigned",
  fix_evaluator: "assigned",
};

const EVIDENCE_READ: Partial<Record<Role, Cell>> = {
  platform_admin: "allow",
  engagement_lead: "allow",
  auditor: "allow",
  validator: "allow",
  fix_evaluator: "allow",
  red_operator: "assigned",
  blue_analyst: "assigned",
};

export const MATRIX: Record<Action, Partial<Record<Role, Cell>>> = {
  "org.read": ALL_READ,
  "member.create": { platform_admin: "allow" },
  "role.assign": { platform_admin: "allow" },
  "role.revoke": { platform_admin: "allow" },
  "role.list": { platform_admin: "allow", engagement_lead: "allow", auditor: "allow" },
  "mission.list": MISSION_READ,
  "mission.create": { engagement_lead: "allow" },
  "mission.read": MISSION_READ,
  "mission.update": { engagement_lead: "allow" },
  "mission.archive": { platform_admin: "allow", engagement_lead: "allow" },
  "mission.authorize": { engagement_lead: "allow" },
  "mission.start": { engagement_lead: "allow", red_operator: "start_red", blue_analyst: "start_blue" },
  "mission.pause": { engagement_lead: "allow", red_operator: "assigned", blue_analyst: "assigned" },
  "mission.kill": { platform_admin: "allow", engagement_lead: "allow" },
  "org.kill": { platform_admin: "allow", engagement_lead: "allow" },
  "audit.read": { platform_admin: "allow", engagement_lead: "allow", auditor: "allow" },
  "agent_map.read": MISSION_READ,
  "finding.list": EVIDENCE_READ,
  "finding.read": EVIDENCE_READ,
  "finding.reject": { engagement_lead: "allow", validator: "allow" },
  "chain.read": EVIDENCE_READ,
  "retest.read": EVIDENCE_READ,
  "remediate.approve": { engagement_lead: "allow" },
  "remediate.draft": { engagement_lead: "allow", blue_analyst: "allow", fix_evaluator: "allow" },
  "control.read": EVIDENCE_READ,
  "grc.export": { engagement_lead: "allow", auditor: "allow" },
  "grc.read": ALL_READ,
  "grc.map": { engagement_lead: "allow", auditor: "allow", validator: "allow", blue_analyst: "assigned" },
  "grc.report": { platform_admin: "allow", engagement_lead: "allow", auditor: "allow" },
  "profile.read": ALL_READ,
  "profile.write": { platform_admin: "allow", engagement_lead: "allow" },
  "provider_key.read": { platform_admin: "allow", engagement_lead: "allow" },
  "provider_key.write": { platform_admin: "allow", engagement_lead: "allow" },
  "agent.roster": MISSION_READ,
  "usage.read": { platform_admin: "allow", engagement_lead: "allow", auditor: "allow" },
  "sandbox.list": MISSION_READ,
  "lab.read": ALL_READ,
  "proof.list": EVIDENCE_READ,
  "detection.read": EVIDENCE_READ,
  "detection.replay": { platform_admin: "allow", engagement_lead: "allow", blue_analyst: "allow", auditor: "allow" },
  "detection.ingest": { platform_admin: "allow", engagement_lead: "allow", blue_analyst: "allow", auditor: "allow" },
  "control.compensate": { engagement_lead: "allow", auditor: "allow" },
  "ops.read": { platform_admin: "allow", engagement_lead: "allow", auditor: "allow" },
  "benchmark.run": { platform_admin: "allow", engagement_lead: "allow" },
  "governance.read": { platform_admin: "allow", engagement_lead: "allow", auditor: "allow" },
  "governance.write": { platform_admin: "allow", engagement_lead: "allow" },
  "pack.read": ALL_READ,
  "pack.write": { engagement_lead: "allow" },
  "identity.read": { platform_admin: "allow", engagement_lead: "allow", auditor: "allow" },
};

const SOD_ACTIONS = new Set<Action>(["mission.start", "remediate.approve"]);

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function decide(
  assignments: Assignment[],
  action: Action,
  options: { missionId?: string; side?: "red" | "blue" } = {},
): { allow: true } | { allow: false; code: "FORBIDDEN" | "FORBIDDEN_SOD" } {
  if (SOD_ACTIONS.has(action) && assignments.some((assignment) => assignment.role === "platform_admin")) {
    return { allow: false, code: "FORBIDDEN_SOD" };
  }
  const { missionId, side } = options;
  for (const assignment of assignments) {
    const cell = MATRIX[action][assignment.role];
    if (!cell) continue;
    if (cell === "allow") return { allow: true };
    if (
      (action === "mission.list" ||
        action === "agent.roster" ||
        action === "control.read" ||
        action === "sandbox.list" ||
        action === "proof.list" ||
        action === "detection.read") &&
      !missionId &&
      assignment.missionId
    ) {
      return { allow: true };
    }
    if (!missionId || assignment.missionId !== missionId) continue;
    if (cell === "assigned") return { allow: true };
    if (cell === "start_red" && (side === undefined || side === "red")) return { allow: true };
    if (cell === "start_blue" && (side === undefined || side === "blue")) return { allow: true };
  }
  return { allow: false, code: "FORBIDDEN" };
}

export function assertAllowed(
  assignments: Assignment[],
  action: Action,
  options: { missionId?: string; side?: "red" | "blue" } = {},
): void {
  const result = decide(assignments, action, options);
  if (result.allow) return;
  if (result.code === "FORBIDDEN_SOD") {
    throw new ApiError("FORBIDDEN_SOD", "Separation of duties forbids this action", 403, { action });
  }
  throw new ApiError("FORBIDDEN", "Role does not allow this action", 403, { action });
}

export function missionVisibility(assignments: Assignment[]): { all: true } | { all: false; ids: string[] } {
  if (assignments.some((assignment) => MATRIX["mission.list"][assignment.role] === "allow")) {
    return { all: true };
  }
  const ids = assignments
    .filter((assignment) => MATRIX["mission.list"][assignment.role] === "assigned" && assignment.missionId)
    .map((assignment) => assignment.missionId as string);
  return { all: false, ids: [...new Set(ids)] };
}

export function conflictingOperatorRole(role: Role): Role | null {
  if (role === "red_operator") return "blue_analyst";
  if (role === "blue_analyst") return "red_operator";
  return null;
}
