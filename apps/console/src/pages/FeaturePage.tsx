import { ReactNode, useEffect, useMemo, useState } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { DataList, DataRow } from "../components/DataList";
import { ErrorBanner } from "../components/ErrorBanner";
import { AsyncButton, EmptyState, SkeletonRows } from "../components/Feedback";
import { FindingsTable } from "../components/FindingsTable";
import { Icon } from "../components/Icon";
import { Heatmap } from "../components/Heatmap";
import { PageHead } from "../components/PageHead";
import { Shell } from "../components/Shell";
import { StatusMark } from "../components/StatusMark";
import { StubNotice } from "../components/StubNotice";
import { frameworkLabel, loadFrameworks, matchesMappingFilter } from "../lib/grc";
import { listFindingsHubRows, type FindingsHubRow } from "../lib/findingQueries";
import { useMissions, useOrg, usePageTitle } from "../lib/hooks";
import { runViewTransition } from "../lib/motion";
import { MISSION_FANOUT_LIMIT, mapPool } from "../lib/pool";
import { AGENT_ROLE_LABEL, normalizeAgentRole } from "../lib/findingAgents";
import { canExportGrc, canKill, formatRole, isAdmin, isLead } from "../lib/roles";
import { FEATURE_COPY, NAV_ICONS, NAV_SECTIONS } from "../nav";
import { resolveOrgId } from "../config";
import type {
  AgentRosterItem,
  ChainListItem,
  ControlRecord,
  DetectionRule,
  EvidencePacket,
  FrameworkSummary,
  LabTarget,
  Mission,
  OpsStatus,
  ProofListItem,
  RetestListItem,
  SandboxItem,
} from "../types";

const FINDINGS_VIEW_KEY = "aidversary.findings.view";
type FindingsHubView = "mission" | "recent";

function readFindingsView(): FindingsHubView {
  try {
    return localStorage.getItem(FINDINGS_VIEW_KEY) === "recent" ? "recent" : "mission";
  } catch {
    return "mission";
  }
}

const OPS_ROUTE: Record<string, string> = {
  gateway: "/v1/gateway/status",
  proxy: "/v1/proxy/status",
  broker: "/v1/broker/status",
  orchestrator: "/v1/orchestrator/status",
  compose: "/v1/deploy/compose/status",
  openshell: "/v1/deploy/openshell/status",
  spiffe: "/v1/identity/workloads",
  eval: "/v1/eval/status",
  roe: "/v1/governance/roe/status",
  dpa: "/v1/governance/dpa/status",
  vector: "/v1/governance/vector/status",
};

function featureEyebrow(featureId: string): string {
  return NAV_SECTIONS.find((section) => section.items.some((item) => item.id === featureId))?.label ?? "Console";
}

function agentTitle(role: string | null): string {
  const slot = normalizeAgentRole(role);
  if (slot) return AGENT_ROLE_LABEL[slot];
  return role ? formatRole(role) : "Agent";
}

export function FeatureShell({ featureId, children }: { featureId: string; children?: ReactNode }) {
  const copy = FEATURE_COPY[featureId];
  usePageTitle(copy?.title ?? "Feature");
  if (!copy) {
    return (
      <Shell>
        <EmptyState icon="alert" title="Unknown feature">
          <Link to="/missions">Back to missions</Link>
        </EmptyState>
      </Shell>
    );
  }
  return (
    <Shell>
      <PageHead
        eyebrow={featureEyebrow(featureId)}
        title={
          <div className="feature-title">
            <span className="row-icon" aria-hidden="true">
              <Icon name={NAV_ICONS[featureId] ?? "info"} />
            </span>
            <h1>{copy.title}</h1>
          </div>
        }
        lede={copy.summary}
      />
      {copy.missing && copy.missing.length > 0 && (
        <StubNotice
          title="Not fully exposed in the API yet"
          detail={`Missing or incomplete: ${copy.missing.join("; ")}.`}
        />
      )}
      {children}
    </Shell>
  );
}

export function FeaturePage() {
  const params = useParams();
  const location = useLocation();
  const fromPath = location.pathname.split("/").filter(Boolean).pop() ?? "";
  const featureId = params.featureId || fromPath;
  if (featureId === "roe" || featureId === "dpa") return <GovernanceHub kind={featureId} />;
  if (OPS_ROUTE[featureId]) return <OperatorStatusHub featureId={featureId} />;
  return (
    <FeatureShell featureId={featureId}>
      <EmptyState icon="layers" title="Planned surface">
        This console view lands with its API. The sidebar keeps it visible so the roadmap stays honest.
      </EmptyState>
    </FeatureShell>
  );
}

export function GovernanceHub({ kind }: { kind: "roe" | "dpa" }) {
  const { missions } = useMissions();
  const [templates, setTemplates] = useState<Array<{ id: string; title: string; filename: string; summary: string }> | null>(
    null,
  );
  const [attachments, setAttachments] = useState<
    Array<{ id: string; title: string; filename: string; contentHash: string; missionId: string | null; byteLength: number }> | null
  >(null);
  const [opened, setOpened] = useState<{ id: string; title: string; contentText: string; filename: string } | null>(null);
  const [missionId, setMissionId] = useState("");
  const [title, setTitle] = useState(kind === "roe" ? "Engagement RoE" : "DPA sketch");
  const [contentText, setContentText] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [status, setStatus] = useState<OpsStatus | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const reload = () => {
    setError(null);
    api<{ items: Array<{ id: string; title: string; filename: string; summary: string }> }>(`/v1/templates/${kind}`)
      .then((page) => setTemplates(page.items))
      .catch((reason) => {
        setError(reason);
        setTemplates([]);
      });
    api<{
      items: Array<{ id: string; title: string; filename: string; contentHash: string; missionId: string | null; byteLength: number }>;
    }>(`/v1/orgs/${resolveOrgId()}/attachments?kind=${kind}`)
      .then((page) => setAttachments(page.items))
      .catch((reason) => {
        setError(reason);
        setAttachments([]);
      });
    api<OpsStatus>(`/v1/governance/${kind}/status`)
      .then(setStatus)
      .catch(() => setStatus(null));
  };

  useEffect(() => {
    reload();
  }, [kind]);

  useEffect(() => {
    if (!missions?.length || missionId) return;
    setMissionId(missions[0]!.id);
  }, [missions, missionId]);

  return (
    <FeatureShell featureId={kind}>
      <ErrorBanner error={error} />
      {status && (
        <p className="muted">
          <StatusMark value={status.status} /> · templates={String(status.templates ?? "—")} · stored=
          {String(status.attachments ?? "—")}
        </p>
      )}
      {templates === null && <SkeletonRows rows={2} />}
      <DataList>
        {(templates ?? []).map((template) => (
          <DataRow
            key={template.id}
            title={template.title}
            meta={
              <>
                {template.summary} · <code>{template.filename}</code>
              </>
            }
            aside={
              <AsyncButton
                icon="file"
                onAction={() => {
                  setError(null);
                  return api<{ contentText: string; title: string; id: string }>(`/v1/templates/${kind}/${template.id}`).then(
                    (full) => {
                      setTemplateId(full.id);
                      setTitle(full.title);
                      setContentText(full.contentText);
                      setOpened({ id: full.id, title: full.title, contentText: full.contentText, filename: template.filename });
                      setNotice(`Loaded template ${full.id}.`);
                    },
                  );
                }}
              >
                Load template
              </AsyncButton>
            }
          />
        ))}
      </DataList>
      <div className="stack form-panel">
        <label>
          Mission (optional store target)
          <select value={missionId} onChange={(event) => setMissionId(event.target.value)}>
            <option value="">Org store only</option>
            {(missions ?? []).map((mission) => (
              <option key={mission.id} value={mission.id}>
                {mission.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Title
          <input value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label>
          Content (markdown text)
          <textarea value={contentText} onChange={(event) => setContentText(event.target.value)} rows={8} />
        </label>
        <AsyncButton
          className="primary"
          icon="file"
          onAction={() => {
            setError(null);
            setNotice(null);
            const body = JSON.stringify({
              kind,
              title,
              ...(templateId ? { templateId } : {}),
              ...(contentText ? { contentText } : {}),
            });
            const path = missionId ? `/v1/missions/${missionId}/attachments` : `/v1/orgs/${resolveOrgId()}/attachments`;
            return api<{ id: string; contentHash: string }>(path, { method: "POST", body })
              .then((row) => {
                setNotice(`Stored ${row.id} · sha256 ${row.contentHash.slice(0, 12)}…`);
                reload();
              })
              .catch(setError);
          }}
        >
          Store {kind.toUpperCase()} attachment
        </AsyncButton>
        {notice && <p className="notice">{notice}</p>}
      </div>
      <DataList>
        {(attachments ?? []).map((row) => (
          <DataRow
            key={row.id}
            title={row.title}
            meta={
              <>
                {row.filename} · {row.byteLength}B · <code>{row.contentHash.slice(0, 12)}</code>…
                {row.missionId ? (
                  <>
                    {" "}
                    · <Link to={`/missions/${row.missionId}`}>mission {row.missionId.slice(0, 8)}</Link>
                  </>
                ) : (
                  " · org"
                )}
              </>
            }
            aside={
              <AsyncButton
                icon="file"
                onAction={() => {
                  setError(null);
                  return api<{ id: string; title: string; contentText: string; filename: string }>(`/v1/attachments/${row.id}`).then(
                    (full) => {
                      setOpened(full);
                      setNotice(`Opened ${full.title}.`);
                    },
                  );
                }}
              >
                View
              </AsyncButton>
            }
          />
        ))}
      </DataList>
      {opened && (
        <div className="stack form-panel">
          <h2>{opened.title}</h2>
          <p className="muted">{opened.filename}</p>
          <pre className="status-json" tabIndex={0}>
            {opened.contentText}
          </pre>
        </div>
      )}
      {attachments?.length === 0 && (
        <EmptyState icon="file" title={`No ${kind.toUpperCase()} attachments yet`}>
          Load a template above, optionally pick a mission, then store markdown text. Saved attachments can be opened here.
        </EmptyState>
      )}
    </FeatureShell>
  );
}

export function OperatorStatusHub({ featureId }: { featureId: string }) {
  const [status, setStatus] = useState<OpsStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const path = OPS_ROUTE[featureId];
  useEffect(() => {
    if (!path) return;
    setStatus(null);
    setError(null);
    api<OpsStatus>(path)
      .then(setStatus)
      .catch((reason) => {
        setError(reason);
        setStatus(null);
      });
  }, [path]);
  return (
    <FeatureShell featureId={featureId}>
      <ErrorBanner error={error} />
      {featureId === "gateway" && (
        <p className="hint">
          Hosted adapters go live when a matching key, org secret, or Claude Code CLI is present. Platform MCP is stdio — see{" "}
          <code>apps/mcp/README.md</code> (not a sidebar page).
        </p>
      )}
      {featureId === "spiffe" && (
        <p className="hint">
          Kill revokes capability <code>jti</code>. SPIRE entry delete does not invalidate a cached JWT-SVID. Prefer-SPIFFE:
          host <code>OBSERVE_IDENTITY=prefer-spiffe</code> or compose override{" "}
          <code>docker-compose.prefer-spiffe.yml</code>.
        </p>
      )}
      {status === null && !error && <SkeletonRows rows={3} />}
      {status && (
        <div className="stack form-panel">
          <p>
            <StatusMark value={status.status} />{" "}
            <span className="muted">
              · {status.local ? "local probe" : "remote"} · available={String(status.available)}
            </span>
          </p>
          {status.detail && <p className="hint">{status.detail}</p>}
          {status.checkedAt && <p className="muted">Checked {status.checkedAt}</p>}
          <pre className="status-json" tabIndex={0}>
            {JSON.stringify(status, null, 2)}
          </pre>
        </div>
      )}
      {!status && error ? (
        <EmptyState icon="alert" title="Status unavailable">
          Ops status requires an admin, lead, or auditor role.
        </EmptyState>
      ) : null}
    </FeatureShell>
  );
}

export function FindingsHub() {
  const { missions, loading: missionsLoading, error: missionError } = useMissions({ allPages: true });
  const [search, setSearch] = useSearchParams();
  const frameworkFilter = search.get("framework") ?? "";
  const controlFilter = search.get("control") ?? "";
  const [frameworks, setFrameworks] = useState<FrameworkSummary[] | null>(null);
  const [rows, setRows] = useState<FindingsHubRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [view, setView] = useState<FindingsHubView>(() => readFindingsView());

  useEffect(() => {
    void loadFrameworks().then((page) => setFrameworks(page.items), () => setFrameworks([]));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(FINDINGS_VIEW_KEY, view);
    } catch {
      /* ignore */
    }
  }, [view]);

  useEffect(() => {
    if (!missions) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void listFindingsHubRows(missions, controller.signal)
      .then(({ rows: next, error: reason }) => {
        if (controller.signal.aborted) return;
        setRows(next);
        setError(reason);
      }, (reason: unknown) => {
        if (!controller.signal.aborted) setError(reason);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [missions]);

  const filteredRows = useMemo(
    () =>
      rows.filter((row) => matchesMappingFilter(row.finding.mappings, frameworkFilter, controlFilter)),
    [rows, frameworkFilter, controlFilter],
  );

  const filteredByMission = useMemo(() => {
    const groups = new Map<
      string,
      { mission: Mission; agents: AgentRosterItem[]; rows: FindingsHubRow[]; latestAt: string }
    >();
    for (const row of filteredRows) {
      const existing = groups.get(row.missionId);
      if (existing) {
        existing.rows.push(row);
        if (row.finding.createdAt > existing.latestAt) existing.latestAt = row.finding.createdAt;
      } else {
        groups.set(row.missionId, {
          mission: row.mission,
          agents: row.agents,
          rows: [row],
          latestAt: row.finding.createdAt,
        });
      }
    }
    return [...groups.values()]
      .map((group) => ({
        ...group,
        rows: [...group.rows].sort((a, b) => b.finding.createdAt.localeCompare(a.finding.createdAt)),
      }))
      .sort((a, b) => b.latestAt.localeCompare(a.latestAt));
  }, [filteredRows]);

  const missionCount = missions?.length ?? 0;
  const filterActive = Boolean(frameworkFilter || controlFilter);
  return (
    <FeatureShell featureId="findings">
      <div className="findings-hub-toolbar grc-findings-filter">
        <p className="muted findings-hub-count">
          {loading || missionsLoading
            ? "Loading…"
            : `${filteredRows.length} finding${filteredRows.length === 1 ? "" : "s"}${filterActive ? " (filtered)" : ""} across ${missionCount} mission${
                missionCount === 1 ? "" : "s"
              }`}
        </p>
        <label className="grc-filter-field">
          <span className="sr-only">Framework</span>
          <select
            value={frameworkFilter}
            onChange={(event) => {
              setSearch((params) => {
                const next = new URLSearchParams(params);
                const value = event.target.value;
                if (value) next.set("framework", value);
                else next.delete("framework");
                if (!value) next.delete("control");
                return next;
              });
            }}
          >
            <option value="">All frameworks</option>
            {(frameworks ?? []).map((framework) => (
              <option key={framework.id} value={framework.id}>
                {framework.shortName}
              </option>
            ))}
          </select>
        </label>
        <label className="grc-filter-field">
          <span className="sr-only">Control</span>
          <input
            value={controlFilter}
            placeholder={frameworkFilter ? "Control id" : "Control id (pick framework)"}
            disabled={!frameworkFilter}
            onChange={(event) => {
              setSearch((params) => {
                const next = new URLSearchParams(params);
                const value = event.target.value.trim();
                if (value) next.set("control", value);
                else next.delete("control");
                return next;
              });
            }}
          />
        </label>
        {filterActive && (
          <button
            type="button"
            className="ghost"
            onClick={() => setSearch((params) => {
              const next = new URLSearchParams(params);
              next.delete("framework");
              next.delete("control");
              return next;
            })}
          >
            Clear filter
          </button>
        )}
        <Link className="ghost-link" to="/grc">
          Coverage
        </Link>
        {rows.length > 0 && (
          <div className="view-toggle" role="group" aria-label="Findings layout">
            <button
              type="button"
              className={view === "mission" ? "is-active" : undefined}
              aria-pressed={view === "mission"}
              onClick={() => runViewTransition(() => setView("mission"))}
            >
              <Icon name="box" size={14} />
              By mission
            </button>
            <button
              type="button"
              className={view === "recent" ? "is-active" : undefined}
              aria-pressed={view === "recent"}
              onClick={() => runViewTransition(() => setView("recent"))}
            >
              <Icon name="menu" size={14} />
              Recent
            </button>
          </div>
        )}
      </div>
      <ErrorBanner error={error ?? missionError} />
      {(loading || missionsLoading) && <SkeletonRows rows={4} />}
      {filterActive && frameworkFilter && (
        <p className="hint">
          Showing findings mapped to{" "}
          <strong>
            {frameworkLabel(frameworks, frameworkFilter)}
            {controlFilter ? `:${controlFilter}` : ""}
          </strong>
          . <Link to={`/grc?framework=${encodeURIComponent(frameworkFilter)}`}>Open coverage view</Link>
        </p>
      )}
      {!loading && !missionsLoading && filteredRows.length > 0 && view === "recent" && (
        <FindingsTable rows={filteredRows} showMission />
      )}
      {!loading && !missionsLoading && filteredRows.length > 0 && view === "mission" && (
        <div className="findings-by-mission">
          {filteredByMission.map(({ mission, agents, rows: missionRows }) => (
            <section key={mission.id} className="findings-mission-group">
              <header className="findings-mission-head">
                <div>
                  <Link to={`/missions/${mission.id}`}>{mission.name}</Link>
                  <p className="muted">
                    {missionRows.length} finding{missionRows.length === 1 ? "" : "s"} · newest{" "}
                    {new Date(missionRows[0]?.finding.createdAt ?? mission.updatedAt ?? Date.now()).toLocaleString()}
                  </p>
                </div>
                <StatusMark value={mission.status} />
              </header>
              <FindingsTable
                missionId={mission.id}
                mission={mission}
                agents={agents}
                findings={missionRows.map((row) => row.finding)}
              />
            </section>
          ))}
        </div>
      )}
      {!loading && !missionsLoading && rows.length > 0 && filteredRows.length === 0 && (
        <EmptyState icon="search" title="No findings match this filter">
          Try clearing the framework/control filter or <Link to="/grc">check coverage</Link> for exercised controls.
        </EmptyState>
      )}
      {!loading && !missionsLoading && rows.length === 0 && !error && !missionError && (
        <EmptyState icon="search" title="No findings yet">
          Nothing across {missionCount} mission{missionCount === 1 ? "" : "s"}. Findings appear after a mission is
          authorized, started, and the observe loop finishes (draft/authorized-only missions stay empty). Open a{" "}
          <Link to="/missions">mission</Link> in <code>running</code> or <code>killed</code> state and check Agents.
        </EmptyState>
      )}
    </FeatureShell>
  );
}

export function AuditHub() {
  const { missions, error, loading } = useMissions({ allPages: true });
  const [q, setQ] = useState("");
  const [missionId, setMissionId] = useState("");
  const [items, setItems] = useState<Array<{
    id: string;
    action: string;
    actorType: string;
    actorId: string;
    missionId: string | null;
    createdAt: string;
    payload: unknown;
  }> | null>(null);
  const [searchError, setSearchError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const search = (nextQ = q, nextMission = missionId) => {
    setBusy(true);
    setSearchError(null);
    const params = new URLSearchParams();
    if (nextQ.trim()) params.set("q", nextQ.trim());
    if (nextMission) params.set("missionId", nextMission);
    params.set("limit", "100");
    return api<{ items: NonNullable<typeof items> }>(`/v1/orgs/${resolveOrgId()}/audit?${params.toString()}`)
      .then((page) => setItems(page.items))
      .catch((reason) => {
        setSearchError(reason);
        setItems([]);
      })
      .finally(() => setBusy(false));
  };

  useEffect(() => {
    void search("", "");
  }, []);

  return (
    <FeatureShell featureId="audit">
      <ErrorBanner error={error ?? searchError} />
      <div className="stack form-panel">
        <label>
          Search action, actor, or resource
          <input value={q} onChange={(event) => setQ(event.target.value)} placeholder="pack.bind, finding, actor id" />
        </label>
        <label>
          Mission
          <select value={missionId} onChange={(event) => setMissionId(event.target.value)}>
            <option value="">All missions and org events</option>
            {(missions ?? []).map((mission) => (
              <option key={mission.id} value={mission.id}>
                {mission.name}
              </option>
            ))}
          </select>
        </label>
        <AsyncButton className="primary" icon="search" onAction={() => search()}>
          Search audit
        </AsyncButton>
      </div>
      {(loading || busy) && <SkeletonRows rows={3} />}
      <ol className="timeline">
        {(items ?? []).map((item, index) => (
          <li key={item.id} style={{ animationDelay: `${Math.min(index, 10) * 30}ms` }}>
            <div className="timeline-dot" aria-hidden="true" />
            <div>
              <strong>{item.action}</strong>
              <span className="muted">
                {item.actorType} {item.actorId}
              </span>
              {item.missionId ? (
                <Link to={`/missions/${item.missionId}/audit`}>mission {item.missionId.slice(0, 8)}</Link>
              ) : (
                <span className="muted">org</span>
              )}
              <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
              <pre>{JSON.stringify(item.payload, null, 2)}</pre>
            </div>
          </li>
        ))}
      </ol>
      {items?.length === 0 && !busy && (
        <EmptyState icon="scroll" title="No matching audit events">
          Try a broader search, or open a mission timeline from the list below.
        </EmptyState>
      )}
      <DataList>
        {(missions ?? []).map((mission) => (
          <DataRow
            key={mission.id}
            title={<Link to={`/missions/${mission.id}/audit`}>{mission.name}</Link>}
            aside={<StatusMark value={mission.status} />}
          />
        ))}
      </DataList>
      {!loading && missions?.length === 0 && (
        <EmptyState icon="scroll" title="No missions to audit">
          Create a <Link to="/missions/new">mission</Link> first — audit timelines attach per mission.
        </EmptyState>
      )}
    </FeatureShell>
  );
}

export function AgentsHub() {
  const [agents, setAgents] = useState<AgentRosterItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const page = await api<{ items: AgentRosterItem[] }>(`/v1/orgs/${resolveOrgId()}/agents`);
        if (!cancelled) setAgents(page.items);
      } catch (reason) {
        if (!cancelled) {
          setError(reason);
          setAgents([]);
        }
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <FeatureShell featureId="agents">
      <ErrorBanner error={error} />
      {agents === null && <SkeletonRows rows={4} />}
      <DataList>
        {(agents ?? []).map((agent) => (
          <DataRow
            key={`${agent.missionId}:${agent.id}`}
            title={agentTitle(agent.role)}
            meta={
              <>
                <code>{agent.id}</code> · {agent.source} ·{" "}
                <Link to={`/missions/${agent.missionId}`}>{agent.missionName}</Link> · last seen{" "}
                {new Date(agent.lastSeenAt).toLocaleString()}
              </>
            }
            aside={<StatusMark value={agent.missionStatus} />}
          />
        ))}
      </DataList>
      {agents?.length === 0 && (
        <EmptyState icon="bot" title="No agents recorded">
          Worker ids appear after findings, retests, or agent audit events land.
        </EmptyState>
      )}
    </FeatureShell>
  );
}

export function GrcHub() {
  const { org } = useOrg();
  const { missions, loading: missionsLoading } = useMissions();
  const [controls, setControls] = useState<ControlRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const canExport = canExportGrc(org);

  useEffect(() => {
    void (async () => {
      try {
        const page = await api<{ items: ControlRecord[] }>(`/v1/orgs/${resolveOrgId()}/controls`);
        setControls(page.items);
      } catch (reason) {
        setError(reason);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  return (
    <FeatureShell featureId="grc">
      <ErrorBanner error={error} />
      {loading ? (
        <SkeletonRows rows={2} />
      ) : controls.length > 0 ? (
        <Heatmap controls={controls} />
      ) : (
        <EmptyState icon="chart" title="No control records yet">
          Export evidence from a mission to populate the heatmap.
        </EmptyState>
      )}
      <DataList>
        {(missions ?? []).map((mission) => (
          <DataRow
            key={mission.id}
            title={<Link to={`/missions/${mission.id}`}>{mission.name}</Link>}
            aside={canExport ? <span className="muted">Export from mission detail</span> : undefined}
          />
        ))}
      </DataList>
      {missionsLoading && <SkeletonRows rows={2} />}
    </FeatureShell>
  );
}

export function ExportsHub() {
  const { org } = useOrg();
  const { missions, error: missionError } = useMissions({ allPages: true });
  const [packet, setPacket] = useState<EvidencePacket | null>(null);
  const [selected, setSelected] = useState("");
  const [findingId, setFindingId] = useState("");
  const [note, setNote] = useState("");
  const [owner, setOwner] = useState("");
  const [compensateNotice, setCompensateNotice] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const canExport = canExportGrc(org);

  useEffect(() => {
    if (missions?.[0] && !selected) setSelected(missions[0].id);
  }, [missions, selected]);

  async function exportSelected() {
    if (!selected) return;
    setError(null);
    try {
      const body = JSON.stringify({
        ...(owner.trim() ? { owner: owner.trim() } : {}),
        ...(note.trim() ? { compensatingNote: note.trim() } : {}),
      });
      setPacket(await api<EvidencePacket>(`/v1/missions/${selected}/exports/grc`, { method: "POST", body }));
    } catch (reason) {
      setError(reason);
    }
  }

  return (
    <FeatureShell featureId="exports">
      <ErrorBanner error={error ?? missionError} />
      {!canExport && <p className="hint">Only engagement lead or auditor can export or write compensating notes.</p>}
      {canExport && (
        <div className="stack form-panel">
          <label>
            Mission
            <select value={selected} onChange={(event) => setSelected(event.target.value)}>
              {(missions ?? []).map((mission) => (
                <option key={mission.id} value={mission.id}>
                  {mission.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Owner (optional)
            <input value={owner} onChange={(event) => setOwner(event.target.value)} maxLength={120} />
          </label>
          <label>
            Compensating note (optional on export)
            <textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} rows={3} />
          </label>
          <AsyncButton className="primary" icon="file" onAction={exportSelected} disabled={!selected}>
            Prove to auditor
          </AsyncButton>
          <label>
            Finding id (validated)
            <input
              value={findingId}
              onChange={(event) => setFindingId(event.target.value)}
              placeholder="Validated finding id"
            />
          </label>
          <AsyncButton
            icon="lock"
            disabled={!selected || !findingId || !note.trim()}
            onAction={() => {
              setError(null);
              setCompensateNotice(null);
              return api(`/v1/missions/${selected}/controls/compensating`, {
                method: "PUT",
                body: JSON.stringify({ findingId, note: note.trim(), ...(owner.trim() ? { owner: owner.trim() } : {}) }),
              })
                .then(() => setCompensateNotice("Compensating control recorded."))
                .catch(setError);
            }}
          >
            Save compensating control
          </AsyncButton>
          {compensateNotice && <p className="notice">{compensateNotice}</p>}
        </div>
      )}
      {packet && (
        <div className="export-panel">
          <p className="hint">{packet.disclaimer}</p>
          <Heatmap controls={packet.controls} />
          <a className="primary" href={`data:application/pdf;base64,${packet.pdfBase64}`} download={`evidence-${selected}.pdf`}>
            <Icon name="download" size={16} />
            Download packet
          </a>
        </div>
      )}
    </FeatureShell>
  );
}

export function SandboxesHub() {
  const [items, setItems] = useState<SandboxItem[] | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<{ items: SandboxItem[]; source?: string }>(`/v1/orgs/${resolveOrgId()}/sandboxes`)
      .then((page) => {
        setItems(page.items);
        setSource(page.source ?? page.items[0]?.source ?? null);
      })
      .catch((reason) => {
        setError(reason);
        setItems([]);
      });
  }, []);
  return (
    <FeatureShell featureId="sandboxes">
      <ErrorBanner error={error} />
      {source && <p className="hint">Inventory source: {source}</p>}
      {items === null && <SkeletonRows rows={3} />}
      <DataList>
        {(items ?? []).map((row) => (
          <DataRow
            key={`${row.id}-${row.containerId ?? "derived"}`}
            mono
            title={row.id}
            meta={
              <>
                <Link to={`/missions/${row.missionId}`}>{row.missionName}</Link> · {row.network} · {row.driver} ·{" "}
                {row.identity}
                {row.state ? ` · ${row.state}` : ""}
                {row.spiffePreferred ? " · SPIFFE" : ""}
              </>
            }
            aside={<StatusMark value={row.missionStatus} />}
          />
        ))}
      </DataList>
      {items?.length === 0 && (
        <EmptyState icon="box" title="No active sandboxes">
          Live Docker inventory comes from the orchestrator when it is up; otherwise the API derives workers from running/paused missions.
        </EmptyState>
      )}
    </FeatureShell>
  );
}

export function LabHub() {
  const [items, setItems] = useState<LabTarget[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<{ items: LabTarget[]; note?: string }>("/v1/lab/targets")
      .then((page) => {
        setItems(page.items);
        setNote(page.note ?? null);
      })
      .catch((reason) => {
        setError(reason);
        setItems([]);
      });
  }, []);
  return (
    <FeatureShell featureId="lab">
      <ErrorBanner error={error} />
      {note && (
        <p className="hint">
          {/AIDVERSARY_LAB_TARGETS/.test(note)
            ? "Lab catalog for this org. Override targets in org settings when you bring your own hosts."
            : note}
        </p>
      )}
      {items === null && <SkeletonRows rows={3} />}
      <DataList>
        {(items ?? []).map((target) => (
          <DataRow
            key={target.id}
            title={target.name}
            meta={
              <>
                <code>
                  {target.host}:{target.ports.join(",")}
                </code>{" "}
                · {target.kind} · compose profile {target.profile}
              </>
            }
          />
        ))}
      </DataList>
      {items?.length === 0 && (
        <EmptyState icon="flask" title="No lab targets configured">
          Start the lab compose profiles, or add hosts in org settings.
        </EmptyState>
      )}
    </FeatureShell>
  );
}

export function ChainsHub() {
  const { missions, loading, error } = useMissions({ allPages: true });
  const [rows, setRows] = useState<Array<ChainListItem & { missionName: string }>>([]);
  const [busy, setBusy] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  useEffect(() => {
    if (!missions) return;
    void (async () => {
      try {
        const perMission = await mapPool(missions, MISSION_FANOUT_LIMIT, async (mission) => {
          const page = await api<{ items: ChainListItem[] }>(`/v1/missions/${mission.id}/exploit-chains`).catch(() => ({
            items: [] as ChainListItem[],
          }));
          return page.items.map((item) => ({ ...item, missionName: mission.name }));
        });
        setRows(perMission.flat());
      } catch (reason) {
        setLoadError(reason);
      } finally {
        setBusy(false);
      }
    })();
  }, [missions]);
  return (
    <FeatureShell featureId="chains">
      <ErrorBanner error={loadError ?? error} />
      {(busy || loading) && <SkeletonRows rows={3} />}
      <DataList>
        {rows.map((row) => (
          <DataRow
            key={row.id}
            title={
              row.findingId ? (
                <Link to={`/missions/${row.missionId}/findings/${row.findingId}`}>{row.title}</Link>
              ) : (
                <Link to={`/missions/${row.missionId}`}>{row.title}</Link>
              )
            }
            meta={
              <>
                <Link to={`/missions/${row.missionId}`}>{row.missionName}</Link> · sink {row.sinkKind ?? "unknown"} ·{" "}
                <code>{row.contentHash.slice(0, 12)}</code>…
              </>
            }
          />
        ))}
      </DataList>
      {!busy && rows.length === 0 && (
        <EmptyState icon="link" title="No exploit chains yet">
          Chains appear after a mission records a validated finding.
        </EmptyState>
      )}
    </FeatureShell>
  );
}

export function RetestsHub() {
  const { missions, loading, error } = useMissions({ allPages: true });
  const [rows, setRows] = useState<Array<RetestListItem & { missionName: string }>>([]);
  const [busy, setBusy] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  useEffect(() => {
    if (!missions) return;
    void (async () => {
      try {
        const perMission = await mapPool(missions, MISSION_FANOUT_LIMIT, async (mission) => {
          const page = await api<{ items: RetestListItem[] }>(`/v1/missions/${mission.id}/retests`).catch(() => ({
            items: [] as RetestListItem[],
          }));
          return page.items.map((item) => ({ ...item, missionName: mission.name }));
        });
        setRows(perMission.flat());
      } catch (reason) {
        setLoadError(reason);
      } finally {
        setBusy(false);
      }
    })();
  }, [missions]);
  return (
    <FeatureShell featureId="retests">
      <ErrorBanner error={loadError ?? error} />
      {(busy || loading) && <SkeletonRows rows={3} />}
      <DataList>
        {rows.map((row) => (
          <DataRow
            key={row.id}
            title={<Link to={`/missions/${row.missionId}`}>{row.missionName}</Link>}
            meta={
              <>
                steps {row.replayedStepCount}
                {row.blockedAtOrdinal != null ? ` · blocked@${row.blockedAtOrdinal}` : ""}
              </>
            }
            aside={<StatusMark value={row.outcome} />}
          />
        ))}
      </DataList>
      {!busy && rows.length === 0 && (
        <EmptyState icon="refresh" title="No retests yet">
          Replay a finding from its mission after remediation. Closed findings need a blocked retest.
        </EmptyState>
      )}
    </FeatureShell>
  );
}

export function ProofsHub() {
  const [items, setItems] = useState<ProofListItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<{ items: ProofListItem[] }>(`/v1/proofs?orgId=${resolveOrgId()}`)
      .then((page) => setItems(page.items))
      .catch((reason) => {
        setError(reason);
        setItems([]);
      });
  }, []);
  return (
    <FeatureShell featureId="proofs">
      <ErrorBanner error={error} />
      {items === null && <SkeletonRows rows={3} />}
      <DataList>
        {(items ?? []).map((row) => (
          <DataRow
            key={row.id}
            title={
              row.findingId ? (
                <Link to={`/missions/${row.missionId}/findings/${row.findingId}`}>{row.title}</Link>
              ) : (
                <Link to={`/missions/${row.missionId}`}>{row.title}</Link>
              )
            }
            meta={
              <>
                {row.sampleKind} · <code>{row.contentHash.slice(0, 12)}</code>…{row.proofRef ? ` · ${row.proofRef}` : ""}
              </>
            }
          />
        ))}
      </DataList>
      {items?.length === 0 && <EmptyState icon="archive" title="No proof refs yet" />}
    </FeatureShell>
  );
}

export function DetectionHub() {
  const { missions } = useMissions();
  const [rules, setRules] = useState<DetectionRule[] | null>(null);
  const [lines, setLines] = useState("juice-shop-root\nnoise\ndirectory-bind");
  const [result, setResult] = useState<{ detectRate: number | null; items: unknown[] } | null>(null);
  const [sarifText, setSarifText] = useState("");
  const [missionId, setMissionId] = useState("");
  const [ingestNote, setIngestNote] = useState<string | null>(null);
  const [queue, setQueue] = useState<Array<{ findingId: string; status: string; title: string; severity: string }>>([]);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<{ items: DetectionRule[] }>("/v1/detection/rules")
      .then((page) => setRules(page.items))
      .catch((reason) => {
        setError(reason);
        setRules([]);
      });
  }, []);
  useEffect(() => {
    if (!missions?.length || missionId) return;
    setMissionId(missions[0]!.id);
  }, [missions, missionId]);
  return (
    <FeatureShell featureId="detection">
      <ErrorBanner error={error} />
      <p className="hint">
        Lab-marker SIEM double only — not a customer connector. Rules stay metadata/hash; no exploit steps.
      </p>
      {rules === null && <SkeletonRows rows={2} />}
      <DataList>
        {(rules ?? []).map((rule) => (
          <DataRow
            key={rule.id}
            mono
            title={rule.marker}
            meta={
              <>
                {rule.technique} · {rule.severity} · {rule.productSurface ?? "lab-marker"} · {rule.title}
                {rule.description ? ` — ${rule.description}` : ""}
              </>
            }
          />
        ))}
      </DataList>
      {rules?.length === 0 && (
        <EmptyState icon="radar" title="No lab detection rules">
          Rules ship with <code>@aidversary/detection</code>; refresh after API is up.
        </EmptyState>
      )}
      <div className="stack form-panel">
        <label>
          Replay lines (lab markers only)
          <textarea value={lines} onChange={(event) => setLines(event.target.value)} rows={4} />
        </label>
        <AsyncButton
          className="primary"
          icon="radar"
          onAction={() => {
            setError(null);
            const body = JSON.stringify({ lines: lines.split("\n").map((line) => line.trim()).filter(Boolean) });
            return api<{ detectRate: number | null; items: unknown[] }>("/v1/detection/replay", { method: "POST", body })
              .then(setResult)
              .catch(setError);
          }}
        >
          Replay detection
        </AsyncButton>
        <div className="row-actions">
          <AsyncButton
            icon="download"
            onAction={() => {
              setError(null);
              const body = JSON.stringify({ lines: lines.split("\n").map((line) => line.trim()).filter(Boolean) });
              return api("/v1/detection/export/ocsf", { method: "POST", body })
                .then(() => setExportNote("OCSF export ready (response in network)."))
                .catch(setError);
            }}
          >
            Export OCSF
          </AsyncButton>
          <AsyncButton
            icon="download"
            onAction={() => {
              setError(null);
              const body = JSON.stringify({ lines: lines.split("\n").map((line) => line.trim()).filter(Boolean) });
              return api<{ version: string }>("/v1/detection/export/sarif", { method: "POST", body })
                .then((sarif) => {
                  setSarifText(JSON.stringify(sarif, null, 2));
                  setExportNote("SARIF export ready — pasted into ingest box.");
                })
                .catch(setError);
            }}
          >
            Export SARIF
          </AsyncButton>
        </div>
        {result && (
          <p className="muted">
            detectRate={result.detectRate == null ? "null" : result.detectRate.toFixed(3)} · matched rows{" "}
            {result.items.filter((row) => (row as { matched?: boolean }).matched).length}
          </p>
        )}
        {exportNote && <p className="notice">{exportNote}</p>}
        <label>
          Mission for SARIF review queue
          <select value={missionId} onChange={(event) => setMissionId(event.target.value)}>
            <option value="">Parse only (no findings)</option>
            {(missions ?? []).map((mission) => (
              <option key={mission.id} value={mission.id}>
                {mission.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Ingest SARIF JSON (scanner or export)
          <textarea value={sarifText} onChange={(event) => setSarifText(event.target.value)} rows={6} />
        </label>
        <AsyncButton
          icon="inbox"
          onAction={() => {
            setError(null);
            setIngestNote(null);
            let parsed: unknown;
            try {
              parsed = JSON.parse(sarifText);
            } catch {
              setError(new Error("SARIF JSON parse failed"));
              return Promise.resolve();
            }
            const body =
              parsed && typeof parsed === "object" && !Array.isArray(parsed)
                ? { ...(parsed as Record<string, unknown>), ...(missionId ? { missionId } : {}) }
                : parsed;
            return api<{
              resultCount: number;
              labMatched: number;
              toolName: string | null;
              queue?: Array<{ findingId: string; status: string; title: string; severity: string }>;
            }>("/v1/detection/ingest/sarif", {
              method: "POST",
              body: JSON.stringify(body),
            })
              .then((ingested) => {
                setQueue(ingested.queue ?? []);
                setIngestNote(
                  `Ingested ${ingested.resultCount} result(s); labMatched=${ingested.labMatched}; tool=${ingested.toolName ?? "unknown"}${
                    ingested.queue?.length ? `; ${ingested.queue.length} candidate finding(s) queued` : ""
                  }.`,
                );
              })
              .catch(setError);
          }}
        >
          Ingest SARIF
        </AsyncButton>
        {ingestNote && <p className="notice">{ingestNote}</p>}
        {queue.length > 0 && (
          <DataList>
            {queue.map((row) => (
              <DataRow
                key={row.findingId}
                title={
                  missionId ? <Link to={`/missions/${missionId}/findings/${row.findingId}`}>{row.title}</Link> : row.title
                }
                meta={
                  <>
                    {row.status} · {row.severity} · <code>{row.findingId.slice(0, 8)}</code>
                  </>
                }
              />
            ))}
          </DataList>
        )}
      </div>
    </FeatureShell>
  );
}

export function OrgSectionRedirect({ hash }: { hash: string }) {
  return <Navigate to={`/org#${hash}`} replace />;
}

export function OrgKillPage() {
  const { org, error } = useOrg();
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<unknown>(null);
  usePageTitle("Global kill");
  const allowed = canKill(org);
  return (
    <Shell>
      <PageHead
        eyebrow="Organization"
        title="Global kill"
        lede="Applies the per-mission kill effect to every running or paused mission."
        hint="Stops every running or paused mission in this org."
      />
      <ErrorBanner error={error ?? formError} />
      {notice && <p className="notice">{notice}</p>}
      {allowed ? (
        <AsyncButton
          className="danger"
          icon="power"
          onAction={() => {
            setFormError(null);
            return api(`/v1/orgs/${resolveOrgId()}/kill`, { method: "POST", body: "{}" })
              .then(() => setNotice("Global kill requested."))
              .catch(setFormError);
          }}
        >
          Kill all active missions
        </AsyncButton>
      ) : (
        <p className="hint">Only platform admin or engagement lead can call global kill.</p>
      )}
      <p className="muted">
        Also available under <Link to="/org">Organization</Link>
        {(isAdmin(org) || isLead(org)) && " directory controls"}.
      </p>
    </Shell>
  );
}

export function UsagePage() {
  const [note, setNote] = useState<string | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  usePageTitle("Usage & cost");

  function loadUsage() {
    setError(null);
    setLoading(true);
    return api<{ items: unknown[] }>(`/v1/orgs/${resolveOrgId()}/usage`)
      .then((page) => {
        setCount(page.items.length);
        setNote(`${page.items.length} metering row${page.items.length === 1 ? "" : "s"}.`);
      })
      .catch(setError)
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    void loadUsage();
  }, []);

  return (
    <FeatureShell featureId="usage">
      <ErrorBanner error={error} />
      <AsyncButton icon="refresh" onAction={loadUsage}>
        Refresh usage
      </AsyncButton>
      {loading && count === null && <SkeletonRows rows={2} />}
      {note && <p className="muted">{note}</p>}
      {count === 0 && (
        <EmptyState icon="chart" title="No metering rows yet">
          Gateway completions populate this page after a mission runs a model.
        </EmptyState>
      )}
    </FeatureShell>
  );
}
