import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import {
  engineForFinding,
  primaryRoleForFinding,
  type AgentRoleSlot,
} from "../lib/findingAgents";
import { normalizeProviderId, providerById } from "../lib/providers";
import { loadFrameworks } from "../lib/grc";
import { runViewTransition, staggerDelay } from "../lib/motion";
import type { AgentRosterItem, ControlRecord, Finding, FrameworkSummary, Mission } from "../types";
import { AgentRoleMark } from "./AgentRoleMark";
import { MappingChips } from "./MappingChips";
import { EmptyState } from "./Feedback";
import { Icon } from "./Icon";
import { ProviderMark } from "./ProviderMark";
import { SeverityMark } from "./SeverityMark";
import { StatusMark } from "./StatusMark";

type ChainMeta = {
  id: string;
  title: string;
  impactSummary: string;
  contentHash: string;
  sink?: { kind?: string };
};

type FindingExtras = {
  breaks: string[];
  chain: ChainMeta | null;
};

function EngineCell({ providerId, model }: { providerId: string; model: string }) {
  const normalized = normalizeProviderId(providerId);
  const label = providerById(normalized)?.short ?? providerId;
  return (
    <span className="finding-engine">
      <ProviderMark providerId={normalized} size={13} />
      <span className="finding-engine-text">
        <strong>{label}</strong>
        <span className="sep" aria-hidden="true">
          ·
        </span>
        <span className="muted">{model}</span>
      </span>
    </span>
  );
}

function FindingDetailPanel({
  finding,
  missionId,
  role,
  engine,
  extras,
  loading,
  titleVt,
  frameworks,
}: {
  finding: Finding;
  missionId: string;
  role: AgentRoleSlot;
  engine: { providerId: string; model: string };
  extras: FindingExtras | null;
  loading: boolean;
  titleVt: string;
  frameworks: FrameworkSummary[] | null;
}) {
  return (
    <div className="finding-expand-panel">
      <header className="finding-expand-head">
        <AgentRoleMark role={role} size={15} showLabel />
        <h3 className="finding-expand-title" style={{ viewTransitionName: titleVt } as CSSProperties}>
          {finding.title}
        </h3>
        <StatusMark value={finding.status} />
      </header>

      <p className="finding-expand-summary">{finding.summary}</p>

      <dl className="finding-expand-meta">
        <div>
          <dt>Severity</dt>
          <dd>
            <SeverityMark value={finding.severity} />
          </dd>
        </div>
        <div>
          <dt>Engine</dt>
          <dd>
            <EngineCell providerId={engine.providerId} model={engine.model} />
          </dd>
        </div>
        <div>
          <dt>CWE</dt>
          <dd>{finding.cweIds.length ? finding.cweIds.join(", ") : "none"}</dd>
        </div>
        <div>
          <dt>Agents</dt>
          <dd className="finding-agent-ids">
            <span title="Created by">{finding.createdByAgentId ?? "—"}</span>
            {finding.validatedByAgentId ? (
              <span title="Validated by"> · validated {finding.validatedByAgentId.slice(0, 8)}…</span>
            ) : null}
          </dd>
        </div>
      </dl>

      {loading && <p className="muted finding-expand-loading">Loading detail…</p>}

      {!loading && extras && (
        <div className="finding-expand-body">
          <section>
            <h4>
              <Icon name="shield" size={14} />
              Framework mappings
            </h4>
            <MappingChips mappings={finding.mappings} frameworks={frameworks} />
            {extras.breaks.length > 0 && (
              <p className="muted fineprint">
                Legacy control records: {extras.breaks.join(", ")}
              </p>
            )}
          </section>
          {extras.chain && (
            <section>
              <h4>
                <Icon name="link" size={14} />
                Chain metadata
              </h4>
              <p>{extras.chain.impactSummary}</p>
              <p className="muted">
                Sink {extras.chain.sink?.kind ?? "unknown"} · hash{" "}
                <code>{extras.chain.contentHash.slice(0, 16)}…</code>
              </p>
            </section>
          )}
        </div>
      )}

      <div className="finding-expand-actions">
        <Link className="ghost-link" to={`/missions/${missionId}/findings/${finding.id}`}>
          <Icon name="search" size={14} />
          Open full finding
        </Link>
      </div>
    </div>
  );
}

export type FindingsTableRow = {
  finding: Finding;
  missionId: string;
  mission?: Mission | null;
  agents?: AgentRosterItem[];
  missionName?: string;
};

export function FindingsTable({
  missionId,
  mission,
  findings,
  agents = [],
  rows,
  emptyHint,
  showMission = false,
}: {
  missionId?: string;
  mission?: Mission | null;
  findings?: Finding[];
  agents?: AgentRosterItem[];
  rows?: FindingsTableRow[];
  emptyHint?: string;
  showMission?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [extrasById, setExtrasById] = useState<Record<string, FindingExtras>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [frameworks, setFrameworks] = useState<FrameworkSummary[] | null>(null);
  const cacheRef = useRef(extrasById);
  cacheRef.current = extrasById;

  useEffect(() => {
    void loadFrameworks().then((page) => setFrameworks(page.items), () => setFrameworks([]));
  }, []);

  const items: FindingsTableRow[] = useMemo(
    () =>
      rows ??
      (findings ?? []).map((finding) => ({
        finding,
        missionId: missionId ?? finding.missionId,
        mission,
        agents,
        missionName: mission?.name,
      })),
    [rows, findings, missionId, mission, agents],
  );

  useEffect(() => {
    if (!expandedId) return;
    if (cacheRef.current[expandedId]) return;
    const row = items.find((item) => item.finding.id === expandedId);
    if (!row) return;
    let cancelled = false;
    setLoadingId(expandedId);
    void (async () => {
      try {
        const controlPage = await api<{ items: ControlRecord[] }>(
          `/v1/missions/${row.missionId}/controls`,
        ).catch(() => ({ items: [] as ControlRecord[] }));
        const breaks = controlPage.items
          .filter((item) => item.findingId === expandedId)
          .flatMap((item) => item.controlIds);
        let chain: ChainMeta | null = null;
        if (row.finding.exploitChainId) {
          chain = await api<ChainMeta>(`/v1/exploit-chains/${row.finding.exploitChainId}`).catch(() => null);
        }
        if (!cancelled) {
          setExtrasById((prev) => ({ ...prev, [expandedId]: { breaks, chain } }));
        }
      } finally {
        if (!cancelled) setLoadingId((current) => (current === expandedId ? null : current));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [expandedId, items]);

  function toggle(id: string) {
    runViewTransition(() => {
      setExpandedId((current) => (current === id ? null : id));
    });
  }

  if (items.length === 0) {
    return (
      <EmptyState icon="search" title="No findings yet">
        {emptyHint ?? "Findings appear here once agents report against lab targets."}
      </EmptyState>
    );
  }

  return (
    <div className={`findings-table${showMission ? " has-mission" : ""}`} aria-label="Findings">
      <div className="findings-table-head" aria-hidden="true">
        <span className="col-agent">
          Agent
        </span>
        <span className="col-title">
          Title
        </span>
        <span className="col-status">
          Status
        </span>
        <span className="col-severity">
          Severity
        </span>
        <span className="col-engine">
          Engine
        </span>
        {showMission && (
          <span className="col-mission">
            Mission
          </span>
        )}
        <span className="findings-head-spacer" aria-hidden="true" />
      </div>
      <ul className="findings-table-body">
        {items.map((row, index) => {
          const { finding } = row;
          const rowAgents = row.agents ?? agents;
          const role = primaryRoleForFinding(finding, rowAgents);
          const engine = engineForFinding(finding, row.mission ?? mission, rowAgents);
          const expanded = expandedId === finding.id;
          const titleVt = expanded ? `finding-title-${uid}-${finding.id}` : "none";
          return (
            <li
              key={finding.id}
              className={`finding-row${expanded ? " is-expanded" : ""}`}
              style={staggerDelay(index, 22, 10)}
            >
              <button
                type="button"
                className="finding-row-main"
                aria-expanded={expanded}
                onClick={() => toggle(finding.id)}
              >
                <span className="finding-col agent">
                  <AgentRoleMark role={role} size={14} />
                </span>
                <span className="finding-col title">
                  <strong
                    className="finding-row-title"
                    style={
                      expanded
                        ? undefined
                        : ({ viewTransitionName: `finding-title-${uid}-${finding.id}` } as CSSProperties)
                    }
                  >
                    {finding.title}
                  </strong>
                  <MappingChips mappings={finding.mappings} frameworks={frameworks} compact limit={3} />
                </span>
                <span className="finding-col col-status">
                  <StatusMark value={finding.status} />
                </span>
                <span className="finding-col severity">
                  <SeverityMark value={finding.severity} compact />
                </span>
                <span className="finding-col engine">
                  <EngineCell providerId={engine.providerId} model={engine.model} />
                </span>
                {showMission && (
                  <span className="finding-col mission muted">
                    <span className="finding-mission-text">
                      {row.missionName ?? row.mission?.name ?? "—"}
                    </span>
                  </span>
                )}
                <span className={`finding-chevron${expanded ? " is-open" : ""}`} aria-hidden="true">
                  <Icon name="chevronRight" size={14} />
                </span>
              </button>
              <div className={`finding-expand${expanded ? " is-open" : ""}`} role="region">
                <div className="finding-expand-inner">
                  {expanded && (
                    <FindingDetailPanel
                      finding={finding}
                      missionId={row.missionId}
                      role={role}
                      engine={engine}
                      extras={extrasById[finding.id] ?? null}
                      loading={loadingId === finding.id}
                      titleVt={titleVt}
                      frameworks={frameworks}
                    />
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
