import { FormEvent, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiClientError } from "../api";
import { AgentRoleMark } from "../components/AgentRoleMark";
import { DataList, DataRow } from "../components/DataList";
import { ErrorBanner } from "../components/ErrorBanner";
import { AsyncButton, EmptyState, SkeletonPage } from "../components/Feedback";
import { FindingsTable } from "../components/FindingsTable";
import { Icon } from "../components/Icon";
import { Heatmap } from "../components/Heatmap";
import { Shell } from "../components/Shell";
import { StatusMark } from "../components/StatusMark";
import { normalizeAgentRole } from "../lib/findingAgents";
import { listMissionFindings } from "../lib/findingQueries";
import { useOrg, usePageTitle } from "../lib/hooks";
import {
  canApproveRemediate,
  canDraftRemediate,
  canExportGrc,
  canKill,
  canStartAgents,
  hasRole,
  isAdmin,
  isLead,
} from "../lib/roles";
import type { AgentRosterItem, ControlRecord, EvidencePacket, Finding, Mission } from "../types";
import { MissionForm } from "./MissionForm";
import { MissionHubPanels } from "./MissionHubPanels";

export function MissionDetail() {
  const { id = "" } = useParams();
  const { org } = useOrg();
  const [mission, setMission] = useState<Mission | null>(null);
  const [findingResult, setFindingResult] = useState<{ missionId: string; rows: Finding[]; error: unknown }>();
  const findings = findingResult?.missionId === id ? findingResult.rows : [];
  const findingsError = findingResult?.missionId === id ? findingResult.error : null;
  const [agents, setAgents] = useState<AgentRosterItem[]>([]);
  const [controls, setControls] = useState<ControlRecord[]>([]);
  const [packet, setPacket] = useState<EvidencePacket | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [owner, setOwner] = useState("");
  const [exporting, setExporting] = useState(false);
  const [drafts, setDrafts] = useState<Array<{ id: string; title: string; createdAt: string; contentText?: string }>>([]);
  const [draftText, setDraftText] = useState<string | null>(null);

  usePageTitle(mission?.name ?? "Mission");

  async function reload() {
    const next = await api<Mission>(`/v1/missions/${id}`);
    setMission(next);
    const [controlPage, agentPage, draftPage] = await Promise.all([
      api<{ items: ControlRecord[] }>(`/v1/missions/${id}/controls`).catch(() => ({ items: [] as ControlRecord[] })),
      api<{ items: AgentRosterItem[] }>(`/v1/missions/${id}/agents`).catch(() => ({ items: [] as AgentRosterItem[] })),
      api<{ items: Array<{ id: string; title: string; createdAt: string; contentText?: string }> }>(
        `/v1/missions/${id}/attachments?kind=remediation-draft`,
      ).catch(() => ({ items: [] })),
      listMissionFindings(id).then(
        (rows) => setFindingResult({ missionId: id, rows, error: null }),
        (error: unknown) => setFindingResult((current) => ({
          missionId: id,
          rows: current?.missionId === id ? current.rows : [],
          error,
        })),
      ),
    ]);
    setControls(controlPage.items);
    setAgents(agentPage.items);
    setDrafts(draftPage.items);
    return next;
  }

  useEffect(() => {
    void reload().catch(setError);
  }, [id]);

  // Poll agents/findings while the mission is running so the observe loop surfaces live.
  useEffect(() => {
    if (mission?.status !== "running") return;
    const timer = window.setInterval(() => {
      void reload().catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [id, mission?.status]);

  async function run(action: () => Promise<void>, ok?: string) {
    setError(null);
    setNotice(null);
    try {
      await action();
      if (ok) setNotice(ok);
    } catch (reason) {
      setError(reason);
    }
  }

  if (!mission || mission.id !== id) {
    return (
      <Shell>
        <ErrorBanner error={error} />
        {!error && <SkeletonPage />}
      </Shell>
    );
  }

  const killable = mission.status === "running" || mission.status === "paused";
  const startable = mission.status === "authorized" || mission.status === "paused";
  const pauseable = mission.status === "running";
  const adminBlocked = isAdmin(org);
  const lead = isLead(org);
  const archived = Boolean(mission.archivedAt);
  const canArchive = (lead || adminBlocked) && (archived || ["draft", "killed", "completed", "failed"].includes(mission.status));
  const showStart = canStartAgents(org) || (lead && !adminBlocked);
  const showApprove = canApproveRemediate(org);
  const showDraft = canDraftRemediate(org, mission.id);
  const showKill = canKill(org);
  const showExport = canExportGrc(org);
  const heatSource = packet?.controls ?? controls;

  return (
    <Shell>
      <section className="page-head detail-head">
        <div>
          <p className="eyebrow">Mission</p>
          <h1>{mission.name}</h1>
          <p className="lede">{mission.description || "No description."}</p>
        </div>
        <StatusMark value={archived ? "archived" : mission.status} />
      </section>

      <dl className="meta-strip">
        <div>
          <dt>Impact cap</dt>
          <dd>{mission.impactTierMax}</dd>
        </div>
        <div>
          <dt>Lab asset</dt>
          <dd>{mission.scope.assets?.[0]?.value ?? "none"}</dd>
        </div>
        <div>
          <dt>Authorized</dt>
          <dd>
            {mission.authorizedAt ? (
              <>
                {new Date(mission.authorizedAt).toLocaleString()}
                <small className="meta-sub">{mission.authorizedBy}</small>
              </>
            ) : (
              "not yet"
            )}
          </dd>
        </div>
        <div>
          <dt>Kill armed</dt>
          <dd>{mission.killSwitchArmed === false ? "no" : "yes"}</dd>
        </div>
        {mission.archivedAt && (
          <div>
            <dt>Archived</dt>
            <dd>{new Date(mission.archivedAt).toLocaleString()} · {mission.status}</dd>
          </div>
        )}
      </dl>

      <div className="action-rail">
        {canArchive && (
          <AsyncButton
            type="button"
            className="ghost"
            onAction={() =>
              run(async () => {
                const action = archived ? "restore" : "archive";
                setMission(await api<Mission>(`/v1/missions/${id}/${action}`, {
                  method: "POST",
                  body: JSON.stringify(archived ? {} : { expectedUpdatedAt: mission.updatedAt }),
                }));
                setEditing(false);
              }, archived ? "Mission restored." : "Mission archived.")
            }
          >
            {archived ? "Restore mission" : "Archive mission"}
          </AsyncButton>
        )}
        {!archived && mission.status === "draft" && lead && (
          <AsyncButton
            icon="check"
            type="button"
            className="primary"
            onAction={() =>
              run(async () => {
                setMission(await api<Mission>(`/v1/missions/${id}/authorize`, { method: "POST", body: "{}" }));
              }, "Mission authorized.")
            }
          >
            Authorize
          </AsyncButton>
        )}
        {!archived && mission.status === "draft" && lead && (
          <button type="button" className="ghost" onClick={() => setEditing((value) => !value)}>
            <Icon name={editing ? "x" : "edit"} size={16} />
            {editing ? "Close editor" : "Edit draft"}
          </button>
        )}
        {showStart && startable && (
          <AsyncButton
            icon="play"
            type="button"
            className="primary"
            disabled={adminBlocked}
            title={adminBlocked ? "Platform admin cannot launch agents" : undefined}
            onAction={() =>
              run(async () => {
                setMission(
                  await api<Mission>(`/v1/missions/${id}/start`, {
                    method: "POST",
                    body: JSON.stringify({ side: "red" }),
                  }),
                );
              }, "Red side start requested.")
            }
          >
            Start red
          </AsyncButton>
        )}
        {showStart && (mission.status === "authorized" || mission.status === "paused" || mission.status === "running" || mission.status === "completed") && (
          <AsyncButton
            icon="shield"
            type="button"
            className="ghost"
            disabled={adminBlocked}
            title={adminBlocked ? "Platform admin cannot launch agents" : undefined}
            onAction={() =>
              run(async () => {
                setMission(
                  await api<Mission>(`/v1/missions/${id}/start`, {
                    method: "POST",
                    body: JSON.stringify({ side: "blue" }),
                  }),
                );
              }, "Blue side start requested.")
            }
          >
            Start blue
          </AsyncButton>
        )}
        {showStart && pauseable && (
          <AsyncButton
            icon="pause"
            type="button"
            className="ghost"
            onAction={() =>
              run(async () => {
                setMission(await api<Mission>(`/v1/missions/${id}/pause`, { method: "POST", body: "{}" }));
              }, "Mission paused.")
            }
          >
            Pause
          </AsyncButton>
        )}
        {showApprove && ["authorized", "running", "paused", "completed"].includes(mission.status) && (
          <AsyncButton
            icon="checkCircle"
            type="button"
            className="ghost"
            disabled={adminBlocked}
            title={adminBlocked ? "Platform admin cannot approve remediation" : undefined}
            onAction={() =>
              run(async () => {
                try {
                  await api(`/v1/missions/${id}/remediate/approve`, { method: "POST", body: "{}" });
                  setNotice("Remediation dual-control complete.");
                } catch (reason) {
                  if (reason instanceof ApiClientError && reason.code === "FORBIDDEN_SOD") {
                    setNotice("First approval recorded. A second distinct lead is still required.");
                    return;
                  }
                  throw reason;
                }
              })
            }
          >
            Approve remediate
          </AsyncButton>
        )}
        {!archived && showDraft && findings.length > 0 && (
          <AsyncButton
            icon="file"
            type="button"
            className="ghost"
            onAction={() =>
              run(async () => {
                const draft = await api<{ id: string; contentText: string; forge: boolean }>(`/v1/missions/${id}/remediate/draft`, {
                  method: "POST",
                  body: "{}",
                });
                setDraftText(draft.contentText);
                await reload();
              }, "Remediation draft stored locally. Nothing was pushed to a forge.")
            }
          >
            Draft remediation
          </AsyncButton>
        )}
        {!archived && showKill && (
          <AsyncButton
            icon="power"
            type="button"
            className="danger"
            disabled={!killable}
            onAction={() =>
              run(async () => {
                setMission(await api<Mission>(`/v1/missions/${id}/kill`, { method: "POST", body: "{}" }));
              }, "Kill requested.")
            }
          >
            Kill mission
          </AsyncButton>
        )}
        <Link className="ghost-link" to={`/missions/${mission.id}/map`}>
          <Icon name="graph" size={16} />
          Agent map
        </Link>
        <Link className="ghost-link" to={`/missions/${mission.id}/audit`}>
          <Icon name="scroll" size={16} />
          Audit trail
        </Link>
      </div>

      {adminBlocked && (
        <p className="hint">Platform admin can read and kill, but cannot launch agents or approve remediation.</p>
      )}
      {!archived && !killable && showKill && <p className="hint">Kill applies once the mission is running or paused.</p>}
      {notice && <p className="notice">{notice}</p>}
      <ErrorBanner error={error} />
      {!archived && editing && <MissionForm mission={mission} />}

      <section className="panel-block">
        <header>
          <h2>
            <Icon name="bot" />
            Agent roster
          </h2>
          <p>Derived from findings, retests, and agent audit events for this mission.</p>
        </header>
        <DataList>
          {agents.map((agent) => {
            const role = normalizeAgentRole(agent.role) ?? "red";
            return (
              <DataRow
                key={agent.id}
                title={<AgentRoleMark role={role} size={15} showLabel />}
                meta={
                  <>
                    <code>{agent.id}</code> · {agent.source} · {new Date(agent.lastSeenAt).toLocaleString()}
                  </>
                }
              />
            );
          })}
        </DataList>
        {agents.length === 0 && <p className="muted">No agents recorded for this mission yet.</p>}
      </section>

      <MissionHubPanels missionId={id} />

      <section className="panel-block">
        <header>
          <h2>
            <Icon name="search" />
            Findings
          </h2>
          <p>Expand a row for metadata and impact — no exploit steps in this console.</p>
        </header>
        <ErrorBanner error={findingsError} />
        {(!findingsError || findings.length > 0) && (
          <FindingsTable missionId={id} mission={mission} findings={findings} agents={agents} />
        )}
      </section>

      <section className="panel-block">
        <header>
          <h2>
            <Icon name="file" />
            Remediation drafts
          </h2>
          <p>Local markdown drafts for in-scope findings. Drafts stay in this mission; they are not pushed to a forge.</p>
        </header>
        {draftText && <pre className="export-panel">{draftText}</pre>}
        <DataList>
          {drafts.map((draft) => (
            <DataRow
              key={draft.id}
              title={draft.title}
              meta={new Date(draft.createdAt).toLocaleString()}
            />
          ))}
        </DataList>
        {drafts.length === 0 && !draftText && <p className="muted">No remediation drafts yet.</p>}
      </section>

      <section className="panel-block">
        <header>
          <h2>
            <Icon name="chart" />
            GRC evidence
          </h2>
          <p>
            Heatmap from stored control records and auditor export. Export does not claim certification or SOC 2 compliance.
          </p>
        </header>
        {heatSource.length > 0 ? (
          <Heatmap controls={heatSource} />
        ) : (
          <EmptyState icon="chart" title="No control records yet">
            Export after findings exist to materialize coverage.
          </EmptyState>
        )}
        {showExport && (
          <form
            className="stack tight"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              setExporting(true);
              void run(async () => {
                const body: { owner?: string } = {};
                if (owner.trim()) body.owner = owner.trim();
                const next = await api<EvidencePacket>(`/v1/missions/${id}/exports/grc`, {
                  method: "POST",
                  body: JSON.stringify(body),
                });
                setPacket(next);
                setControls(next.controls);
              }, "Evidence packet ready.").finally(() => setExporting(false));
            }}
          >
            <label>
              Owner note (optional)
              <input value={owner} onChange={(event) => setOwner(event.target.value)} maxLength={120} />
            </label>
            <AsyncButton type="submit" className="primary" icon="file" busy={exporting}>
              Prove to auditor
            </AsyncButton>
          </form>
        )}
        {!showExport && (
          <p className="hint">
            Only engagement lead or auditor can export. Red cannot.
            {hasRole(org, "red_operator") ? " Your red assignment cannot call this route." : ""}
          </p>
        )}
        {packet && (
          <div className="export-panel">
            <p className="hint">{packet.disclaimer}</p>
            <p>
              Catalog {packet.catalogVersion}
              {packet.framework ? ` · ${packet.framework}` : ""}. Coverage gaps:{" "}
              {(packet.coverageGaps ?? []).slice(0, 8).join(", ") || "none"}
              {(packet.coverageGaps?.length ?? 0) > 8 ? "…" : ""}.
            </p>
            {(packet.breaks ?? []).map((item) => (
              <p key={item.findingId}>
                Finding {item.findingId} breaks {item.controlIds.join(", ")}.
              </p>
            ))}
            <a
              className="primary"
              href={`data:application/pdf;base64,${packet.pdfBase64}`}
              download={`evidence-${id}.pdf`}
            >
              <Icon name="download" size={16} />
              Download packet
            </a>
          </div>
        )}
      </section>
    </Shell>
  );
}
