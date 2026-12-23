import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { AgentMapEdge, AgentMapNode, KIND_META, LANES, Lane } from "../lib/agentMap";
import { prefersReducedMotion } from "../lib/motion";
import { Skeleton } from "./Feedback";
import { Icon } from "./Icon";

const LABEL_W = 152;
const NODE_W = 188;
const NODE_H = 60;
const COL_W = 232;
const LANE_H = 96;
const PAD = 28;

type Placed = AgentMapNode & { x: number; y: number; laneIndex: number; column: number };

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function layout(nodes: AgentMapNode[], edges: AgentMapEdge[]) {
  const laneIndex = new Map<Lane, number>(LANES.map((lane, index) => [lane.id, index]));
  // Mission root stays in column 0; remaining nodes fan out by time order.
  const timeline = nodes.filter((node) => node.kind !== "mission");
  const mission = nodes.find((node) => node.kind === "mission");
  const ordered = mission ? [mission, ...timeline] : timeline;

  const placed: Placed[] = ordered.map((node, index) => {
    const lane = laneIndex.get(node.lane) ?? LANES.length - 1;
    const column = node.kind === "mission" ? 0 : mission ? index : index;
    return {
      ...node,
      laneIndex: lane,
      column,
      x: LABEL_W + PAD + column * COL_W,
      y: lane * LANE_H + (LANE_H - NODE_H) / 2,
    };
  });
  const byId = new Map(placed.map((node) => [node.id, node]));

  const drawn = edges
    .filter((edge) => edge.kind !== "contains")
    .filter((edge) => byId.has(edge.source) && byId.has(edge.target))
    .map((edge) => {
      const from = byId.get(edge.source)!;
      const to = byId.get(edge.target)!;
      const x1 = from.x + NODE_W;
      const y1 = from.y + NODE_H / 2;
      const x2 = to.x;
      const y2 = to.y + NODE_H / 2;
      const bend = Math.max(36, Math.abs(x2 - x1) / 2);
      return {
        id: edge.id,
        kind: edge.kind,
        to: to.id,
        from: from.id,
        crossLane: from.laneIndex !== to.laneIndex,
        d: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
      };
    });

  // Fallback sequence when the payload has no sequence edges yet.
  if (!drawn.some((edge) => edge.kind === "sequence") && placed.length > 1) {
    for (let i = 0; i < placed.length - 1; i += 1) {
      const from = placed[i];
      const to = placed[i + 1];
      if (from.kind === "mission") continue;
      const x1 = from.x + NODE_W;
      const y1 = from.y + NODE_H / 2;
      const x2 = to.x;
      const y2 = to.y + NODE_H / 2;
      const bend = Math.max(36, (x2 - x1) / 2);
      drawn.push({
        id: `fallback:${from.id}:${to.id}`,
        kind: "sequence",
        to: to.id,
        from: from.id,
        crossLane: from.laneIndex !== to.laneIndex,
        d: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
      });
    }
  }

  const columns = Math.max(...placed.map((node) => node.column), 0) + 1;
  const width = LABEL_W + PAD * 2 + Math.max(columns, 1) * COL_W;
  const height = LANES.length * LANE_H;
  return { placed, edges: drawn, width, height };
}

export function AgentGraph({
  nodes,
  edges,
  fresh,
  selectedId,
  onSelect,
}: {
  nodes: AgentMapNode[];
  edges: AgentMapEdge[];
  fresh: Set<string>;
  selectedId: string | null;
  onSelect: (node: AgentMapNode, trigger: HTMLElement) => void;
}) {
  const { placed, edges: drawn, width, height } = useMemo(() => layout(nodes, edges), [nodes, edges]);
  const scroller = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<Placed | null>(null);
  const pinnedToEnd = useRef(true);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !pinnedToEnd.current) return;
    element.scrollTo({ left: element.scrollWidth, behavior: fresh.size && !prefersReducedMotion() ? "smooth" : "auto" });
  }, [nodes.length, fresh.size]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onScroll = () => {
      pinnedToEnd.current = element.scrollLeft + element.clientWidth >= element.scrollWidth - COL_W;
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div className="agent-graph" ref={scroller} role="region" aria-label="Agent action map" tabIndex={0}>
      <div className="agent-canvas" style={{ width, height }}>
        {LANES.map((lane, index) => (
          <div key={lane.id} className={`agent-lane lane-${lane.id}`} style={{ top: index * LANE_H, height: LANE_H }}>
            <div className="agent-lane-label" style={{ width: LABEL_W }}>
              <Icon name={lane.icon} size={16} />
              <span>{lane.label}</span>
            </div>
          </div>
        ))}
        <svg className="agent-edges" width={width} height={height} aria-hidden="true">
          {drawn.map((edge) => (
            <path
              key={edge.id}
              d={edge.d}
              pathLength={1}
              className={`agent-edge kind-${edge.kind}${edge.crossLane ? " cross" : ""}${
                fresh.has(edge.to) ? " is-new" : ""
              }${hovered && (edge.from === hovered.id || edge.to === hovered.id) ? " is-lit" : ""}`}
            />
          ))}
        </svg>
        {placed.map((node, index) => {
          const meta = KIND_META[node.kind];
          return (
            <button
              key={node.id}
              type="button"
              className={`agent-node lane-${node.lane} status-${node.status}${fresh.has(node.id) ? " is-new" : ""}${
                selectedId === node.id ? " is-selected" : ""
              }`}
              style={{
                left: node.x,
                top: node.y,
                width: NODE_W,
                height: NODE_H,
                animationDelay: fresh.size ? undefined : `${Math.min(index, 12) * 35}ms`,
              }}
              aria-label={`${node.label}. ${meta.label} by ${node.actorId} at ${timeFormat.format(new Date(node.at))}. ${node.rawStatus}.`}
              aria-describedby={hovered?.id === node.id ? "agent-tooltip" : undefined}
              onMouseEnter={() => setHovered(node)}
              onMouseLeave={() => setHovered((current) => (current?.id === node.id ? null : current))}
              onFocus={() => setHovered(node)}
              onBlur={() => setHovered((current) => (current?.id === node.id ? null : current))}
              onClick={(event) => onSelect(node, event.currentTarget)}
            >
              <span className="agent-node-icon">
                <Icon name={meta.icon} size={17} />
              </span>
              <span className="agent-node-text">
                <strong>{node.label}</strong>
                <span>
                  {meta.label} · {timeFormat.format(new Date(node.at))}
                </span>
              </span>
              {node.status !== "ok" && <span className="agent-node-flag" aria-hidden="true" />}
            </button>
          );
        })}
        {hovered && (
          <div
            id="agent-tooltip"
            role="tooltip"
            className={`agent-tooltip${hovered.laneIndex < 2 ? " below" : ""}`}
            style={{
              left: hovered.x + NODE_W / 2,
              top: hovered.laneIndex < 2 ? hovered.y + NODE_H + 10 : hovered.y - 10,
            }}
          >
            <div className="agent-tooltip-head">
              <Icon name={KIND_META[hovered.kind].icon} size={14} />
              <span>{KIND_META[hovered.kind].label}</span>
              <span className={`agent-status-chip status-${hovered.status}`}>{hovered.rawStatus}</span>
            </div>
            <strong>{hovered.label}</strong>
            <p>{hovered.summary}</p>
            <span className="agent-tooltip-meta">
              {hovered.actorId} · {timeFormat.format(new Date(hovered.at))}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

export function AgentGraphSkeleton() {
  return (
    <div className="agent-graph is-loading" role="status" aria-label="Loading agent map">
      <div className="agent-canvas" style={{ width: "100%", height: LANES.length * LANE_H }}>
        {LANES.map((lane, index) => (
          <div key={lane.id} className="agent-lane" style={{ top: index * LANE_H, height: LANE_H }}>
            <div className="agent-lane-label" style={{ width: LABEL_W }}>
              <Skeleton width="70%" height="0.8rem" />
            </div>
            {[0, 1, 2, 3]
              .filter((column) => (column + index) % 2 === 0)
              .map((column) => (
                <span
                  key={column}
                  className="agent-skeleton-node"
                  style={{ left: LABEL_W + PAD + column * COL_W, top: (LANE_H - NODE_H) / 2 }}
                >
                  <Skeleton width={NODE_W} height={NODE_H} radius="12px" />
                </span>
              ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function AgentNodeDrawer({
  node,
  missionId,
  onClose,
}: {
  node: AgentMapNode | null;
  missionId: string | null;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<AgentMapNode | null>(node);
  const closeButton = useRef<HTMLButtonElement>(null);
  const open = Boolean(node);

  useEffect(() => {
    if (node) setShown(node);
  }, [node]);

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const meta = shown ? KIND_META[shown.kind] : null;
  const lane = shown ? LANES.find((item) => item.id === shown.lane) : null;

  return createPortal(
    <>
      <button
        type="button"
        className={`drawer-scrim${open ? " is-open" : ""}`}
        aria-label="Close details"
        tabIndex={-1}
        onClick={onClose}
      />
      <aside
        className={`agent-drawer${open ? " is-open" : ""}`}
        aria-label="Action details"
        aria-hidden={!open}
        role="dialog"
      >
        {shown && meta && (
          <>
            <header className="agent-drawer-head">
              <span className={`agent-node-icon lane-${shown.lane}`}>
                <Icon name={meta.icon} size={20} />
              </span>
              <div>
                <p className="eyebrow">{meta.label}</p>
                <h2>{shown.label}</h2>
              </div>
              <button ref={closeButton} type="button" className="icon-button" onClick={onClose} aria-label="Close details" tabIndex={open ? 0 : -1}>
                <Icon name="x" />
              </button>
            </header>
            <p className="agent-drawer-summary">{shown.summary}</p>
            <dl className="agent-drawer-meta">
              <div>
                <dt>Actor</dt>
                <dd>
                  {lane?.label}
                  {shown.role ? ` · ${shown.role}` : ""} · <code>{shown.actorId}</code>
                </dd>
              </div>
              <div>
                <dt>Action</dt>
                <dd>
                  <code>{shown.action}</code>
                </dd>
              </div>
              <div>
                <dt>Time</dt>
                <dd>{new Date(shown.at).toLocaleString()}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  <span className={`agent-status-chip status-${shown.status}`}>{shown.rawStatus}</span>
                </dd>
              </div>
              <div>
                <dt>Node id</dt>
                <dd>
                  <code>{shown.id}</code>
                </dd>
              </div>
            </dl>
            {shown.findingId && missionId && (
              <Link className="ghost-link" to={`/missions/${missionId}/findings/${shown.findingId}`} tabIndex={open ? 0 : -1}>
                <Icon name="search" size={16} />
                Open finding
              </Link>
            )}
            {shown.metadata && Object.keys(shown.metadata).length > 0 && (
              <section className="agent-drawer-section">
                <h3>Detail</h3>
                <p className="hint">Server-scrubbed fields only; secrets and step-level exploit content are not included.</p>
                <pre>{JSON.stringify(shown.metadata, null, 2)}</pre>
              </section>
            )}
          </>
        )}
      </aside>
    </>,
    document.body,
  );
}
