import type { Org } from "../types";

export function hasRole(org: Org | null, role: string, missionId?: string): boolean {
  if (!org) return false;
  return org.caller.roles.some((assignment) => {
    if (assignment.role !== role) return false;
    if (!missionId) return true;
    return assignment.missionId === null || assignment.missionId === missionId;
  });
}

export function isAdmin(org: Org | null): boolean {
  return hasRole(org, "platform_admin");
}

export function isLead(org: Org | null): boolean {
  return hasRole(org, "engagement_lead");
}

/** API `mission.create` allows engagement_lead only (platform_admin is denied). */
export function canCreateMission(org: Org | null): boolean {
  return isLead(org);
}

export function isAuditor(org: Org | null): boolean {
  return hasRole(org, "auditor");
}

export function canExportGrc(org: Org | null): boolean {
  return isLead(org) || isAuditor(org);
}

/** API `grc.map`: lead, auditor, validator org-wide; blue analyst on assigned missions. */
export function canMapControls(org: Org | null, missionId?: string): boolean {
  return isLead(org) || isAuditor(org) || hasRole(org, "validator") || hasRole(org, "blue_analyst", missionId);
}

/** API `grc.report` for org-wide coverage; mission-scoped coverage only needs finding.list. */
export function canReportOrgCoverage(org: Org | null): boolean {
  return isAdmin(org) || isLead(org) || isAuditor(org);
}

export function canStartAgents(org: Org | null): boolean {
  if (!org || isAdmin(org)) return false;
  return (
    isLead(org) ||
    hasRole(org, "red_operator") ||
    hasRole(org, "blue_analyst")
  );
}

export function canApproveRemediate(org: Org | null): boolean {
  return isLead(org) && !isAdmin(org);
}

/** API `remediate.draft`: lead, blue analyst, or fix evaluator. */
export function canDraftRemediate(org: Org | null, missionId?: string): boolean {
  if (!org || isAdmin(org)) return false;
  return isLead(org) || hasRole(org, "blue_analyst", missionId) || hasRole(org, "fix_evaluator", missionId);
}

export function canKill(org: Org | null): boolean {
  return isAdmin(org) || isLead(org);
}

export function formatRole(role: string): string {
  return role.replaceAll("_", " ");
}
