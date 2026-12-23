import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { DataList, DataRow } from "../components/DataList";
import { ErrorBanner } from "../components/ErrorBanner";
import { AsyncButton, EmptyState, SkeletonRows } from "../components/Feedback";
import { StatusMark } from "../components/StatusMark";
import { useMissions, useOrg } from "../lib/hooks";
import { isLead } from "../lib/roles";
import { FeatureShell } from "./FeaturePage";

type Pack = {
  id: string;
  name: string;
  kind: string;
  defaultOff: boolean;
  labTargetId: string | null;
  detectionMarker: string | null;
  severity: string | null;
  summary: string;
};

type Binding = {
  bindingId: string;
  packId: string;
  pack: Pack | null;
  createdAt: string;
};

export function VectorHub() {
  const { org } = useOrg();
  const { missions } = useMissions({ allPages: true });
  const [packs, setPacks] = useState<Pack[] | null>(null);
  const [missionId, setMissionId] = useState("");
  const [bindings, setBindings] = useState<Binding[] | null>(null);
  const [status, setStatus] = useState<{ packCount?: number; bindings?: number; detail?: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canBind = isLead(org);

  const reloadPacks = () => {
    api<{ items: Pack[] }>("/v1/packs")
      .then((page) => setPacks(page.items))
      .catch((reason) => {
        setError(reason);
        setPacks([]);
      });
    api<{ packCount?: number; bindings?: number; detail?: string }>("/v1/governance/vector/status")
      .then(setStatus)
      .catch(() => setStatus(null));
  };

  const reloadBindings = (id: string) => {
    if (!id) {
      setBindings([]);
      return;
    }
    api<{ items: Binding[] }>(`/v1/missions/${id}/packs`)
      .then((page) => setBindings(page.items))
      .catch((reason) => {
        setError(reason);
        setBindings([]);
      });
  };

  useEffect(() => {
    reloadPacks();
  }, []);

  useEffect(() => {
    if (!missions?.length || missionId) return;
    setMissionId(missions[0]!.id);
  }, [missions, missionId]);

  useEffect(() => {
    reloadBindings(missionId);
  }, [missionId]);

  const boundIds = new Set((bindings ?? []).map((row) => row.packId));

  return (
    <FeatureShell featureId="vector">
      <ErrorBanner error={error} />
      {status && (
        <p className="muted">
          {status.detail ?? `${status.packCount ?? packs?.length ?? 0} packs · ${status.bindings ?? 0} bindings`}
        </p>
      )}
      <div className="stack form-panel">
        <label>
          Mission
          <select value={missionId} onChange={(event) => setMissionId(event.target.value)}>
            <option value="">Select a mission</option>
            {(missions ?? []).map((mission) => (
              <option key={mission.id} value={mission.id}>
                {mission.name} · {mission.status}
              </option>
            ))}
          </select>
        </label>
        {missionId && (
          <p className="hint">
            Bound packs observe their lab target when that host is already in the mission scope.{" "}
            <Link to={`/missions/${missionId}`}>Open mission</Link>
          </p>
        )}
        {!canBind && <p className="hint">Only an engagement lead can bind or unbind packs.</p>}
      </div>
      {packs === null && <SkeletonRows rows={4} />}
      <DataList>
        {(packs ?? []).map((pack) => {
          const bound = boundIds.has(pack.id);
          return (
            <DataRow
              key={pack.id}
              title={pack.name}
              meta={
                <>
                  <code>{pack.id}</code> · {pack.kind} · target {pack.labTargetId ?? "none"} · marker{" "}
                  {pack.detectionMarker ?? "none"}
                  {pack.severity ? ` · ${pack.severity}` : ""}
                  {pack.defaultOff ? " · off until bound" : " · default catalog"}
                  <br />
                  {pack.summary}
                </>
              }
              aside={
                <>
                  <StatusMark value={bound ? "bound" : pack.defaultOff ? "off" : "available"} />
                  {canBind && missionId && (
                    <AsyncButton
                      icon={bound ? "x" : "fork"}
                      onAction={() => {
                        setError(null);
                        setNotice(null);
                        const request = bound
                          ? api(`/v1/missions/${missionId}/packs/${pack.id}`, { method: "DELETE" })
                          : api(`/v1/missions/${missionId}/packs`, {
                              method: "POST",
                              body: JSON.stringify({ packId: pack.id }),
                            });
                        return request
                          .then(() => {
                            setNotice(bound ? `Unbound ${pack.id}.` : `Bound ${pack.id} to this mission.`);
                            reloadBindings(missionId);
                            reloadPacks();
                          })
                          .catch(setError);
                      }}
                    >
                      {bound ? "Unbind" : "Bind"}
                    </AsyncButton>
                  )}
                </>
              }
            />
          );
        })}
      </DataList>
      {notice && <p className="notice">{notice}</p>}
      {packs?.length === 0 && (
        <EmptyState icon="fork" title="No vector packs">
          Pack catalog is empty. Load defaults or org overlays, then refresh.
        </EmptyState>
      )}
      <h2>Bindings on selected mission</h2>
      {bindings === null && missionId && <SkeletonRows rows={2} />}
      <DataList>
        {(bindings ?? []).map((row) => (
          <DataRow
            key={row.bindingId}
            title={row.pack?.name ?? row.packId}
            meta={
              <>
                <code>{row.packId}</code> · bound {new Date(row.createdAt).toLocaleString()}
              </>
            }
          />
        ))}
      </DataList>
      {missionId && bindings?.length === 0 && (
        <EmptyState icon="fork" title="No packs bound">
          Bind a pack above. defaultOff packs stay inactive until bound.
        </EmptyState>
      )}
    </FeatureShell>
  );
}
