/** Local-safe RoE / DPA template stubs and attachment kinds. Content is markdown text, not binary upload. */

export const ATTACHMENT_KINDS = ["roe", "dpa", "other", "pack", "remediation-draft"] as const;

export type GovernanceTemplate = {
  id: string;
  kind: "roe" | "dpa";
  title: string;
  filename: string;
  summary: string;
  contentText: string;
};

export const ROE_TEMPLATES: readonly GovernanceTemplate[] = [
  {
    id: "roe-lab-observe",
    kind: "roe",
    title: "Lab observe RoE",
    filename: "roe-lab-observe.md",
    summary: "Observe-tier lab engagement: internal hosts only, no transmit packs, kill switch armed.",
    contentText: `# Rules of engagement — lab observe

- Scope: compose lab hosts only (Juice Shop, DVWA, OpenLDAP).
- Impact tier max: observe.
- Out of scope: production, cloud TF apply, RF transmit, vehicle benches.
- Kill switch: armed; dual-control remediate approval required.
- Evidence: metadata and hashes only; no exploit playbooks in customer exports.
`,
  },
  {
    id: "roe-engagement-blank",
    kind: "roe",
    title: "Engagement RoE worksheet",
    filename: "roe-engagement-blank.md",
    summary: "Fill-in worksheet for parties, window, assets, impact cap, and kill contact.",
    contentText: `# Rules of engagement

Parties:
Window start:
Window end:
Assets in scope:
Assets out of scope:
Impact cap:
Quiet hours:
Approvers (two distinct leads for remediate):
Kill contact:

This attachment authorizes only the named lab assets during the window. It does not authorize a default route, a provider key in a worker, or an action outside the mission.
`,
  },
] as const;

export const DPA_TEMPLATES: readonly GovernanceTemplate[] = [
  {
    id: "dpa-customer-owned",
    kind: "dpa",
    title: "Customer-owned deploy DPA sketch",
    filename: "dpa-customer-owned.md",
    summary: "Local template for customer-owned control plane; not legal advice.",
    contentText: `# Data processing sketch — customer-owned deploy

- Controller: customer.
- Processor: AIdversary control plane on customer infra (compose/Helm).
- Categories: mission metadata, findings metadata, audit events, model-usage meters.
- Not stored: provider secrets in API responses; raw exploit procedures in exports.
- Subprocessors: none for local-only; hosted inference keys stay BYO and out of band.
- Retention: engagement window + customer policy.
`,
  },
  {
    id: "dpa-lab-local",
    kind: "dpa",
    title: "Local lab DPA sketch",
    filename: "dpa-lab-local.md",
    summary: "Local-only processing sketch for compose lab missions; not legal advice.",
    contentText: `# Data processing sketch — local lab

- Controller: operator org.
- Processor: local AIdversary control plane.
- Categories: mission metadata, candidate findings, audit events.
- Transfer: none; lab fixtures stay on the compose network.
- Retention: until the operator deletes the mission record.
`,
  },
] as const;

export function templatesFor(kind: "roe" | "dpa"): readonly GovernanceTemplate[] {
  return kind === "roe" ? ROE_TEMPLATES : DPA_TEMPLATES;
}

export function templateById(id: string): GovernanceTemplate | undefined {
  return [...ROE_TEMPLATES, ...DPA_TEMPLATES].find((entry) => entry.id === id);
}
