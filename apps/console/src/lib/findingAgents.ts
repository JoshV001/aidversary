import type { AgentRosterItem, Finding, Mission, ModelProfiles } from "../types";

export type AgentRoleSlot = "red" | "blue" | "validator" | "fix_eval";

export type EngineProfile = {
  providerId: string;
  model: string;
  role: AgentRoleSlot;
};

const LAB_AGENT_ROLES: Record<string, AgentRoleSlot> = {
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1": "red",
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2": "validator",
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3": "blue",
  "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4": "fix_eval",
};

export function normalizeAgentRole(raw: string | null | undefined): AgentRoleSlot | null {
  if (!raw) return null;
  const value = raw.toLowerCase().replace(/-/g, "_");
  if (value === "red" || value.includes("red_operator") || value.endsWith("_red") || value === "red_operator") return "red";
  if (value === "blue" || value.includes("blue_analyst") || value === "blue_analyst") return "blue";
  if (value === "validator" || value.includes("valid")) return "validator";
  if (value === "fix_eval" || value === "fix_evaluator" || value.includes("fix")) return "fix_eval";
  return null;
}

export function roleForAgentId(agentId: string | null | undefined, agents: AgentRosterItem[] = []): AgentRoleSlot {
  if (!agentId) return "red";
  // Known lab worker ids win over noisy finding-derived roles.
  const lab = LAB_AGENT_ROLES[agentId];
  if (lab) return lab;
  const roster = agents.find((agent) => agent.id === agentId);
  const fromRoster = normalizeAgentRole(roster?.role);
  if (fromRoster) return fromRoster;
  const hint = agentId.toLowerCase();
  return normalizeAgentRole(hint) ?? "red";
}

export type AgentLiveState = "live" | "idle" | "stopped";

/** Soft realtime hint from mission status + lastSeenAt. */
export function agentLiveState(agent: AgentRosterItem, nowMs = Date.now()): AgentLiveState {
  const mission = agent.missionStatus.toLowerCase();
  if (mission === "killed" || mission === "completed" || mission === "failed") return "stopped";
  if (mission !== "running" && mission !== "paused" && mission !== "kill_requested") return "idle";
  const age = nowMs - new Date(agent.lastSeenAt).getTime();
  if (Number.isFinite(age) && age >= 0 && age < 120_000) return "live";
  return "idle";
}

/** One row per role for a mission, newest activity first. */
export function agentsForMission(missionId: string, agents: AgentRosterItem[]): AgentRosterItem[] {
  const mine = agents
    .filter((agent) => agent.missionId === missionId)
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  const byRole = new Map<AgentRoleSlot, AgentRosterItem>();
  for (const agent of mine) {
    const role = roleForAgentId(agent.id, mine);
    if (!byRole.has(role)) byRole.set(role, agent);
  }
  const order: AgentRoleSlot[] = ["red", "validator", "blue", "fix_eval"];
  return order.map((role) => byRole.get(role)).filter((agent): agent is AgentRosterItem => Boolean(agent));
}

export function enginesForMission(mission: Mission | null | undefined): EngineProfile[] {
  const profiles = missionProfiles(mission);
  const order: AgentRoleSlot[] = ["red", "validator", "blue", "fix_eval"];
  const seen = new Set<string>();
  const out: EngineProfile[] = [];
  for (const role of order) {
    const profile = profiles[role];
    if (!profile) continue;
    const key = `${profile.providerId}::${profile.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ role, providerId: profile.providerId, model: profile.model });
  }
  return out;
}

/** Prefer the creating agent; fall back to validator when that is all we have. */
export function primaryRoleForFinding(finding: Finding, agents: AgentRosterItem[] = []): AgentRoleSlot {
  if (finding.createdByAgentId) return roleForAgentId(finding.createdByAgentId, agents);
  if (finding.validatedByAgentId) return roleForAgentId(finding.validatedByAgentId, agents);
  return "red";
}

export function missionProfiles(mission: Mission | null | undefined): ModelProfiles {
  if (!mission) return {};
  return (mission.modelProfiles ?? mission.scope?.modelProfiles ?? {}) as ModelProfiles;
}

export function engineForFinding(
  finding: Finding,
  mission: Mission | null | undefined,
  agents: AgentRosterItem[] = [],
): EngineProfile {
  const role = primaryRoleForFinding(finding, agents);
  const profiles = missionProfiles(mission);
  const profile = profiles[role] ?? profiles.red ?? profiles.validator;
  return {
    role,
    providerId: profile?.providerId ?? "ollama",
    model: profile?.model ?? "—",
  };
}

export const AGENT_ROLE_LABEL: Record<AgentRoleSlot, string> = {
  red: "Red",
  blue: "Blue",
  validator: "Validator",
  fix_eval: "Fix-eval",
};

/** Console copy for finding meta — never show raw lab worker UUIDs. */
export function formatAgentId(agentId: string | null | undefined, agents: AgentRosterItem[] = []): string {
  if (!agentId) return "—";
  const role = roleForAgentId(agentId, agents);
  const label = AGENT_ROLE_LABEL[role];
  if (LAB_AGENT_ROLES[agentId]) return `${label} agent (lab worker)`;
  const roster = agents.find((agent) => agent.id === agentId);
  if (roster?.role) return `${label} · ${roster.role.replace(/_/g, " ")}`;
  return `${label} · ${agentId.slice(0, 8)}…`;
}
