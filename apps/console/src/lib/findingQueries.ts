import { api, apiPages } from "../api";
import { MISSION_FANOUT_LIMIT, mapPool } from "./pool";
import type { AgentRosterItem, Finding, Mission } from "../types";

export type FindingsHubRow = {
  finding: Finding;
  missionId: string;
  mission: Mission;
  agents: AgentRosterItem[];
  missionName: string;
};

export function listMissionFindings(missionId: string, signal?: AbortSignal) {
  return apiPages<Finding>(`/v1/missions/${missionId}/findings`, signal);
}

async function missionRows(mission: Mission, signal?: AbortSignal): Promise<FindingsHubRow[]> {
  signal?.throwIfAborted();
  const findings = await listMissionFindings(mission.id, signal);
  if (findings.length === 0) return [];
  const agents = await api<{ items: AgentRosterItem[] }>(
    `/v1/missions/${mission.id}/agents`,
    { signal },
    { silent: true },
  ).then((page) => page.items, () => []);
  return findings.map((finding) => ({
    finding,
    missionId: mission.id,
    mission,
    agents,
    missionName: mission.name,
  }));
}

export async function listFindingsHubRows(missions: Mission[], signal?: AbortSignal) {
  const settled = await mapPool(missions, MISSION_FANOUT_LIMIT, (mission) =>
    missionRows(mission, signal).then(
      (rows) => ({ rows, error: null as unknown }),
      (error: unknown) => ({ rows: [] as FindingsHubRow[], error }),
    ),
  );
  signal?.throwIfAborted();
  const rows = settled.flatMap((result) => result.rows);
  const error = settled.find((result) => result.error != null)?.error ?? null;
  rows.sort((a, b) => b.finding.createdAt.localeCompare(a.finding.createdAt));
  return { rows, error };
}
