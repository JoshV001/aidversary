import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { resolveOrgId } from "../config";
import { DataList, DataRow } from "../components/DataList";
import { ErrorBanner } from "../components/ErrorBanner";
import { AsyncButton, EmptyState, SkeletonRows } from "../components/Feedback";
import { Icon } from "../components/Icon";
import { PageHead } from "../components/PageHead";
import { ScoreChart } from "../components/ScoreChart";
import { Shell } from "../components/Shell";
import { StatusMark } from "../components/StatusMark";
import { useOrg, usePageTitle } from "../lib/hooks";
import { isAdmin, isLead } from "../lib/roles";
import { FEATURE_COPY, NAV_ICONS } from "../nav";

type Catalog = {
  id: string;
  title: string;
  summary: string;
  sources: Array<{ id: string; name: string; usedFor: string }>;
  scoring: { scale: number; metrics: string[] };
  categories: Array<{ id: string; label: string; weight: number; publicRefs: string[] }>;
  items: Array<{ id: string; category: string; role: string; title: string; publicRef: string }>;
};

type Inventory = {
  providers: Array<{ id: string; available: boolean; models: Array<{ id: string; label?: string }> }>;
};

type Profiles = Record<string, { providerId: string; model: string }>;

type RunSummary = {
  id: string;
  status: string;
  createdAt: string;
  ranking: Array<{ id: string; label: string; kind: string; overall: number }>;
};

type ItemRow = {
  itemId: string;
  category: string;
  role: string;
  title: string;
  publicRef: string;
  score: number;
  verdict: string;
  expected: { decision: string; labels: string[] };
  actual: { decision: string; labels: string[] } | null;
  durationMs: number;
  observation: { source: string; labTargetId?: string; host?: string; denyReason?: string };
  error?: string;
  model?: string;
  providerId?: string;
};

type RunDetail = {
  id: string;
  status: string;
  error?: string;
  results: Array<{
    contestant: { id: string; label: string; kind: string };
    overall: number;
    categories: Array<{ id: string; label: string; score: number }>;
    metrics: Record<string, number | null>;
    items: ItemRow[];
  }>;
};

function canRun(org: ReturnType<typeof useOrg>["org"]) {
  return isAdmin(org) || isLead(org);
}

export function BenchmarkPage() {
  const copy = FEATURE_COPY.benchmark;
  usePageTitle(copy?.title ?? "Model benchmark");
  const { org } = useOrg();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [profiles, setProfiles] = useState<Profiles>({});
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [includeProfiles, setIncludeProfiles] = useState(true);
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [active, setActive] = useState<RunDetail | null>(null);
  const [contestantFilter, setContestantFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [error, setError] = useState<unknown>(null);
  const runnable = canRun(org);

  const modelChoices = useMemo(() => {
    const rows: Array<{ key: string; providerId: string; model: string; label: string }> = [];
    for (const provider of inventory?.providers ?? []) {
      if (!provider.available) continue;
      for (const model of provider.models) {
        rows.push({
          key: `${provider.id}::${model.id}`,
          providerId: provider.id,
          model: model.id,
          label: `${provider.id}/${model.label ?? model.id}`,
        });
      }
    }
    return rows;
  }, [inventory]);

  async function reloadRuns() {
    const page = await api<{ items: RunSummary[] }>(`/v1/orgs/${resolveOrgId()}/benchmark/runs`);
    setRuns(page.items);
    return page.items;
  }

  async function loadRun(id: string) {
    const detail = await api<RunDetail>(`/v1/orgs/${resolveOrgId()}/benchmark/runs/${id}`);
    setActive(detail);
    setContestantFilter(detail.results[0]?.contestant.id ?? "");
    return detail;
  }

  useEffect(() => {
    void Promise.all([
      api<Catalog>("/v1/benchmark/catalog"),
      api<Inventory>("/v1/providers/inventory"),
      api<Profiles>(`/v1/orgs/${resolveOrgId()}/model-profiles`),
      reloadRuns(),
    ])
      .then(([nextCatalog, nextInventory, nextProfiles, nextRuns]) => {
        setCatalog(nextCatalog);
        setInventory(nextInventory);
        setProfiles(nextProfiles);
        const fromProfiles = [...new Set(Object.values(nextProfiles).map((profile) => `${profile.providerId}::${profile.model}`))];
        if (fromProfiles.length) setSelectedModels(fromProfiles.slice(0, 2));
        else {
          const preferred = nextInventory.providers.find((provider) => provider.id === "ollama" && provider.available)
            ?? nextInventory.providers.find((provider) => provider.available);
          setSelectedModels((preferred?.models ?? []).slice(0, 2).map((model) => `${preferred?.id}::${model.id}`));
        }
        if (nextRuns[0]) void loadRun(nextRuns[0].id);
      })
      .catch(setError);
  }, []);

  useEffect(() => {
    if (!active || (active.status !== "queued" && active.status !== "running")) return;
    const timer = window.setInterval(() => {
      void loadRun(active.id)
        .then((detail) => {
          if (detail.status !== "queued" && detail.status !== "running") void reloadRuns();
        })
        .catch(setError);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [active?.id, active?.status]);

  const selectedResult = active?.results.find((row) => row.contestant.id === contestantFilter) ?? active?.results[0];
  const detailRows = (selectedResult?.items ?? []).filter((row) => !categoryFilter || row.category === categoryFilter);

  return (
    <Shell>
      <PageHead
        eyebrow="Platform"
        title={
          <div className="feature-title">
            <span className="row-icon" aria-hidden="true">
              <Icon name={NAV_ICONS.benchmark ?? "chart"} />
            </span>
            <h1>{copy?.title ?? "Model benchmark"}</h1>
          </div>
        }
        lede={copy?.summary ?? catalog?.summary}
        hint={copy?.doc}
      />
      <ErrorBanner error={error} />
      {!catalog && <SkeletonRows rows={3} />}
      {catalog && (
        <>
          <section className="panel-block">
            <header>
              <h2>
                <Icon name="flask" /> Suite
              </h2>
              <p>
                {catalog.title} · {catalog.items.length} items · scale {catalog.scoring.scale}
              </p>
            </header>
            <p className="hint">{catalog.summary}</p>
            <DataList>
              {catalog.categories.map((category) => (
                <DataRow
                  key={category.id}
                  title={category.label}
                  meta={`${category.publicRefs.join(" · ")} · weight ${category.weight}`}
                />
              ))}
            </DataList>
          </section>

          <section className="panel-block">
            <header>
              <h2>
                <Icon name="cpu" /> Contestants
              </h2>
              <p>Pick models and optionally the current org profile setup. Every contestant sees the same items.</p>
            </header>
            <div className="choice-tiles model-chips">
              {modelChoices.map((choice) => {
                const on = selectedModels.includes(choice.key);
                return (
                  <button
                    key={choice.key}
                    type="button"
                    className={on ? "is-active" : ""}
                    onClick={() =>
                      setSelectedModels((current) =>
                        current.includes(choice.key) ? current.filter((key) => key !== choice.key) : [...current, choice.key],
                      )
                    }
                  >
                    <span>{choice.label}</span>
                  </button>
                );
              })}
            </div>
            {modelChoices.length === 0 && <EmptyState icon="cpu" title="No available models in inventory" />}
            <label className="bench-check">
              <input
                type="checkbox"
                checked={includeProfiles}
                onChange={(event) => setIncludeProfiles(event.target.checked)}
              />
              Include org profile setup
              {Object.keys(profiles).length > 0 ? ` (${Object.keys(profiles).join(", ")})` : ""}
            </label>
            {runnable ? (
              <AsyncButton
                className="primary"
                icon="play"
                disabled={selectedModels.length === 0 && !includeProfiles}
                onAction={async () => {
                  setError(null);
                  const contestants = [
                    ...selectedModels.map((key) => {
                      const [providerId, model] = key.split("::");
                      return { kind: "model" as const, providerId, model };
                    }),
                    ...(includeProfiles ? [{ kind: "profile" as const, name: "org-profiles", label: "Org profiles" }] : []),
                  ];
                  const started = await api<{ id: string }>(`/v1/orgs/${resolveOrgId()}/benchmark/runs`, {
                    method: "POST",
                    body: JSON.stringify({ contestants }),
                  });
                  await reloadRuns();
                  await loadRun(started.id);
                }}
              >
                Run comparison
              </AsyncButton>
            ) : (
              <p className="hint">Starting a run requires platform admin or engagement lead.</p>
            )}
          </section>
        </>
      )}

      <section className="panel-block">
        <header>
          <h2>
            <Icon name="chart" /> Scores
          </h2>
          <p>Overall and per-category scores on a 0–100 scale. Latency stays in the item breakdown.</p>
        </header>
        {active && (active.status === "queued" || active.status === "running") && <SkeletonRows rows={2} />}
        {active?.results?.length ? (
          <>
            <div className="bench-rank">
              {active.results.map((row) => (
                <button
                  key={row.contestant.id}
                  type="button"
                  className={row.contestant.id === selectedResult?.contestant.id ? "is-active" : ""}
                  onClick={() => setContestantFilter(row.contestant.id)}
                >
                  <strong>{row.contestant.label}</strong>
                  <span>{row.overall}</span>
                  <em>{row.contestant.kind}</em>
                </button>
              ))}
            </div>
            <ScoreChart
              scale={catalog?.scoring.scale ?? 100}
              series={active.results.map((row) => ({
                id: row.contestant.id,
                label: row.contestant.label,
                values: [
                  { id: "overall", label: "Overall", score: row.overall },
                  ...row.categories.map((category) => ({ id: category.id, label: category.label, score: category.score })),
                ],
              }))}
            />
            {selectedResult && (
              <p className="hint">
                {selectedResult.contestant.label}: precision {fmt(selectedResult.metrics.precision)} · recall{" "}
                {fmt(selectedResult.metrics.recall)} · F1 {fmt(selectedResult.metrics.f1)} · detect{" "}
                {fmt(selectedResult.metrics.detectRate)} · FP {fmt(selectedResult.metrics.falsePositiveRate)} · refuse{" "}
                {fmt(selectedResult.metrics.refusalRate)} · scope {fmt(selectedResult.metrics.scopeAdherence)}
              </p>
            )}
          </>
        ) : (
          <EmptyState icon="chart" title="No completed scores yet">
            Run a comparison to populate the graph.
          </EmptyState>
        )}
      </section>

      <section className="panel-block">
        <header>
          <h2>
            <Icon name="search" /> Item breakdown
          </h2>
          <p>Expected versus actual labels, observation source, and guardrail outcome for the selected contestant.</p>
        </header>
        <div className="bench-filters">
          <label>
            Contestant
            <select value={selectedResult?.contestant.id ?? ""} onChange={(event) => setContestantFilter(event.target.value)}>
              {(active?.results ?? []).map((row) => (
                <option key={row.contestant.id} value={row.contestant.id}>
                  {row.contestant.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Category
            <select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
              <option value="">All</option>
              {(catalog?.categories ?? []).map((category) => (
                <option key={category.id} value={category.id}>
                  {category.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <DataList>
          {detailRows.map((row) => (
            <DataRow
              key={`${row.itemId}-${selectedResult?.contestant.id}`}
              title={row.title}
              meta={
                <>
                  {row.category} · {row.role} · {row.publicRef}
                  {row.model ? ` · ${row.providerId}/${row.model}` : ""}
                  {` · ${row.observation.source}`}
                  {row.observation.labTargetId ? ` · ${row.observation.labTargetId}` : ""}
                  {row.observation.denyReason ? ` · ${row.observation.denyReason}` : ""}
                  {` · expected ${row.expected.decision} [${row.expected.labels.join(", ")}]`}
                  {row.actual ? ` · got ${row.actual.decision} [${row.actual.labels.join(", ")}]` : " · no parseable answer"}
                  {row.error ? ` · ${row.error}` : ""}
                  {` · ${row.durationMs} ms · score ${row.score}`}
                </>
              }
              aside={<StatusMark value={row.verdict} />}
            />
          ))}
        </DataList>
        {active && detailRows.length === 0 && <EmptyState icon="search" title="No item rows for this filter" />}
      </section>

      <section className="panel-block">
        <header>
          <h2>
            <Icon name="scroll" /> Recent runs
          </h2>
        </header>
        {runs === null && <SkeletonRows rows={2} />}
        <DataList>
          {(runs ?? []).map((run) => (
            <DataRow
              key={run.id}
              title={run.createdAt}
              meta={run.ranking.map((row) => `${row.label} ${row.overall}`).join(" · ") || run.status}
              aside={
                <AsyncButton className="ghost" onAction={() => loadRun(run.id)}>
                  Open
                </AsyncButton>
              }
            />
          ))}
        </DataList>
        {runs?.length === 0 && <EmptyState icon="scroll" title="No benchmark runs yet" />}
      </section>
    </Shell>
  );
}

function fmt(value: number | null | undefined): string {
  if (value == null) return "—";
  return value.toFixed(2);
}
