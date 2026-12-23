import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AgentGraph, AgentGraphSkeleton, AgentNodeDrawer } from "../components/AgentGraph";
import { ErrorBanner } from "../components/ErrorBanner";
import { EmptyState } from "../components/Feedback";
import { Icon } from "../components/Icon";
import { Shell } from "../components/Shell";
import { StatusMark } from "../components/StatusMark";
import { AgentMapNode, AgentMapSource, KIND_META, useAgentMap } from "../lib/agentMap";
import { useMissions, usePageTitle } from "../lib/hooks";

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function AgentMapPage() {
  usePageTitle("Agent Map");
  const { id } = useParams();
  const navigate = useNavigate();
  const { missions, error: missionError } = useMissions({ allPages: true });
  const [source, setSource] = useState<AgentMapSource>("live");
  const [live, setLive] = useState(true);
  const [selected, setSelected] = useState<AgentMapNode | null>(null);
  const trigger = useRef<HTMLElement | null>(null);

  const missionId = id ?? missions?.[0]?.id ?? null;
  const mission = missions?.find((item) => item.id === missionId) ?? null;
  const effectiveSource: AgentMapSource = missions && missions.length === 0 ? "fixture" : source;
  const { nodes, edges, error, updatedAt, fresh, streamState } = useAgentMap(missionId, effectiveSource, live);

  useEffect(() => setSelected(null), [missionId, effectiveSource]);

  const closeDrawer = useCallback(() => {
    setSelected(null);
    trigger.current?.focus({ preventScroll: true });
  }, []);

  const kindsPresent = useMemo(() => [...new Set((nodes ?? []).map((node) => node.kind))], [nodes]);
  const agentActions = (nodes ?? []).filter((node) => node.lane !== "operator" && node.kind !== "mission").length;

  const streamLabel =
    effectiveSource === "fixture"
      ? live
        ? "Demo stream"
        : "Demo paused"
      : streamState === "live"
        ? "Live stream"
        : streamState === "connecting"
          ? "Connecting…"
          : live
            ? "Stream closed"
            : "Snapshot only";

  return (
    <Shell>
      <section className="page-head detail-head">
        <div>
          <p className="eyebrow">
            {mission ? (
              <>
                <Link to={`/missions/${mission.id}`}>Mission</Link> · agent map
              </>
            ) : (
              "Operate · agent map"
            )}
          </p>
          <div className="feature-title">
            <span className="row-icon" aria-hidden="true">
              <Icon name="graph" />
            </span>
            <h1>Agent Map</h1>
          </div>
          <p className="lede">
            Mission graph from the agent-map API. Hover a node for its summary; select it for details.
          </p>
        </div>
        {mission && <StatusMark value={mission.status} />}
      </section>

      <div className="agent-toolbar">
        <label className="agent-mission-picker">
          <span className="sr-only">Mission</span>
          <Icon name="target" size={16} />
          <select
            value={missionId ?? ""}
            onChange={(event) => navigate(`/missions/${event.target.value}/map`)}
            disabled={!missions?.length}
          >
            {!missions?.length && <option value="">{missions ? "No missions" : "Loading missions…"}</option>}
            {missions?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>

        <div className="segmented" role="radiogroup" aria-label="Data source">
          {(
            [
              ["live", "Live API", "radio"],
              ["fixture", "Demo data", "flask"],
            ] as const
          ).map(([value, label, icon]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={effectiveSource === value}
              className={effectiveSource === value ? "is-active" : ""}
              disabled={value === "live" && !missions?.length}
              onClick={() => setSource(value)}
            >
              <Icon name={icon} size={15} />
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`ghost with-icon live-toggle${live ? " is-live" : ""}`}
          onClick={() => setLive((value) => !value)}
          aria-pressed={live}
        >
          {live ? <span className="live-dot" aria-hidden="true" /> : <Icon name="play" size={15} />}
          <span>{live ? "Live" : "Paused"}</span>
        </button>

        <span className="agent-updated muted" aria-live="polite">
          {nodes ? `${nodes.length} nodes · ${agentActions} by agents` : "Loading…"}
          {updatedAt && ` · updated ${timeFormat.format(updatedAt)}`}
          {` · ${streamLabel}`}
        </span>
      </div>

      {effectiveSource === "fixture" && (
        <p className="hint agent-source-hint">
          Demo fixture grows every few seconds locally. It is not from any mission. Switch to Live API for the real snapshot and authenticated stream.
        </p>
      )}

      <ErrorBanner error={missionError ?? error} />

      {nodes === null ? (
        <AgentGraphSkeleton />
      ) : nodes.length === 0 ? (
        <EmptyState icon="graph" title="No actions recorded yet">
          Actions appear here as operators and agents work this mission. Switch to demo data to preview the map.
        </EmptyState>
      ) : (
        <AgentGraph
          nodes={nodes}
          edges={edges}
          fresh={fresh}
          selectedId={selected?.id ?? null}
          onSelect={(node, element) => {
            trigger.current = element;
            setSelected(node);
          }}
        />
      )}

      {kindsPresent.length > 0 && (
        <ul className="agent-legend" aria-label="Action types">
          {kindsPresent.map((kind) => (
            <li key={kind}>
              <Icon name={KIND_META[kind].icon} size={14} />
              {KIND_META[kind].label}
            </li>
          ))}
        </ul>
      )}

      <AgentNodeDrawer node={selected} missionId={effectiveSource === "live" ? missionId : null} onClose={closeDrawer} />
    </Shell>
  );
}
