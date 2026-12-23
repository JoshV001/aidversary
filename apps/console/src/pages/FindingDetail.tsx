import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { ErrorBanner } from "../components/ErrorBanner";
import { AsyncButton, EmptyState, SkeletonPage } from "../components/Feedback";
import { Icon } from "../components/Icon";
import { MappingGroups } from "../components/MappingGroups";
import { SeverityMark } from "../components/SeverityMark";
import { Shell } from "../components/Shell";
import { StatusMark } from "../components/StatusMark";
import { formatAgentId } from "../lib/findingAgents";
import { loadFrameworks } from "../lib/grc";
import { useOrg, usePageTitle } from "../lib/hooks";
import { canMapControls, hasRole, isLead } from "../lib/roles";
import type { ControlRecord, Finding, FrameworkSummary } from "../types";

type ChainMeta = {
  id: string;
  title: string;
  impactSummary: string;
  contentHash: string;
  sink?: { kind?: string };
};

type RetestMeta = {
  id: string;
  outcome: string;
  replayedStepCount?: number;
  blockedAtOrdinal?: number | null;
};

export function FindingDetail() {
  const { id = "", findingId = "" } = useParams();
  const { org } = useOrg();
  const [finding, setFinding] = useState<Finding | null>(null);
  const [frameworks, setFrameworks] = useState<FrameworkSummary[] | null>(null);
  const [chain, setChain] = useState<ChainMeta | null>(null);
  const [retest, setRetest] = useState<RetestMeta | null>(null);
  const [breaks, setBreaks] = useState<string[]>([]);
  const [mapFramework, setMapFramework] = useState("");
  const [mapControl, setMapControl] = useState("");
  const [mapNote, setMapNote] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  usePageTitle(finding?.title ?? "Finding");

  async function refreshFinding() {
    const next = await api<Finding>(`/v1/findings/${findingId}`);
    setFinding(next);
    return next;
  }

  useEffect(() => {
    void loadFrameworks().then((page) => {
      setFrameworks(page.items);
      if (!mapFramework && page.items[0]) setMapFramework(page.items[0].id);
    });
    void (async () => {
      try {
        const next = await refreshFinding();
        const controlPage = await api<{ items: ControlRecord[] }>(`/v1/missions/${id}/controls`).catch(() => ({
          items: [] as ControlRecord[],
        }));
        setBreaks(
          controlPage.items
            .filter((row) => row.findingId === findingId)
            .flatMap((row) => row.controlIds),
        );
        if (next.exploitChainId) {
          const meta = await api<ChainMeta>(`/v1/exploit-chains/${next.exploitChainId}`).catch(() => null);
          setChain(meta);
        }
        if (next.closedRetestId) {
          const result = await api<RetestMeta>(`/v1/retests/${next.closedRetestId}`).catch(() => null);
          setRetest(result);
        }
      } catch (reason) {
        setError(reason);
      }
    })();
  }, [findingId, id]);

  async function reject() {
    setError(null);
    setNotice(null);
    try {
      setFinding(await api<Finding>(`/v1/findings/${findingId}/reject`, { method: "POST", body: "{}" }));
      setNotice("Finding rejected.");
    } catch (reason) {
      setError(reason);
    }
  }

  async function addMapping() {
    setError(null);
    setNotice(null);
    await api(`/v1/findings/${findingId}/mappings`, {
      method: "POST",
      body: JSON.stringify({ framework: mapFramework, controlId: mapControl.trim(), ...(mapNote.trim() ? { note: mapNote.trim() } : {}) }),
    });
    await refreshFinding();
    setMapControl("");
    setNotice("Mapping added.");
  }

  async function removeMapping(framework: string, controlId: string) {
    setError(null);
    setNotice(null);
    await api(`/v1/findings/${findingId}/mappings/${encodeURIComponent(framework)}/${encodeURIComponent(controlId)}`, {
      method: "DELETE",
    });
    await refreshFinding();
    setNotice("Mapping removed.");
  }

  const canReject = finding?.status === "candidate" && (isLead(org) || hasRole(org, "validator", id));
  const canMap = canMapControls(org, id);

  if (!finding) {
    return (
      <Shell>
        <ErrorBanner error={error} />
        {!error && <SkeletonPage />}
      </Shell>
    );
  }

  return (
    <Shell>
      <section className="page-head">
        <p className="eyebrow">
          <Link to={`/missions/${id}`}>Mission</Link> · finding
        </p>
        <h1>{finding.title}</h1>
        <StatusMark value={finding.status} />
      </section>
      <p className="lede">{finding.summary}</p>
      <dl className="meta-strip">
        <div>
          <dt>Severity</dt>
          <dd>
            <SeverityMark value={finding.severity} />
          </dd>
        </div>
        <div>
          <dt>CWE</dt>
          <dd>{finding.cweIds.join(", ") || "none"}</dd>
        </div>
        <div>
          <dt>ATT&CK</dt>
          <dd>{finding.attackTechniques.join(", ") || "none"}</dd>
        </div>
        <div>
          <dt>Created by agent</dt>
          <dd>{formatAgentId(finding.createdByAgentId)}</dd>
        </div>
        <div>
          <dt>Validated by agent</dt>
          <dd>{formatAgentId(finding.validatedByAgentId)}</dd>
        </div>
      </dl>

      <section className="panel-block">
        <header>
          <h2>
            <Icon name="shield" />
            Framework mappings
          </h2>
          <p>Advisory crosswalk from detection rules, CWE, and ATT&CK. Not a compliance attestation.</p>
        </header>
        <MappingGroups
          mappings={finding.mappings}
          frameworks={frameworks}
          linkFilter={false}
          onRemove={canMap ? removeMapping : undefined}
        />
        {canMap && (
          <div className="stack form-panel grc-mapping-form">
            <label>
              Framework
              <select value={mapFramework} onChange={(event) => setMapFramework(event.target.value)}>
                {(frameworks ?? []).map((framework) => (
                  <option key={framework.id} value={framework.id}>
                    {framework.shortName}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Control id
              <input value={mapControl} onChange={(event) => setMapControl(event.target.value)} placeholder="e.g. A01:2021" />
            </label>
            <label>
              Note (optional)
              <input value={mapNote} onChange={(event) => setMapNote(event.target.value)} maxLength={500} />
            </label>
            <AsyncButton icon="plus" disabled={!mapFramework || !mapControl.trim()} onAction={addMapping}>
              Add mapping
            </AsyncButton>
          </div>
        )}
        {breaks.length > 0 && (
          <p className="muted fineprint">Legacy control impact ids: {breaks.join(", ")}</p>
        )}
        {!finding.mappings?.length && breaks.length === 0 && (
          <EmptyState icon="shield" title="No mappings yet">
            Mappings appear after the observe loop records a finding, or when you add one manually.
          </EmptyState>
        )}
      </section>

      {chain && (
        <section className="panel-block">
          <header>
            <h2>
            <Icon name="link" />
            Chain metadata
          </h2>
            <p>Hashes and sink kind only — step details stay out of the console.</p>
          </header>
          <dl className="meta-strip">
            <div>
              <dt>Title</dt>
              <dd>{chain.title}</dd>
            </div>
            <div>
              <dt>Sink</dt>
              <dd>{chain.sink?.kind ?? "unknown"}</dd>
            </div>
            <div>
              <dt>Content hash</dt>
              <dd>
                <code>{chain.contentHash}</code>
              </dd>
            </div>
          </dl>
          <p>{chain.impactSummary}</p>
        </section>
      )}

      {retest && (
        <section className="panel-block">
          <header>
            <h2>
            <Icon name="refresh" />
            Closed retest
          </h2>
          </header>
          <p>
            Outcome <StatusMark value={retest.outcome} /> · replayed {retest.replayedStepCount ?? "?"}
            {retest.blockedAtOrdinal != null ? ` · blocked at ${retest.blockedAtOrdinal}` : ""}
          </p>
        </section>
      )}

      {canReject && (
        <AsyncButton className="danger" icon="x" onAction={reject}>
          Reject candidate
        </AsyncButton>
      )}
      {notice && <p className="notice">{notice}</p>}
      <ErrorBanner error={error} />
    </Shell>
  );
}