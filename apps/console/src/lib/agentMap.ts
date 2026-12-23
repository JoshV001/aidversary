import { useEffect, useRef, useState } from "react";
import { api, apiStream, ApiClientError } from "../api";
import type { IconName } from "../components/Icon";

/** Wire kinds from GET /v1/missions/:id/agent-map. */
export type AgentMapKind =
  | "mission"
  | "tool"
  | "model"
  | "finding"
  | "validate"
  | "remediate"
  | "kill"
  | "retest"
  | "recommend"
  | "lifecycle"
  | "action";

export type AgentMapDetail = Record<string, string | number | boolean | null>;

export type ApiAgentMapNode = {
  id: string;
  kind: AgentMapKind;
  action: string;
  at: string;
  actorId: string;
  actorType: "user" | "agent" | "system";
  role: string | null;
  status: string;
  label: string;
  detail: AgentMapDetail;
};

export type ApiAgentMapEdge = {
  id: string;
  source: string;
  target: string;
  kind: "sequence" | "contains" | "about";
};

export type AgentMapPayload = {
  missionId: string;
  generatedAt: string;
  nodes: ApiAgentMapNode[];
  edges: ApiAgentMapEdge[];
};

export type Lane = "operator" | "red" | "blue" | "validator" | "system";

export type NodeStatus = "ok" | "pending" | "blocked" | "failed";

/** Console view of a map node (lanes + sanitized summary). */
export type AgentMapNode = {
  id: string;
  kind: AgentMapKind;
  lane: Lane;
  label: string;
  summary: string;
  actorId: string;
  actorType: "user" | "agent" | "system";
  role: string | null;
  action: string;
  status: NodeStatus;
  rawStatus: string;
  at: string;
  findingId?: string;
  metadata?: AgentMapDetail;
};

export type AgentMapEdge = ApiAgentMapEdge;

export type AgentMapSource = "live" | "fixture";

export const LANES: Array<{ id: Lane; label: string; icon: IconName }> = [
  { id: "operator", label: "Operators", icon: "users" },
  { id: "red", label: "Red agent", icon: "target" },
  { id: "blue", label: "Blue agent", icon: "shield" },
  { id: "validator", label: "Validator", icon: "checkCircle" },
  { id: "system", label: "Platform", icon: "server" },
];

export const KIND_META: Record<AgentMapKind, { label: string; icon: IconName }> = {
  mission: { label: "Mission", icon: "target" },
  tool: { label: "Tool call", icon: "wrench" },
  model: { label: "Model call", icon: "cpu" },
  finding: { label: "Finding", icon: "search" },
  validate: { label: "Validation", icon: "checkCircle" },
  remediate: { label: "Remediation", icon: "shield" },
  kill: { label: "Kill switch", icon: "power" },
  retest: { label: "Retest", icon: "refresh" },
  recommend: { label: "Recommendation", icon: "radio" },
  lifecycle: { label: "Lifecycle", icon: "layers" },
  action: { label: "Action", icon: "workflow" },
};

function laneFor(node: ApiAgentMapNode): Lane {
  if (node.kind === "mission") return "operator";
  if (node.actorType === "user") return "operator";
  const role = (node.role ?? "").toLowerCase();
  if (role.includes("red") || role === "red_operator") return "red";
  if (role.includes("blue") || role === "blue_analyst") return "blue";
  if (role.includes("valid") || role === "validator") return "validator";
  if (role.includes("fix") || role === "fix_evaluator") return "validator";
  if (role.includes("lead") || role.includes("auditor") || role.includes("admin")) return "operator";
  if (node.actorType === "system") return "system";
  const hint = `${node.actorId} ${node.action}`.toLowerCase();
  if (hint.includes("blue")) return "blue";
  if (hint.includes("red")) return "red";
  if (hint.includes("valid")) return "validator";
  return "system";
}

function statusFor(raw: string): NodeStatus {
  const value = raw.toLowerCase();
  if (/deny|denied|block/.test(value)) return "blocked";
  if (/fail|error/.test(value)) return "failed";
  if (/pending|requested|await/.test(value)) return "pending";
  return "ok";
}

function summaryFor(node: ApiAgentMapNode): string {
  const detail = node.detail ?? {};
  const bits: string[] = [];
  if (typeof detail.tool === "string") bits.push(`Tool ${detail.tool}`);
  if (typeof detail.model === "string") bits.push(`Model ${detail.model}`);
  if (typeof detail.host === "string") bits.push(`Host ${detail.host}`);
  if (typeof detail.reason === "string") bits.push(detail.reason);
  if (typeof detail.recommendation === "string") bits.push(detail.recommendation);
  if (typeof detail.outcome === "string") bits.push(`Outcome ${detail.outcome}`);
  if (typeof detail.title === "string") bits.push(detail.title);
  if (typeof detail.severity === "string") bits.push(detail.severity);
  if (detail.allow === false) bits.push("Denied by policy");
  if (detail.allow === true) bits.push("Allowed");
  if (bits.length) return bits.join(" · ");
  return `${KIND_META[node.kind]?.label ?? "Action"} · ${node.action}`;
}

export function toViewNode(node: ApiAgentMapNode): AgentMapNode {
  const findingId =
    typeof node.detail?.findingId === "string"
      ? node.detail.findingId
      : node.id.startsWith("finding:")
        ? node.id.slice("finding:".length)
        : undefined;
  return {
    id: node.id,
    kind: node.kind in KIND_META ? node.kind : "action",
    lane: laneFor(node),
    label: node.label || node.action,
    summary: summaryFor(node),
    actorId: node.actorId,
    actorType: node.actorType,
    role: node.role,
    action: node.action,
    status: statusFor(node.status),
    rawStatus: node.status,
    at: node.at,
    findingId,
    metadata: node.detail,
  };
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of items) map.set(item.id, item);
  return [...map.values()];
}

function mergePayload(base: AgentMapPayload | null, delta: AgentMapPayload): AgentMapPayload {
  if (!base || base.missionId !== delta.missionId) {
    return {
      missionId: delta.missionId,
      generatedAt: delta.generatedAt,
      nodes: dedupeById(delta.nodes),
      edges: dedupeById(delta.edges),
    };
  }
  return {
    missionId: delta.missionId,
    generatedAt: delta.generatedAt || base.generatedAt,
    nodes: dedupeById([...base.nodes, ...delta.nodes]),
    edges: dedupeById([...base.edges, ...delta.edges]),
  };
}

function sortNodes(nodes: ApiAgentMapNode[]): ApiAgentMapNode[] {
  const mission = nodes.filter((node) => node.kind === "mission");
  const rest = nodes
    .filter((node) => node.kind !== "mission")
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  return [...mission, ...rest];
}

type FixtureStep = {
  kind: AgentMapKind;
  lane: Lane;
  label: string;
  status: string;
  summary: string;
  action: string;
  about?: number;
};

const FIXTURE: FixtureStep[] = [
  { kind: "lifecycle", lane: "operator", label: "Mission authorized", status: "completed", action: "mission.authorize", summary: "Lead authorized juice-shop at observe." },
  { kind: "lifecycle", lane: "system", label: "Sandboxes provisioned", status: "completed", action: "mission.start", summary: "Red/blue sandboxes under egress policy." },
  { kind: "tool", lane: "red", label: "Service inventory", status: "completed", action: "tool.invoke", summary: "Listed lab HTTP services." },
  { kind: "recommend", lane: "blue", label: "Telemetry baseline", status: "completed", action: "blue.recommend", summary: "Baseline rates and alert rules." },
  { kind: "model", lane: "red", label: "Rank next step", status: "completed", action: "gateway.complete", summary: "Ranked candidates within impact cap." },
  { kind: "tool", lane: "red", label: "Brokered input check", status: "completed", action: "tool.invoke", summary: "Observe-tier form check." },
  { kind: "tool", lane: "system", label: "Out-of-scope call blocked", status: "denied", action: "tool.invoke", summary: "Denied host outside scope." },
  { kind: "recommend", lane: "blue", label: "Anomaly detected", status: "completed", action: "blue.recommend", summary: "Unusual input patterns from red." },
  { kind: "finding", lane: "red", label: "Candidate finding", status: "open", action: "finding.recorded", summary: "Candidate input-handling weakness (CWE-20)." },
  { kind: "validate", lane: "validator", label: "Independent validation", status: "completed", action: "finding.validate", summary: "Confirmed on a different provider.", about: 8 },
  { kind: "finding", lane: "validator", label: "Finding validated", status: "validated", action: "finding.recorded", summary: "Validated; proof stored." },
  { kind: "remediate", lane: "blue", label: "Compensating control", status: "requested", action: "remediate.propose", summary: "WAF rule awaiting dual approval.", about: 10 },
  { kind: "remediate", lane: "operator", label: "Remediation approved", status: "completed", action: "remediate.approve", summary: "Second lead approved.", about: 11 },
  { kind: "retest", lane: "validator", label: "Retest closed", status: "blocked", action: "fix_eval.retest", summary: "Replay blocked; finding closed.", about: 10 },
  { kind: "lifecycle", lane: "system", label: "Controls mapped", status: "completed", action: "mission.status", summary: "Linked NIST CSF protect/detect records." },
  { kind: "action", lane: "operator", label: "Evidence exported", status: "completed", action: "evidence.export", summary: "Auditor packet without certification claims." },
];

const FIXTURE_ACTORS: Record<Lane, { actorId: string; actorType: ApiAgentMapNode["actorType"]; role: string | null }> = {
  operator: { actorId: "lead", actorType: "user", role: "engagement_lead" },
  red: { actorId: "agent-red-01", actorType: "agent", role: "red_operator" },
  blue: { actorId: "agent-blue-01", actorType: "agent", role: "blue_analyst" },
  validator: { actorId: "agent-validator-01", actorType: "agent", role: "validator" },
  system: { actorId: "control-plane", actorType: "system", role: null },
};

export function fixturePayload(count: number, missionId = "fixture-mission"): AgentMapPayload {
  const start = Date.now() - FIXTURE.length * 45_000;
  const missionNode: ApiAgentMapNode = {
    id: `mission:${missionId}`,
    kind: "mission",
    action: "mission.root",
    at: new Date(start - 60_000).toISOString(),
    actorId: "lead",
    actorType: "user",
    role: null,
    status: "active",
    label: "Demo mission",
    detail: { status: "active" },
  };
  const steps = FIXTURE.slice(0, count).map((step, index): ApiAgentMapNode => {
    const actor = FIXTURE_ACTORS[step.lane];
    return {
      id: `fixture-${index}`,
      kind: step.kind,
      action: step.action,
      at: new Date(start + index * 45_000).toISOString(),
      actorId: actor.actorId,
      actorType: actor.actorType,
      role: actor.role,
      status: step.status,
      label: step.label,
      detail: { summary: step.summary, source: "fixture" },
    };
  });
  const nodes = [missionNode, ...steps];
  const edges: ApiAgentMapEdge[] = [];
  for (const node of steps) {
    edges.push({ id: `contains:${node.id}`, source: missionNode.id, target: node.id, kind: "contains" });
  }
  for (let i = 0; i < steps.length - 1; i += 1) {
    edges.push({
      id: `sequence:${steps[i].id}:${steps[i + 1].id}`,
      source: steps[i].id,
      target: steps[i + 1].id,
      kind: "sequence",
    });
  }
  FIXTURE.slice(0, count).forEach((step, index) => {
    if (step.about === undefined || step.about >= count) return;
    edges.push({
      id: `about:fixture-${step.about}:fixture-${index}`,
      source: `fixture-${step.about}`,
      target: `fixture-${index}`,
      kind: "about",
    });
  });
  return {
    missionId,
    generatedAt: new Date().toISOString(),
    nodes,
    edges,
  };
}

const FIXTURE_TICK_MS = 2800;
const FIXTURE_START = 6;

function viewFromPayload(payload: AgentMapPayload | null) {
  if (!payload) return { nodes: null as AgentMapNode[] | null, edges: [] as AgentMapEdge[] };
  const nodes = sortNodes(payload.nodes).map(toViewNode);
  return { nodes, edges: payload.edges };
}

/**
 * Live graph: snapshot then authenticated fetch SSE (not EventSource).
 * Demo fixture remains an explicit alternate source.
 */
export function useAgentMap(missionId: string | null, source: AgentMapSource, live: boolean) {
  const [payload, setPayload] = useState<AgentMapPayload | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [streamState, setStreamState] = useState<"idle" | "connecting" | "live" | "closed">("idle");
  const known = useRef<Set<string>>(new Set());
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const fixtureCount = useRef(FIXTURE_START);
  const payloadRef = useRef<AgentMapPayload | null>(null);

  function commit(next: AgentMapPayload, { markFresh }: { markFresh: boolean }) {
    const sorted: AgentMapPayload = {
      ...next,
      nodes: sortNodes(dedupeById(next.nodes)),
      edges: dedupeById(next.edges),
    };
    const added = new Set(sorted.nodes.filter((node) => !known.current.has(node.id)).map((node) => node.id));
    const firstLoad = known.current.size === 0;
    known.current = new Set(sorted.nodes.map((node) => node.id));
    payloadRef.current = sorted;
    setFresh(markFresh && !firstLoad ? added : new Set());
    setPayload(sorted);
    setUpdatedAt(new Date());
  }

  useEffect(() => {
    known.current = new Set();
    fixtureCount.current = FIXTURE_START;
    payloadRef.current = null;
    setPayload(null);
    setError(null);
    setFresh(new Set());
    setStreamState("idle");
  }, [missionId, source]);

  useEffect(() => {
    if (source !== "fixture") return;
    commit(fixturePayload(fixtureCount.current), { markFresh: false });
    if (!live) return;
    const timer = window.setInterval(() => {
      if (fixtureCount.current >= FIXTURE.length) return;
      fixtureCount.current += 1;
      commit(fixturePayload(fixtureCount.current), { markFresh: true });
    }, FIXTURE_TICK_MS);
    return () => window.clearInterval(timer);
  }, [source, live]);

  useEffect(() => {
    if (source !== "live" || !missionId) return;
    const controller = new AbortController();
    let cancelled = false;

    const run = async () => {
      try {
        setStreamState("connecting");
        const snapshot = await api<AgentMapPayload>(`/v1/missions/${missionId}/agent-map`, {
          signal: controller.signal,
        });
        if (cancelled) return;
        setError(null);
        commit(snapshot, { markFresh: false });

        if (!live) {
          setStreamState("closed");
          return;
        }

        setStreamState("connecting");
        await apiStream(`/v1/missions/${missionId}/agent-map/stream?after=${encodeURIComponent(snapshot.generatedAt)}`, {
          signal: controller.signal,
          onEvent: (frame) => {
            if (cancelled) return;
            if (frame.event === "ready") {
              setStreamState("live");
              return;
            }
            if (frame.event === "ping") return;
            if (frame.event === "error") {
              let code = "INTERNAL";
              let message = "Agent map stream closed";
              try {
                const body = JSON.parse(frame.data) as { code?: string; message?: string };
                code = body.code ?? code;
                message = body.message ?? message;
              } catch {
                /* ignore */
              }
              // Expected stream end after a good snapshot — keep the graph, no banner.
              const softClose =
                Boolean(payloadRef.current) &&
                (code === "NOT_FOUND" || /stream closed/i.test(message));
              if (!softClose) setError(new ApiClientError(code, message, {}));
              setStreamState("closed");
              return;
            }
            if (frame.event !== "update") return;
            try {
              const delta = JSON.parse(frame.data) as AgentMapPayload;
              const merged = mergePayload(payloadRef.current, delta);
              commit(merged, { markFresh: true });
              setStreamState("live");
              setError(null);
            } catch (reason) {
              setError(reason);
            }
          },
        });
        if (!cancelled) setStreamState("closed");
      } catch (reason) {
        if (cancelled || (reason instanceof DOMException && reason.name === "AbortError")) return;
        setError(reason);
        setPayload((current) => current);
        setStreamState("closed");
      }
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [missionId, source, live]);

  const { nodes, edges } = viewFromPayload(payload);
  return { nodes, edges, error, updatedAt, fresh, streamState, generatedAt: payload?.generatedAt ?? null };
}
