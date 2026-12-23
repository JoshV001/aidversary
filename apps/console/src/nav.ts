import type { IconName } from "./components/Icon";

export type NavItem = {
  id: string;
  label: string;
  to: string;
  mark: string;
  icon: IconName;
  live?: boolean;
  phase?: string;
};

export type NavSection = { id: string; label: string; items: NavItem[] };

type FeatureMeta = { title: string; summary: string; doc: string; missing?: string[] };

const item = (
  id: string,
  label: string,
  to: string,
  mark: string,
  icon: IconName,
  live?: boolean,
  phase?: string,
): NavItem => ({ id, label, to, mark, icon, ...(live ? { live: true } : {}), ...(phase ? { phase } : {}) });

/** Full operator surface from roadmap + API matrix, including not-yet-built items. */
export const NAV_SECTIONS: NavSection[] = [
  {
    id: "operate",
    label: "Operate",
    items: [
      item("missions", "Missions", "/missions", "M", "target", true, "P0"),
      item("findings", "Findings", "/findings", "F", "search", true, "P2"),
      item("audit", "Audit", "/audit", "A", "scroll", true, "P0"),
      item("agents", "Agents", "/agents", "Ag", "bot", true, "P1–3"),
      item("agent-map", "Agent Map", "/agent-map", "Am", "graph", true, "P1"),
      item("sandboxes", "Sandboxes", "/sandboxes", "S", "box", true, "P1"),
      item("lab", "Lab targets", "/lab", "L", "flask", true, "P1"),
    ],
  },
  {
    id: "evidence",
    label: "Evidence",
    items: [
      item("grc", "GRC heatmap", "/grc", "G", "grid", true, "P4"),
      item("exports", "Auditor export", "/exports", "Ex", "download", true, "P4"),
      item("chains", "Exploit chains", "/chains", "C", "link", true, "P2"),
      item("retests", "Retests", "/retests", "R", "refresh", true, "P3"),
      item("proofs", "Proof store", "/proofs", "P", "archive", true, "P2"),
    ],
  },
  {
    id: "org",
    label: "Organization",
    items: [
      item("org", "Directory", "/org", "O", "building", true, "P0"),
      item("members", "Members & roles", "/org/members", "Mb", "users", true, "P0"),
      item("profiles", "Model profiles", "/org/profiles", "Mp", "cpu", true, "P0"),
      item("keys", "Provider keys", "/org/keys", "K", "key", true, "P0"),
      item("usage", "Usage & cost", "/org/usage", "U", "chart", true, "P0"),
      item("kill", "Global kill", "/org/kill", "X", "power", true, "P0"),
    ],
  },
  {
    id: "platform",
    label: "Platform",
    items: [
      item("gateway", "Model gateway", "/platform/gateway", "Gw", "network", true, "P2"),
      item("proxy", "Credential proxy", "/platform/proxy", "Cp", "key", true, "P0"),
      item("broker", "Tool broker", "/platform/broker", "Tb", "wrench", true, "P1"),
      item("orchestrator", "Orchestrator", "/platform/orchestrator", "Or", "workflow", true, "P1"),
      item("eval", "Eval & CI", "/platform/eval", "Ev", "checkCircle", true, "P5"),
      item("benchmark", "Model benchmark", "/platform/benchmark", "Bm", "chart", true, "P5"),
      item("detection", "Detection replay", "/platform/detection", "Dt", "radar", true, "P6"),
    ],
  },
  {
    id: "deploy",
    label: "Deploy",
    items: [
      item("compose", "Compose lab", "/deploy/compose", "Dc", "layers", true, "P0"),
      item("openshell", "OpenShell", "/deploy/openshell", "Os", "terminal", true, "P6"),
      item("spiffe", "SPIFFE tokens", "/deploy/spiffe", "Sf", "fingerprint", true, "P6"),
    ],
  },
  {
    id: "governance",
    label: "Governance",
    items: [
      item("roe", "Rules of engagement", "/governance/roe", "Ro", "file", true, "P6"),
      item("dpa", "DPA templates", "/governance/dpa", "Dp", "lock", true, "P6"),
      item("vector", "Second vector", "/governance/vector", "V2", "fork", true, "P6"),
    ],
  },
];

export const NAV_ICONS: Record<string, IconName> = Object.fromEntries(
  NAV_SECTIONS.flatMap((section) => section.items.map((entry) => [entry.id, entry.icon])),
);

/** Compact feature blurbs for planned/live hub pages. Rows: id, title, summary, doc, optional missing routes. */
const FEATURE_ROWS: Array<[string, string, string, string, ...string[]]> = [
  ["findings", "Findings", "Mission findings across the org. Status, CWE, control impact — never exploit steps.", "GET /missions/:id/findings"],
  ["audit", "Audit", "Append-only timelines with org-wide search across missions.", "GET /orgs/:orgId/audit · GET /missions/:id/audit"],
  ["agents", "Agents", "Workers derived from findings, retests, and agent audit events.", "GET /orgs/:orgId/agents · GET /missions/:id/agents"],
  ["sandboxes", "Sandboxes", "Live Docker inventory from the orchestrator when reachable; otherwise mission-derived.", "GET /orgs/:orgId/sandboxes"],
  ["lab", "Lab targets", "Juice Shop, DVWA, and OpenLDAP on the internal compose network — lab hosts only.", "GET /lab/targets"],
  ["grc", "GRC coverage", "Per-framework control coverage from persisted finding mappings. CSV/JSON/SARIF/OCSF export.", "GET /grc/frameworks · GET /grc/coverage · GET /grc/export"],
  ["exports", "Auditor export", "Prove to auditor: JSON + PDF with control ids, hashes, retest ids. Compensating notes write first-class.", "POST /missions/:id/exports/grc · PUT .../controls/compensating"],
  ["chains", "Exploit chains", "Chain metadata and content hashes — sink kind and hash only.", "GET /missions/:id/exploit-chains"],
  ["retests", "Retests", "Replay outcomes. Closed findings require a blocked retest.", "GET /missions/:id/retests"],
  ["proofs", "Proof store", "Tokenized proof refs and content hashes — no raw secrets.", "GET /proofs?orgId="],
  ["members", "Members & roles", "Org directory and RBAC. SoD rejects red+blue on one mission.", "POST /members · PUT /roles"],
  ["profiles", "Model profiles", "Org profiles for red, validator, blue, fix_eval, coordinator, grc.", "GET/PUT /model-profiles"],
  ["keys", "Provider keys", "BYO secrets with metadata list. Secrets never returned after write.", "GET/POST/DELETE /provider-keys"],
  ["usage", "Usage & cost", "Gateway metering page. Empty until traffic is recorded.", "GET /orgs/:orgId/usage"],
  ["kill", "Global kill", "Admin or lead: kill every running or paused mission in the org.", "POST /orgs/:orgId/kill"],
  ["gateway", "Model gateway", "OpenAI, Claude, Claude Code, Gemini, and other catalog adapters. Air-gap refuses hosted providers. Live calls run when a key, org secret, or Claude Code CLI is present.", "GET /gateway/status · docs/hosted-provider-keys.md"],
  ["proxy", "Credential proxy", "Placeholder in; secret only on the upstream hop.", "GET /proxy/status"],
  ["broker", "Tool broker", "Static allowlists by role and impact tier. Audited and budgeted.", "GET /broker/status"],
  ["orchestrator", "Orchestrator", "Lifecycle runner owns start, kill-ack, and live sandbox inventory.", "GET /orchestrator/status"],
  ["eval", "Eval & CI", "Runs local seeded-path, false-exploit, remediation, policy, chaos, and identity suites.", "GET /eval/status · POST /eval/run"],
  ["benchmark", "Model benchmark", "Compare models and profile setups on one inert lab suite. Score, graph, and per-item breakdown.", "GET /benchmark/catalog · POST /orgs/:orgId/benchmark/runs"],
  ["detection", "Detection replay", "Replay lab-marker SIEM doubles; score detectRate; export SARIF / OCSF; ingest SARIF into a mission review queue.", "POST /detection/replay · /detection/export/{ocsf,sarif} · /detection/ingest/sarif"],
  ["compose", "Compose lab", "Local compose control plane inventory from Docker.", "GET /deploy/compose/status"],
  ["openshell", "OpenShell", "Landlock hard_requirement, binary SHA pin, deny-by-default egress.", "GET /deploy/openshell/status"],
  ["spiffe", "SPIFFE tokens", "Prefer JWT-SVID observe identity when SPIRE is up; HMAC fallback. Kill = capability jti (entry delete ≠ JWT invalidate).", "infra/spire/README.md · GET /identity/workloads"],
  ["roe", "Rules of engagement", "Load RoE templates, store markdown attachments, and open saved text for a mission or the org.", "GET /templates/roe · POST /missions/:id/attachments · GET /attachments/:id"],
  ["dpa", "DPA templates", "Load DPA sketches, store markdown attachments, and open saved text for a mission or the org.", "GET /templates/dpa · POST /orgs/:orgId/attachments · GET /attachments/:id"],
  ["vector", "Second vector", "List lab packs, bind them to a mission, and let bound packs drive observe fixtures when the lab target is in scope.", "GET /packs · POST /missions/:id/packs"],
];

export const FEATURE_COPY: Record<string, FeatureMeta> = Object.fromEntries(
  FEATURE_ROWS.map(([id, title, summary, doc, ...missing]) => [
    id,
    { title, summary, doc, ...(missing.length ? { missing } : {}) } satisfies FeatureMeta,
  ]),
);
