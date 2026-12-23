import { useEffect, useState } from "react";
import { api } from "../api";
import { DataList, DataRow } from "../components/DataList";
import { ErrorBanner } from "../components/ErrorBanner";
import { AsyncButton, EmptyState, SkeletonRows } from "../components/Feedback";
import { StatusMark } from "../components/StatusMark";
import { FeatureShell } from "./FeaturePage";

type SuiteResult = { id: string; ok: boolean; detail: string; durationMs: number };

type EvalStatus = {
  status: string;
  detail?: string;
  ranAt?: string;
  results?: SuiteResult[];
  metrics?: Record<string, number | null>;
};

export function EvalHub() {
  const [status, setStatus] = useState<EvalStatus | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = () =>
    api<EvalStatus>("/v1/eval/status")
      .then(setStatus)
      .catch((reason) => {
        setError(reason);
        setStatus(null);
      });

  useEffect(() => {
    void load();
  }, []);

  return (
    <FeatureShell featureId="eval">
      <ErrorBanner error={error} />
      <div className="stack form-panel">
        <AsyncButton
          className="primary"
          icon="checkCircle"
          onAction={() => {
            setError(null);
            return api<EvalStatus>("/v1/eval/run", { method: "POST", body: "{}" })
              .then(setStatus)
              .catch(setError);
          }}
        >
          Run local suites
        </AsyncButton>
        {status && (
          <p>
            <StatusMark value={status.status} />
            {status.ranAt ? <span className="muted"> · ran {new Date(status.ranAt).toLocaleString()}</span> : null}
          </p>
        )}
        {status?.detail && <p className="hint">{status.detail}</p>}
      </div>
      {status === null && !error && <SkeletonRows rows={4} />}
      <DataList>
        {(status?.results ?? []).map((suite) => (
          <DataRow
            key={suite.id}
            title={suite.id}
            meta={
              <>
                {suite.detail} · {suite.durationMs}ms
              </>
            }
            aside={<StatusMark value={suite.ok ? "passed" : "failed"} />}
          />
        ))}
      </DataList>
      {status && (status.results?.length ?? 0) === 0 && (
        <EmptyState icon="checkCircle" title="No suite results yet">
          Run the local suites to record pass/fail rows.
        </EmptyState>
      )}
      {status?.metrics && (
        <pre className="status-json" tabIndex={0}>
          {JSON.stringify(status.metrics, null, 2)}
        </pre>
      )}
    </FeatureShell>
  );
}
