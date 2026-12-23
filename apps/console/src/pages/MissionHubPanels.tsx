import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { DataList, DataRow } from "../components/DataList";
import { EmptyState } from "../components/Feedback";
import { Icon } from "../components/Icon";

type Binding = { bindingId: string; packId: string; pack: { name: string } | null };
type Attachment = { id: string; title: string; kind: string; filename: string; contentHash: string };

export function MissionHubPanels({ missionId }: { missionId: string }) {
  const [packs, setPacks] = useState<Binding[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);

  useEffect(() => {
    void api<{ items: Binding[] }>(`/v1/missions/${missionId}/packs`)
      .then((page) => setPacks(page.items))
      .catch(() => setPacks([]));
    void api<{ items: Attachment[] }>(`/v1/missions/${missionId}/attachments`)
      .then((page) => setAttachments(page.items.filter((row) => row.kind === "roe" || row.kind === "dpa" || row.kind === "pack")))
      .catch(() => setAttachments([]));
  }, [missionId]);

  return (
    <>
      <section className="panel-block">
        <header>
          <h2>
            <Icon name="fork" />
            Second-vector packs
          </h2>
          <p>
            Bound packs change observe fixtures when their lab target is in this mission scope.{" "}
            <Link to="/governance/vector">Manage packs</Link>
          </p>
        </header>
        <DataList>
          {packs.map((row) => (
            <DataRow key={row.bindingId} title={row.pack?.name ?? row.packId} meta={<code>{row.packId}</code>} />
          ))}
        </DataList>
        {packs.length === 0 && <p className="muted">No packs bound on this mission.</p>}
      </section>
      <section className="panel-block">
        <header>
          <h2>
            <Icon name="file" />
            RoE / DPA attachments
          </h2>
          <p>
            Stored markdown for this mission. <Link to="/governance/roe">RoE hub</Link> · <Link to="/governance/dpa">DPA hub</Link>
          </p>
        </header>
        <DataList>
          {attachments
            .filter((row) => row.kind === "roe" || row.kind === "dpa")
            .map((row) => (
              <DataRow
                key={row.id}
                title={row.title}
                meta={
                  <>
                    {row.kind.toUpperCase()} · {row.filename} · <code>{row.contentHash.slice(0, 12)}</code>…
                  </>
                }
              />
            ))}
        </DataList>
        {attachments.filter((row) => row.kind === "roe" || row.kind === "dpa").length === 0 && (
          <EmptyState icon="file" title="No RoE or DPA stored on this mission">
            Load a template on the governance hubs and store it against this mission.
          </EmptyState>
        )}
      </section>
    </>
  );
}
