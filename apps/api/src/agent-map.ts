export const AGENT_MAP_KINDS = [
  "mission",
  "tool",
  "model",
  "finding",
  "validate",
  "remediate",
  "kill",
  "retest",
  "recommend",
  "lifecycle",
  "action",
] as const;

export type AgentMapKind = (typeof AGENT_MAP_KINDS)[number];

export type AgentMapDetail = Record<string, string | number | boolean | null>;

export type AgentMapNode = {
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

export type AgentMapEdgeKind = "sequence" | "contains" | "about";

export type AgentMapEdge = {
  id: string;
  source: string;
  target: string;
  kind: AgentMapEdgeKind;
};

export type AgentMap = {
  missionId: string;
  generatedAt: string;
  nodes: AgentMapNode[];
  edges: AgentMapEdge[];
};

export type AgentMapAudit = {
  id: string;
  actorType: string;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  payload: unknown;
  createdAt: Date;
};

export type AgentMapFinding = {
  id: string;
  status: string;
  title: string;
  severity: string;
  createdByAgentId: string | null;
  createdAt: Date;
};

export type AgentMapRetest = {
  id: string;
  findingId: string;
  outcome: string;
  replayedStepCount: number;
  blockedAtOrdinal: number | null;
  ranByAgentId: string;
  createdAt: Date;
};

const DETAIL_KEYS = new Set([
  "tool",
  "host",
  "allow",
  "reason",
  "status",
  "profile",
  "providerId",
  "model",
  "side",
  "outcome",
  "retestId",
  "findingId",
  "title",
  "severity",
  "ack",
  "recommendation",
  "name",
  "url",
]);

const TEXT_LIMIT = 240;

function scrubText(value: string): string {
  const cleaned = value
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/__[A-Z][A-Z0-9_]*__/g, "[redacted]")
    .replace(/\{\{[^{}]+\}\}/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "[redacted]")
    .replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, "[redacted]");
  return cleaned.length > TEXT_LIMIT ? `${cleaned.slice(0, TEXT_LIMIT - 1)}…` : cleaned;
}

function safeUrl(value: string): string {
  try {
    const parsed = new URL(value);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return scrubText(parsed.toString());
  } catch {
    const bare = value.split("?")[0]?.split("#")[0] ?? value;
    return scrubText(bare);
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function detailFromPayload(payload: unknown): AgentMapDetail {
  const record = asRecord(payload);
  if (!record) return {};
  const detail: AgentMapDetail = {};
  for (const [key, value] of Object.entries(record)) {
    if (!DETAIL_KEYS.has(key)) continue;
    const coerced = coerceDetail(key, value);
    if (coerced !== undefined) detail[key] = coerced;
  }
  return detail;
}

function coerceDetail(key: string, value: unknown): string | number | boolean | null | undefined {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") return key === "url" ? safeUrl(value) : scrubText(value);
  return undefined;
}

function actorTypeOf(value: string): AgentMapNode["actorType"] {
  if (value === "user" || value === "agent" || value === "system") return value;
  return "system";
}

export function kindOf(action: string): AgentMapKind {
  if (action === "tool.invoke" || action.startsWith("tool.")) return "tool";
  if (action === "gateway.complete" || action.startsWith("gateway.")) return "model";
  if (action.includes("validat")) return "validate";
  if (action === "finding.reject" || action.startsWith("finding.")) return "finding";
  if (action === "remediate.approve" || action.startsWith("remediate.")) return "remediate";
  if (action === "kill_switch" || action.startsWith("kill")) return "kill";
  if (action === "fix_eval.retest" || action.includes("retest")) return "retest";
  if (action === "blue.recommend") return "recommend";
  if (action.startsWith("mission.")) return "lifecycle";
  return "action";
}

function roleOf(action: string, payload: Record<string, unknown> | null): string | null {
  for (const key of ["role", "profile", "side"] as const) {
    const value = payload?.[key];
    if (typeof value === "string" && value.trim()) return scrubText(value);
  }
  if (action === "tool.invoke" || action.startsWith("tool.")) return "red_operator";
  if (action === "blue.recommend") return "blue_analyst";
  if (action === "fix_eval.retest" || action.includes("retest")) return "fix_evaluator";
  if (action.includes("validat")) return "validator";
  if (action === "remediate.approve" || action.startsWith("remediate.")) return "engagement_lead";
  if (action.startsWith("mission.")) return "engagement_lead";
  return null;
}

function statusOf(action: string, payload: Record<string, unknown> | null): string {
  if (payload?.allow === false) return "denied";
  if (payload?.allow === true) return "completed";
  if (action === "kill_switch" || action.startsWith("kill")) {
    return payload?.ack === true ? "completed" : "requested";
  }
  if (typeof payload?.outcome === "string") return scrubText(payload.outcome);
  if (typeof payload?.status === "string") return scrubText(payload.status);
  return "completed";
}

function labelOf(action: string, kind: AgentMapKind, detail: AgentMapDetail): string {
  const text = (key: string) => (typeof detail[key] === "string" ? detail[key] : null);
  if (kind === "tool") return text("tool") ?? action;
  if (kind === "model") return text("model") ?? text("profile") ?? action;
  if (kind === "finding") return text("title") ?? action;
  if (kind === "kill") return "kill";
  if (kind === "retest") return text("outcome") ?? action;
  if (kind === "recommend") return text("recommendation") ?? action;
  return action;
}

function compareNodes(left: AgentMapNode, right: AgentMapNode): number {
  if (left.at === right.at) return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  return left.at < right.at ? -1 : 1;
}

function auditNode(event: AgentMapAudit): AgentMapNode | null {
  if (!event.action) return null;
  const payload = asRecord(event.payload);
  const detail = detailFromPayload(event.payload);
  if (event.resourceType === "finding" && event.resourceId && detail.findingId === undefined) {
    detail.findingId = event.resourceId;
  }
  if ((event.resourceType === "retest" || event.resourceType === "retest_result") && event.resourceId && detail.retestId === undefined) {
    detail.retestId = event.resourceId;
  }
  const kind = kindOf(event.action);
  return {
    id: `audit:${event.id}`,
    kind,
    action: event.action,
    at: event.createdAt.toISOString(),
    actorId: event.actorId,
    actorType: actorTypeOf(event.actorType),
    role: roleOf(event.action, payload),
    status: statusOf(event.action, payload),
    label: labelOf(event.action, kind, detail),
    detail,
  };
}

export function projectAgentMap(input: {
  missionId: string;
  missionName: string;
  missionStatus: string;
  missionCreatedAt: Date;
  createdBy: string;
  events: AgentMapAudit[];
  findings: AgentMapFinding[];
  retests: AgentMapRetest[];
  now?: Date;
}): AgentMap {
  const missionId = input.missionId;
  const mission: AgentMapNode = {
    id: `mission:${missionId}`,
    kind: "mission",
    action: "mission",
    at: input.missionCreatedAt.toISOString(),
    actorId: input.createdBy,
    actorType: "user",
    role: null,
    status: scrubText(input.missionStatus),
    label: scrubText(input.missionName),
    detail: { status: scrubText(input.missionStatus) },
  };
  const actions: AgentMapNode[] = [];
  for (const event of input.events) {
    const node = auditNode(event);
    if (node) actions.push(node);
  }
  for (const finding of input.findings) {
    actions.push({
      id: `finding:${finding.id}`,
      kind: "finding",
      action: "finding.recorded",
      at: finding.createdAt.toISOString(),
      actorId: finding.createdByAgentId ?? "unknown",
      actorType: finding.createdByAgentId ? "agent" : "system",
      role: finding.createdByAgentId ? "red_operator" : null,
      status: scrubText(finding.status),
      label: scrubText(finding.title),
      detail: {
        findingId: finding.id,
        title: scrubText(finding.title),
        severity: scrubText(finding.severity),
        status: scrubText(finding.status),
      },
    });
  }
  for (const retest of input.retests) {
    const detail: AgentMapDetail = {
      retestId: retest.id,
      findingId: retest.findingId,
      outcome: scrubText(retest.outcome),
      replayedStepCount: retest.replayedStepCount,
    };
    if (retest.blockedAtOrdinal !== null) detail.blockedAtOrdinal = retest.blockedAtOrdinal;
    actions.push({
      id: `retest:${retest.id}`,
      kind: "retest",
      action: "retest.recorded",
      at: retest.createdAt.toISOString(),
      actorId: retest.ranByAgentId,
      actorType: "agent",
      role: "fix_evaluator",
      status: scrubText(retest.outcome),
      label: scrubText(retest.outcome),
      detail,
    });
  }
  actions.sort(compareNodes);
  const nodes = [mission, ...actions];
  const edges: AgentMapEdge[] = [];
  const seen = new Set<string>();
  const add = (edge: AgentMapEdge) => {
    if (seen.has(edge.id)) return;
    seen.add(edge.id);
    edges.push(edge);
  };
  for (const node of actions) {
    add({ id: `contains:${node.id}`, source: mission.id, target: node.id, kind: "contains" });
  }
  for (let index = 1; index < actions.length; index += 1) {
    const source = actions[index - 1];
    const target = actions[index];
    if (!source || !target) continue;
    add({ id: `sequence:${source.id}:${target.id}`, source: source.id, target: target.id, kind: "sequence" });
  }
  const findingNode = new Map<string, string>();
  const retestNode = new Map<string, string>();
  for (const node of actions) {
    const findingId = typeof node.detail.findingId === "string" ? node.detail.findingId : null;
    if (node.kind === "finding" && findingId && (node.id.startsWith("finding:") || !findingNode.has(findingId))) {
      findingNode.set(findingId, node.id);
    }
    const retestId = typeof node.detail.retestId === "string" ? node.detail.retestId : null;
    if (node.kind === "retest" && retestId && (node.id.startsWith("retest:") || !retestNode.has(retestId))) {
      retestNode.set(retestId, node.id);
    }
  }
  for (const node of actions) {
    const findingId = typeof node.detail.findingId === "string" ? node.detail.findingId : null;
    const finding = findingId ? findingNode.get(findingId) : undefined;
    if (finding && finding !== node.id) {
      add({ id: `about:${finding}:${node.id}`, source: finding, target: node.id, kind: "about" });
    }
    const retestId = typeof node.detail.retestId === "string" ? node.detail.retestId : null;
    const retest = retestId ? retestNode.get(retestId) : undefined;
    if (retest && retest !== node.id) {
      add({ id: `about:${retest}:${node.id}`, source: retest, target: node.id, kind: "about" });
    }
  }
  return {
    missionId,
    generatedAt: (input.now ?? new Date()).toISOString(),
    nodes,
    edges,
  };
}

const TERMINAL_MISSION_STATUSES = new Set(["killed", "completed", "failed"]);

/** Mission status when it can no longer change, else null (used to close live streams). */
export function terminalMissionStatus(graph: AgentMap): string | null {
  const status = graph.nodes.find((node) => node.kind === "mission")?.status;
  return status && TERMINAL_MISSION_STATUSES.has(status) ? status : null;
}

export function deltaGraph(graph: AgentMap, after: string): AgentMap {
  const afterMs = Date.parse(after);
  if (Number.isNaN(afterMs)) {
    return { missionId: graph.missionId, generatedAt: graph.generatedAt, nodes: [], edges: [] };
  }
  const fresh = new Set(graph.nodes.filter((node) => Date.parse(node.at) > afterMs).map((node) => node.id));
  return {
    missionId: graph.missionId,
    generatedAt: graph.generatedAt,
    nodes: graph.nodes.filter((node) => fresh.has(node.id)),
    edges: graph.edges.filter((edge) => fresh.has(edge.target)),
  };
}
