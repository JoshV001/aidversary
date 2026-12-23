export type Role = { role: string; missionId: string | null };

export type Org = {
  id: string;
  name: string;
  createdAt?: string;
  caller: { userId: string; roles: Role[] };
  members?: Array<{ id?: string; userId: string; displayName: string | null; email: string | null }>;
  roleAssignments?: Array<{ id?: string; userId: string; role: string; missionId: string | null }>;
};

export type Mission = {
  id: string;
  name: string;
  description: string | null;
  status: string;
  impactTierMax: string;
  scope: {
    assets?: Array<{ kind: string; value: string }>;
    exclusions?: Array<{ kind: string; value: string }>;
    approvers?: string[];
    timeWindow?: { start?: string; end?: string; quietHours?: unknown };
    budgets?: Record<string, number>;
    modelProfiles?: Record<string, { providerId: string; model: string }>;
  };
  modelProfiles?: Record<string, { providerId: string; model: string }>;
  budgets?: Record<string, number>;
  authorizedBy: string | null;
  authorizedAt: string | null;
  createdBy?: string;
  windowStart?: string | null;
  windowEnd?: string | null;
  killSwitchArmed?: boolean;
  archivedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export type AuditItem = {
  id: string;
  action: string;
  actorId: string;
  actorType: string;
  resourceType?: string;
  resourceId?: string | null;
  createdAt: string;
  payload: unknown;
};

export type Finding = {
  id: string;
  missionId: string;
  status: string;
  title: string;
  summary: string;
  severity: string;
  assetRefs: unknown;
  cweIds: string[];
  attackTechniques: string[];
  exploitChainId: string | null;
  createdByAgentId: string | null;
  validatedByAgentId: string | null;
  closedRetestId: string | null;
  /** Active framework mappings (absent on older API builds). */
  mappings?: FindingMapping[];
  createdAt: string;
  updatedAt: string;
};

export type FindingMapping = {
  framework: string;
  controlId: string;
  source: "auto" | "manual" | string;
  basis: string[];
  note?: string | null;
};

export type FrameworkSummary = {
  id: string;
  name: string;
  shortName: string;
  version: string;
  publisher: string;
  url: string | null;
  kind: "control" | "taxonomy" | "risk" | string;
  coverage: "complete" | "subset" | string;
  notes: string | null;
  controlCount: number;
};

export type FrameworkControl = { id: string; title: string; group?: string };
export type Framework = Omit<FrameworkSummary, "controlCount"> & { controls: FrameworkControl[] };

export type CoverageStatus = "failing" | "candidate" | "passing" | "untested";
export type CoverageTotals = Record<CoverageStatus, number> & { controls: number; exercised: number; findings: number };

export type CoverageControl = {
  id: string;
  title: string;
  group: string | null;
  inCatalog: boolean;
  status: CoverageStatus;
  findingCount: number;
  maxSeverity: string | null;
  findings: Array<{ id: string; missionId: string; title: string; status: string; severity: string; source: string }>;
};

export type CoverageReport = {
  framework: FrameworkSummary;
  generatedAt: string;
  scope: { missionId: string | null };
  disclaimer: string;
  totals: CoverageTotals;
  controls: CoverageControl[];
};

export type ControlRecord = {
  id?: string;
  controlIds: string[];
  status: "failing" | "passing" | "untested" | "compensating" | string;
  evidenceHashes?: string[];
  chainHash?: string;
  retestResultId?: string | null;
  notes?: string | null;
  findingId?: string | null;
  statement?: string;
};

export type EvidencePacket = {
  catalogVersion: string;
  framework?: string;
  disclaimer: string;
  coverageGaps: string[];
  breaks: Array<{ findingId: string; controlIds: string[] }>;
  controls: ControlRecord[];
  pdfBase64: string;
  missionId?: string;
  generatedAt?: string;
  scopeAttestation?: string;
};

export type ModelProfiles = Record<string, { providerId: string; model: string; params?: unknown }>;

export type ProviderKeyMeta = {
  id: string;
  providerId: string;
  name: string;
  createdBy: string;
  createdAt: string;
};

export type AgentRosterItem = {
  id: string;
  missionId: string;
  missionName: string;
  missionStatus: string;
  role: string | null;
  source: string;
  lastSeenAt: string;
  status: string;
};

export type SandboxItem = {
  id: string;
  containerId?: string | null;
  missionId: string;
  missionName: string;
  missionStatus: string;
  driver: string;
  network: string;
  state?: string;
  identity: string;
  spiffePreferred: boolean;
  source?: string;
};

export type OpsStatus = {
  surface: string;
  available: boolean;
  local: boolean;
  status: string;
  detail?: string;
  checkedAt?: string;
  [key: string]: unknown;
};

export type LabTarget = {
  id: string;
  name: string;
  host: string;
  ports: number[];
  profile: string;
  kind: string;
};

export type ChainListItem = {
  id: string;
  missionId: string;
  findingId: string | null;
  title: string;
  sinkKind: string | null;
  contentHash: string;
  createdAt: string;
};

export type RetestListItem = {
  id: string;
  missionId: string;
  exploitChainId: string;
  findingId: string;
  outcome: string;
  replayedStepCount: number;
  blockedAtOrdinal: number | null;
  createdAt: string;
};

export type ProofListItem = {
  id: string;
  missionId: string;
  findingId: string | null;
  kind: string;
  title: string;
  contentHash: string;
  proofRef: string | null;
  sampleKind: string;
  createdAt: string;
};

export type DetectionRule = {
  id: string;
  marker: string;
  findingId: string;
  technique: string;
  severity: string;
  title: string;
  labOnly?: boolean;
  productSurface?: string;
  ocsfCategory?: string;
  description?: string;
};

export const TIERS = ["observe", "prove", "remediate"] as const;
export const ROLES = [
  "platform_admin",
  "engagement_lead",
  "auditor",
  "red_operator",
  "blue_analyst",
  "validator",
  "fix_evaluator",
] as const;
export const PROFILE_NAMES = ["red", "validator", "blue", "fix_eval", "coordinator", "grc"] as const;
