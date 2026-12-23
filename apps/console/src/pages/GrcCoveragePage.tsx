import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { resolveOrgId } from "../config";
import { CoverageGrid } from "../components/CoverageGrid";
import { DataList, DataRow } from "../components/DataList";
import { ErrorBanner } from "../components/ErrorBanner";
import { AsyncButton, EmptyState, SkeletonRows } from "../components/Feedback";
import { Heatmap } from "../components/Heatmap";
import { Icon } from "../components/Icon";
import { PageHead } from "../components/PageHead";
import { Shell } from "../components/Shell";
import { downloadGrcExport, loadFrameworks } from "../lib/grc";
import { useMissions, useOrg, usePageTitle } from "../lib/hooks";
import { canExportGrc, canReportOrgCoverage } from "../lib/roles";
import { FEATURE_COPY, NAV_ICONS } from "../nav";
import type { ControlRecord, CoverageReport, FrameworkSummary } from "../types";

type CoverageList = { items: Array<{ framework: FrameworkSummary; totals: CoverageReport["totals"] }>; disclaimer: string };

export function GrcCoveragePage() {
  const copy = FEATURE_COPY.grc;
  usePageTitle(copy?.title ?? "GRC");
  const { org } = useOrg();
  const { missions } = useMissions({ allPages: true });
  const [search, setSearch] = useSearchParams();
  const framework = search.get("framework") ?? "";
  const missionId = search.get("missionId") ?? "";
  const [frameworks, setFrameworks] = useState<FrameworkSummary[] | null>(null);
  const [report, setReport] = useState<CoverageReport | CoverageList | null>(null);
  const [legacyControls, setLegacyControls] = useState<ControlRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const canExport = canExportGrc(org);
  const canOrgReport = canReportOrgCoverage(org);

  useEffect(() => {
    void loadFrameworks()
      .then((page) => setFrameworks(page.items))
      .catch(setError);
  }, []);

  useEffect(() => {
    if (frameworks && !framework && frameworks[0]) {
      setSearch((params) => {
        const next = new URLSearchParams(params);
        next.set("framework", frameworks[0]!.id);
        return next;
      });
    }
  }, [frameworks, framework, setSearch]);

  useEffect(() => {
    if (!frameworks) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const query = new URLSearchParams();
    if (framework) query.set("framework", framework);
    if (missionId) query.set("missionId", missionId);
    void api<CoverageReport | CoverageList>(`/v1/grc/coverage?${query}`, { signal: controller.signal }, { silent: true })
      .then(setReport)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  }, [framework, missionId, frameworks]);

  useEffect(() => {
    void api<{ items: ControlRecord[] }>(`/v1/orgs/${resolveOrgId()}/controls`, {}, { silent: true })
      .then((page) => setLegacyControls(page.items))
      .catch(() => setLegacyControls([]));
  }, []);

  const singleReport = report && "controls" in report ? report : null;
  const board = report && "items" in report ? report : null;

  const selectedFramework = useMemo(
    () => frameworks?.find((entry) => entry.id === framework) ?? null,
    [frameworks, framework],
  );

  function pickFramework(id: string) {
    setSearch((params) => {
      const next = new URLSearchParams(params);
      next.set("framework", id);
      return next;
    });
  }

  function pickMission(id: string) {
    setSearch((params) => {
      const next = new URLSearchParams(params);
      if (id) next.set("missionId", id);
      else next.delete("missionId");
      return next;
    });
  }

  return (
    <Shell>
      <PageHead
        eyebrow="Evidence"
        title={
          <div className="feature-title">
            <span className="row-icon" aria-hidden="true">
              <Icon name={NAV_ICONS.grc ?? "grid"} />
            </span>
            <h1>{copy?.title ?? "GRC coverage"}</h1>
          </div>
        }
        lede="Per-framework control coverage from persisted finding mappings. Advisory crosswalk only — not a compliance certification."
        hint="Coverage is advisory. Export CSV, JSON, SARIF, or OCSF after you pick a framework."
      />
      <ErrorBanner error={error} />
      <div className="grc-toolbar stack form-panel">
        <label>
          Framework
          <select value={framework} onChange={(event) => pickFramework(event.target.value)} disabled={!frameworks?.length}>
            {(frameworks ?? []).map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.shortName} ({entry.controlCount} controls)
              </option>
            ))}
          </select>
        </label>
        <label>
          Mission scope
          <select value={missionId} onChange={(event) => pickMission(event.target.value)}>
            <option value="">{canOrgReport ? "Org-wide" : "Select mission"}</option>
            {(missions ?? []).map((mission) => (
              <option key={mission.id} value={mission.id}>
                {mission.name}
              </option>
            ))}
          </select>
        </label>
        {canExport && framework && (
          <div className="grc-export-row">
            <AsyncButton icon="download" onAction={() => downloadGrcExport({ format: "csv", framework, missionId: missionId || undefined })}>
              Coverage CSV
            </AsyncButton>
            <AsyncButton icon="download" onAction={() => downloadGrcExport({ format: "csv", framework, missionId: missionId || undefined, view: "mappings" })}>
              Mappings CSV
            </AsyncButton>
            <AsyncButton icon="download" onAction={() => downloadGrcExport({ format: "json", framework, missionId: missionId || undefined })}>
              JSON
            </AsyncButton>
            <AsyncButton icon="download" onAction={() => downloadGrcExport({ format: "sarif", missionId: missionId || undefined })}>
              SARIF
            </AsyncButton>
            <AsyncButton icon="download" onAction={() => downloadGrcExport({ format: "ocsf", missionId: missionId || undefined })}>
              OCSF
            </AsyncButton>
          </div>
        )}
        {!canExport && <p className="hint">Exports require engagement lead or auditor.</p>}
      </div>

      {loading && <SkeletonRows rows={3} />}
      {!loading && singleReport && selectedFramework && (
        <>
          <p className="muted fineprint">{singleReport.disclaimer}</p>
          <p className="muted">
            {singleReport.totals.exercised} of {singleReport.totals.controls} controls exercised · {singleReport.totals.findings} finding
            {singleReport.totals.findings === 1 ? "" : "s"} mapped
          </p>
          <CoverageGrid controls={singleReport.controls} frameworkId={selectedFramework.id} />
          <DataList>
            {singleReport.controls
              .filter((row) => row.status !== "untested")
              .slice(0, 12)
              .map((row) => (
                <DataRow
                  key={row.id}
                  title={
                    <Link to={`/findings?framework=${encodeURIComponent(selectedFramework.id)}&control=${encodeURIComponent(row.id)}`}>
                      {row.id} · {row.title}
                    </Link>
                  }
                  meta={`${row.findingCount} finding(s) · max open severity ${row.maxSeverity ?? "—"}`}
                  aside={<span className={row.status === "failing" ? "status fail" : "status"}>{row.status}</span>}
                />
              ))}
          </DataList>
        </>
      )}
      {!loading && board && !framework && (
        <DataList>
          {board.items.map(({ framework: fw, totals }) => (
            <DataRow
              key={fw.id}
              title={<button type="button" className="ghost-link" onClick={() => pickFramework(fw.id)}>{fw.shortName}</button>}
              meta={`${totals.exercised}/${totals.controls} exercised · ${totals.failing} failing`}
            />
          ))}
        </DataList>
      )}

      {legacyControls.length > 0 && (
        <section className="panel-block">
          <header>
            <h2>Legacy control impact records</h2>
            <p className="muted">NIST CSF export packets still write these rows; framework mappings are separate.</p>
          </header>
          <Heatmap controls={legacyControls} />
        </section>
      )}

      {!loading && !singleReport && !board && !error && (
        <EmptyState icon="grid" title="No coverage yet">
          Run lab missions so findings receive auto mappings, or map controls manually on a finding detail page.
        </EmptyState>
      )}
    </Shell>
  );
}