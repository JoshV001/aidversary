import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { AgentRoleMark } from "../components/AgentRoleMark";
import { ErrorBanner } from "../components/ErrorBanner";
import { EmptyState, SkeletonRows } from "../components/Feedback";
import { Icon } from "../components/Icon";
import { ProviderMark } from "../components/ProviderMark";
import { Shell } from "../components/Shell";
import { StatusMark } from "../components/StatusMark";
import { resolveOrgId } from "../config";
import {
  AGENT_ROLE_LABEL,
  agentLiveState,
  agentsForMission,
  enginesForMission,
  roleForAgentId,
  type AgentLiveState,
} from "../lib/findingAgents";
import { useMissions, useOrg, usePageTitle } from "../lib/hooks";
import { runViewTransition, staggerDelay } from "../lib/motion";
import { normalizeProviderId, providerById } from "../lib/providers";
import { canCreateMission } from "../lib/roles";
import type { AgentRosterItem, Mission } from "../types";

const VIEW_KEY = "aidversary.missions.view";
type MissionView = "list" | "cards";

function NewMissionCta() {
  return (
    <Link className="cta-new-mission" to="/missions/new" data-testid="new-mission-cta">
      <span className="cta-new-mission-mark" aria-hidden="true">
        <Icon name="plus" size={18} />
      </span>
      New mission
    </Link>
  );
}

function readView(): MissionView {
  try {
    const raw = localStorage.getItem(VIEW_KEY);
    return raw === "cards" ? "cards" : "list";
  } catch {
    return "list";
  }
}

function liveLabel(state: AgentLiveState): string {
  if (state === "live") return "live";
  if (state === "stopped") return "stopped";
  return "idle";
}

function MissionAgents({ agents }: { agents: AgentRosterItem[] }) {
  if (agents.length === 0) {
    return <span className="muted mission-agents-empty">—</span>;
  }
  return (
    <span className="mission-agents" aria-label="Agents">
      {agents.map((agent) => {
        const role = roleForAgentId(agent.id, agents);
        const live = agentLiveState(agent);
        return (
          <span
            key={`${agent.missionId}:${agent.id}:${role}`}
            className={`mission-agent-chip live-${live}`}
            title={`${AGENT_ROLE_LABEL[role]} · ${agent.status} · ${liveLabel(live)} · ${new Date(agent.lastSeenAt).toLocaleString()}`}
          >
            <AgentRoleMark role={role} size={12} />
            <span className={`agent-live-dot live-${live}`} aria-hidden="true" />
            <span className="sr-only">
              {AGENT_ROLE_LABEL[role]} {liveLabel(live)}
            </span>
          </span>
        );
      })}
    </span>
  );
}

function MissionEngines({ mission }: { mission: Mission }) {
  const engines = enginesForMission(mission);
  if (engines.length === 0) {
    return <span className="muted">—</span>;
  }
  return (
    <span className="mission-engines" aria-label="Engines">
      {engines.map((engine) => {
        const providerId = normalizeProviderId(engine.providerId);
        const label = providerById(providerId)?.short ?? engine.providerId;
        return (
          <span key={`${engine.role}:${engine.providerId}:${engine.model}`} className="mission-engine-chip" title={`${AGENT_ROLE_LABEL[engine.role]} · ${label} · ${engine.model}`}>
            <ProviderMark providerId={providerId} size={12} />
            <span className="mission-engine-text">
              <strong>{label}</strong>
              <span className="muted">{engine.model}</span>
            </span>
          </span>
        );
      })}
    </span>
  );
}

function MissionListRows({
  missions,
  agentsByMission,
}: {
  missions: Mission[];
  agentsByMission: Map<string, AgentRosterItem[]>;
}) {
  return (
    <section className="mission-board mission-board-list" aria-label="Mission list">
      <div className="mission-list-head" aria-hidden="true">
        <span>Mission</span>
        <span>Asset</span>
        <span>Agents</span>
        <span>Engines</span>
        <span>Status</span>
      </div>
      {missions.map((mission, index) => (
        <Link
          key={mission.id}
          to={`/missions/${mission.id}`}
          className="mission-row mission-row-list"
          style={staggerDelay(index, 30, 8)}
        >
          <span className="mission-col name">
            <span className="row-icon" aria-hidden="true">
              <Icon name="target" size={14} />
            </span>
            <strong>{mission.name}</strong>
          </span>
          <span className="mission-col asset muted">
            <span className="mission-asset-text">{mission.scope.assets?.[0]?.value ?? "no asset"}</span>
          </span>
          <span className="mission-col agents">
            <MissionAgents agents={agentsByMission.get(mission.id) ?? []} />
          </span>
          <span className="mission-col engines">
            <MissionEngines mission={mission} />
          </span>
          <span className="mission-col col-status">
            <StatusMark value={mission.status} />
          </span>
        </Link>
      ))}
    </section>
  );
}

function MissionCards({
  missions,
  agentsByMission,
}: {
  missions: Mission[];
  agentsByMission: Map<string, AgentRosterItem[]>;
}) {
  return (
    <section className="mission-card-grid" aria-label="Mission cards">
      {missions.map((mission, index) => (
        <Link
          key={mission.id}
          to={`/missions/${mission.id}`}
          className="mission-card"
          style={staggerDelay(index, 35, 8)}
        >
          <header>
            <span className="row-icon" aria-hidden="true">
              <Icon name="target" size={16} />
            </span>
            <StatusMark value={mission.status} />
          </header>
          <strong>{mission.name}</strong>
          <p className="muted">
            {mission.scope.assets?.[0]?.value ?? "no asset"} · cap {mission.impactTierMax}
          </p>
          <div className="mission-card-meta">
            <div>
              <span className="mission-card-label">Agents</span>
              <MissionAgents agents={agentsByMission.get(mission.id) ?? []} />
            </div>
            <div>
              <span className="mission-card-label">Engines</span>
              <MissionEngines mission={mission} />
            </div>
          </div>
          {mission.description ? <p className="mission-card-desc">{mission.description}</p> : null}
        </Link>
      ))}
    </section>
  );
}

export function MissionList() {
  const [query] = useSearchParams();
  const archived = query.get("archive") === "archived";
  return <MissionListView key={String(archived)} archived={archived} />;
}

function MissionListView({ archived }: { archived: boolean }) {
  usePageTitle("Missions");
  const { org, error: orgError, loading: orgLoading } = useOrg();
  const { missions, error, loading, reload: reloadMissions } = useMissions({ archived, allPages: true });
  const [agents, setAgents] = useState<AgentRosterItem[]>([]);
  const [agentsError, setAgentsError] = useState<unknown>(null);
  const [view, setView] = useState<MissionView>(() => readView());
  // Show while org loads so Lead never flashes an empty CTA row; hide only after we know they cannot create.
  const showCreate = orgLoading || canCreateMission(org);

  const needsLive = useMemo(
    () => (missions ?? []).some((mission) => mission.status === "running" || mission.status === "paused"),
    [missions],
  );

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      /* ignore */
    }
  }, [view]);

  useEffect(() => {
    let cancelled = false;
    async function loadAgents() {
      try {
        const page = await api<{ items: AgentRosterItem[] }>(`/v1/orgs/${resolveOrgId()}/agents`, {}, { silent: true });
        if (!cancelled) {
          setAgents(page.items);
          setAgentsError(null);
        }
      } catch (reason) {
        if (!cancelled) setAgentsError(reason);
      }
    }
    void loadAgents();
    const timer = window.setInterval(() => {
      void loadAgents();
      if (needsLive) void reloadMissions().catch(() => undefined);
    }, needsLive ? 4000 : 12000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [needsLive, reloadMissions]);

  const agentsByMission = useMemo(() => {
    const map = new Map<string, AgentRosterItem[]>();
    for (const mission of missions ?? []) {
      map.set(mission.id, agentsForMission(mission.id, agents));
    }
    return map;
  }, [missions, agents]);

  return (
    <Shell tone="brand">
      <section className="mission-hero">
        <p className="eyebrow">Operator console</p>
        <h1 className="display-brand">
          AIdversary
          <span>Missions</span>
        </h1>
        <p className="lede">
          Lab-scoped engagements only. Authorize, run, kill, and export NIST CSF evidence — never a secret, never an exploit playbook.
        </p>
        <div className="cta-row mission-cta-row">
          {!archived && showCreate && <NewMissionCta />}
          <Link className="ghost-link" to={archived ? "/missions" : "/missions?archive=archived"}>
            {archived ? "Current missions" : "Archived missions"}
          </Link>
          <Link className="ghost-link" to="/org">
            <Icon name="building" size={16} />
            Organization
          </Link>
          {(missions ?? []).length > 0 && (
            <div className="view-toggle" role="group" aria-label="Mission layout">
              <button
                type="button"
                className={view === "list" ? "is-active" : undefined}
                aria-pressed={view === "list"}
                onClick={() => runViewTransition(() => setView("list"))}
              >
                <Icon name="menu" size={14} />
                List
              </button>
              <button
                type="button"
                className={view === "cards" ? "is-active" : undefined}
                aria-pressed={view === "cards"}
                onClick={() => runViewTransition(() => setView("cards"))}
              >
                <Icon name="grid" size={14} />
                Cards
              </button>
            </div>
          )}
        </div>
      </section>

      {archived && <h2>Archived missions</h2>}
      <ErrorBanner error={orgError ?? error ?? agentsError} />

      {loading ? (
        <SkeletonRows rows={4} />
      ) : (missions ?? []).length === 0 ? (
        <EmptyState icon="target" title="No missions in this view">
          {archived ? "Archived missions you can access appear here." : showCreate ? (
            <>
              <p>Create a lab-scoped mission to get started.</p>
              <div className="cta-row" style={{ marginTop: "0.85rem" }}>
                <NewMissionCta />
              </div>
            </>
          ) : (
            "Missions you are assigned to appear here."
          )}
        </EmptyState>
      ) : view === "cards" ? (
        <MissionCards missions={missions ?? []} agentsByMission={agentsByMission} />
      ) : (
        <MissionListRows missions={missions ?? []} agentsByMission={agentsByMission} />
      )}
    </Shell>
  );
}
