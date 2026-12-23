import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { ErrorBanner } from "../components/ErrorBanner";
import { EmptyState, SkeletonRows } from "../components/Feedback";
import { PageHead } from "../components/PageHead";
import { Shell } from "../components/Shell";
import { usePageTitle } from "../lib/hooks";
import { staggerDelay } from "../lib/motion";
import type { AuditItem, Mission } from "../types";

export function AuditPage() {
  const { id = "" } = useParams();
  usePageTitle("Audit");
  const [items, setItems] = useState<AuditItem[] | null>(null);
  const [mission, setMission] = useState<Mission | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api<{ items: AuditItem[] }>(`/v1/missions/${id}/audit`)
      .then((page) => setItems(page.items))
      .catch((reason) => {
        setError(reason);
        setItems([]);
      });
    api<Mission>(`/v1/missions/${id}`, {}, { silent: true })
      .then(setMission)
      .catch(() => setMission(null));
  }, [id]);

  return (
    <Shell>
      <PageHead
        eyebrow="Append-only"
        title="Audit trail"
        lede={
          <>
            Mission <Link to={`/missions/${id}`}>{mission?.name ?? id}</Link>
          </>
        }
      />
      <ErrorBanner error={error} />
      {items === null && <SkeletonRows rows={5} />}
      <ol className="timeline">
        {(items ?? []).map((item, index) => (
          <li key={item.id} style={staggerDelay(index, 30, 10)}>
            <div className="timeline-dot" aria-hidden="true" />
            <div>
              <strong>{item.action}</strong>
              <span className="muted">
                {item.actorType} {item.actorId}
              </span>
              <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
              <pre>{JSON.stringify(item.payload, null, 2)}</pre>
            </div>
          </li>
        ))}
      </ol>
      {items?.length === 0 && (
        <EmptyState icon="scroll" title="No audit events yet">
          Lifecycle actions on this mission are recorded here, append-only.
        </EmptyState>
      )}
    </Shell>
  );
}
