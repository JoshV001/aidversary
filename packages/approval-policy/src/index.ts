import { createHash } from "node:crypto";

/**
 * Configuration-driven approval policy for standalone Rules-of-Engagement
 * (RoE) artifacts.
 *
 * Safety boundary (by construction, not by convention):
 * - This module is pure and non-executing. It performs no I/O, no network
 *   access, no firewall/router changes, no tool calls, and no mission
 *   authorization or launch. Its only outputs are plain data records that a
 *   caller may choose to persist.
 * - It is not wired into the live mission-control auth path
 *   (`apps/api/src/control.service.ts`), and it exposes no gate bypass:
 *   the existing `dual` flow remains the default and is unchanged.
 * - It does not reuse any health poller; freshness is derived only from the
 *   frozen artifact's own `frozenAt` timestamp and the caller's clock input.
 */

export type ApprovalPolicyMode = "dual" | "auto";

export type ApprovalPolicyConfig = {
  mode: ApprovalPolicyMode;
  auto: {
    /** Maximum age of a frozen artifact for it to still count as fresh. */
    maxArtifactAgeMs: number;
    /** Tolerated future skew for `frozenAt`. */
    clockSkewMs: number;
  };
};

export const DEFAULT_AUTO_MAX_ARTIFACT_AGE_MS = 15 * 60 * 1000;
export const DEFAULT_CLOCK_SKEW_MS = 60 * 1000;

/** Missing/empty configuration is the existing default: `dual`. */
export function parseApprovalPolicyConfig(raw: unknown, label = "approval policy config"): ApprovalPolicyConfig {
  if (raw === undefined || raw === null) return dualPolicy();
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${label} must be an object`);
  }
  const record = raw as Record<string, unknown>;
  const modeRaw = record.mode === undefined ? "dual" : record.mode;
  if (modeRaw !== "dual" && modeRaw !== "auto") {
    throw new Error(`${label}.mode must be "dual" or "auto"`);
  }
  const autoRaw = (record.auto ?? {}) as Record<string, unknown>;
  const maxArtifactAgeMs = positiveNumber(autoRaw.maxArtifactAgeMs, DEFAULT_AUTO_MAX_ARTIFACT_AGE_MS, `${label}.auto.maxArtifactAgeMs`);
  const clockSkewMs = positiveNumber(autoRaw.clockSkewMs, DEFAULT_CLOCK_SKEW_MS, `${label}.auto.clockSkewMs`);
  return { mode: modeRaw, auto: { maxArtifactAgeMs, clockSkewMs } };
}

export function approvalPolicyFromEnv(env: Record<string, string | undefined>): ApprovalPolicyConfig {
  const mode = (env.APPROVAL_POLICY_MODE ?? "").trim();
  const maxAge = (env.APPROVAL_POLICY_AUTO_MAX_AGE_MS ?? "").trim();
  return parseApprovalPolicyConfig(
    {
      ...(mode ? { mode } : {}),
      ...(maxAge ? { auto: { maxArtifactAgeMs: Number(maxAge) } } : {}),
    },
    "APPROVAL_POLICY env",
  );
}

function dualPolicy(): ApprovalPolicyConfig {
  return { mode: "dual", auto: { maxArtifactAgeMs: DEFAULT_AUTO_MAX_ARTIFACT_AGE_MS, clockSkewMs: DEFAULT_CLOCK_SKEW_MS } };
}

function positiveNumber(value: unknown, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive finite number`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Canonical hashing (sorted keys, UTF-8, no insignificant whitespace).
// Mirrors the canonical form used by @aidversary/schema so a future wiring
// can compare hashes across packages without this package executing anything.
// ---------------------------------------------------------------------------

function canonicalize(value: unknown, depth: number): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical JSON rejects non-finite numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => (entry === undefined ? "null" : canonicalize(entry, depth + 1))).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key], depth + 1)}`).join(",")}}`;
  }
  throw new Error(`canonical JSON rejects ${typeof value}`);
}

export function canonicalJson(value: unknown): string {
  return canonicalize(value, 0);
}

export function sha256Hex(utf8: string): string {
  return createHash("sha256").update(utf8, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// Standalone RoE artifact: normalized, frozen configuration.
// ---------------------------------------------------------------------------

export const IMPACT_TIERS = ["observe", "prove", "remediate"] as const;
export type ImpactTier = (typeof IMPACT_TIERS)[number];

export type RoeConfigInput = {
  title: string;
  scopeAssets: string[];
  exclusions?: string[];
  impactTierMax: ImpactTier;
  killSwitchArmed: boolean;
  windowStart?: string;
  windowEnd?: string;
  approvers?: string[];
};

export type NormalizedRoeConfig = Required<Omit<RoeConfigInput, "windowStart" | "windowEnd">> & {
  windowStart?: string;
  windowEnd?: string;
};

export type FrozenRoeArtifact = {
  kind: "roe-standalone";
  artifactId: string;
  frozenAt: string;
  normalized: NormalizedRoeConfig;
  configHash: string;
};

function cleanList(values: string[] | undefined, label: string): string[] {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.some((value) => typeof value !== "string")) {
    throw new Error(`${label} must be an array of strings`);
  }
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

/** Deterministic normalization: trimmed, de-duplicated, sorted lists. */
export function normalizeRoeConfig(input: RoeConfigInput): NormalizedRoeConfig {
  if (!input || typeof input !== "object") throw new Error("RoE config must be an object");
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new Error("RoE config title is required");
  if (!IMPACT_TIERS.includes(input.impactTierMax)) {
    throw new Error(`RoE config impactTierMax must be one of ${IMPACT_TIERS.join(", ")}`);
  }
  if (typeof input.killSwitchArmed !== "boolean") throw new Error("RoE config killSwitchArmed must be a boolean");
  const scopeAssets = cleanList(input.scopeAssets, "RoE config scopeAssets");
  if (scopeAssets.length === 0) throw new Error("RoE config scopeAssets must not be empty");
  const normalized: NormalizedRoeConfig = {
    title,
    scopeAssets,
    exclusions: cleanList(input.exclusions, "RoE config exclusions"),
    impactTierMax: input.impactTierMax,
    killSwitchArmed: input.killSwitchArmed,
    approvers: cleanList(input.approvers, "RoE config approvers"),
  };
  if (input.windowStart !== undefined) normalized.windowStart = input.windowStart;
  if (input.windowEnd !== undefined) normalized.windowEnd = input.windowEnd;
  return normalized;
}

export function freezeRoeArtifact(
  input: RoeConfigInput,
  opts: { artifactId: string; frozenAt: string },
): FrozenRoeArtifact {
  if (!opts.artifactId?.trim()) throw new Error("artifactId is required");
  if (Number.isNaN(Date.parse(opts.frozenAt))) throw new Error("frozenAt must be an ISO timestamp");
  const normalized = normalizeRoeConfig(input);
  return {
    kind: "roe-standalone",
    artifactId: opts.artifactId,
    frozenAt: opts.frozenAt,
    normalized,
    configHash: sha256Hex(canonicalJson(normalized)),
  };
}

// ---------------------------------------------------------------------------
// Evaluation. Every result explicitly states the absence of side effects.
// ---------------------------------------------------------------------------

export type NoEffects = {
  grantsNetworkAccess: false;
  changesFirewallOrRouter: false;
  authorizesMission: false;
  launchesMission: false;
  makesToolCalls: false;
};

export const NO_EFFECTS: NoEffects = {
  grantsNetworkAccess: false,
  changesFirewallOrRouter: false,
  authorizesMission: false,
  launchesMission: false,
  makesToolCalls: false,
};

export type HoldInput = boolean | { active: boolean; reason?: string } | undefined;

export type EvaluateContext = {
  /** Current (possibly edited) draft to compare against the frozen artifact. */
  currentDraft?: RoeConfigInput;
  hold?: HoldInput;
  /** Caller-supplied clock (ISO string or epoch ms). No polling is performed. */
  now: string | number;
  /** Hashes / artifact ids already attested or approved, to reject replay. */
  seenConfigHashes?: readonly string[];
  seenArtifactIds?: readonly string[];
  /** Human approvers, used only by the `dual` mode. */
  humanApproverIds?: readonly string[];
};

export type AttestationRecord = {
  artifactId: string;
  configHash: string;
  status: "passing";
  mode: "auto";
  recordedAt: string;
  effects: NoEffects;
};

export type ApprovalDecision =
  | { status: "auto_approved"; attestation: AttestationRecord; approvedBy: "approval-policy:auto"; effects: NoEffects }
  | { status: "dual_approved"; approverIds: string[]; required: 2; effects: NoEffects }
  | { status: "dual_required"; approverIds: string[]; required: 2; effects: NoEffects }
  | { status: "mismatch"; reasons: string[]; effects: NoEffects };

export type AttestationResult =
  | { status: "passing"; attestation: AttestationRecord; effects: NoEffects }
  | { status: "mismatch"; reasons: string[]; effects: NoEffects }
  | { status: "dual_required"; approverIds: string[]; required: 2; effects: NoEffects };

function holdActive(hold: HoldInput): boolean {
  if (hold === undefined) return false;
  return typeof hold === "boolean" ? hold : Boolean(hold.active);
}

function nowMs(now: string | number): number {
  const ms = typeof now === "number" ? now : Date.parse(now);
  if (!Number.isFinite(ms)) throw new Error("now must be an ISO timestamp or epoch milliseconds");
  return ms;
}

/**
 * Shared fail-closed checks for the auto path. Returns mismatch reasons;
 * an empty list means the frozen artifact still matches exactly.
 */
function autoMismatchReasons(
  policy: ApprovalPolicyConfig,
  frozen: FrozenRoeArtifact,
  ctx: EvaluateContext,
): string[] {
  const reasons: string[] = [];
  if (!frozen || frozen.kind !== "roe-standalone") reasons.push("not_a_standalone_roe_artifact");
  if (holdActive(ctx.hold)) reasons.push("hold_active");

  let recomputed: string | undefined;
  try {
    const renormalized = normalizeRoeConfig(frozen.normalized);
    if (canonicalJson(renormalized) !== canonicalJson(frozen.normalized)) reasons.push("frozen_config_not_normalized");
    recomputed = sha256Hex(canonicalJson(frozen.normalized));
  } catch {
    reasons.push("frozen_config_invalid");
  }
  if (recomputed !== undefined && recomputed !== frozen.configHash) reasons.push("frozen_config_hash_mismatch");

  if (ctx.currentDraft !== undefined) {
    try {
      const draftHash = sha256Hex(canonicalJson(normalizeRoeConfig(ctx.currentDraft)));
      if (draftHash !== frozen.configHash) reasons.push("draft_changed_since_freeze");
    } catch {
      reasons.push("current_draft_invalid");
    }
  }

  const frozenMs = Date.parse(frozen.frozenAt);
  const currentMs = nowMs(ctx.now);
  if (!Number.isFinite(frozenMs)) {
    reasons.push("frozen_at_invalid");
  } else if (frozenMs - currentMs > policy.auto.clockSkewMs) {
    reasons.push("frozen_in_future");
  } else if (currentMs - frozenMs > policy.auto.maxArtifactAgeMs) {
    reasons.push("artifact_stale");
  }

  if (ctx.seenConfigHashes?.includes(frozen.configHash)) reasons.push("artifact_replay");
  if (ctx.seenArtifactIds?.includes(frozen.artifactId)) reasons.push("artifact_replay");
  return reasons;
}

function distinctApprovers(ids: readonly string[] | undefined): string[] {
  return [...new Set((ids ?? []).map((id) => id.trim()).filter(Boolean))].sort();
}

/**
 * Record a passing attestation for a fresh standalone RoE artifact.
 * In `dual` mode this never attests: it reports that dual approval is required.
 * Recording is returning a record for the caller to persist; nothing is
 * written, sent, or executed here.
 */
export function attestRoeArtifact(
  policy: ApprovalPolicyConfig,
  frozen: FrozenRoeArtifact,
  ctx: EvaluateContext,
): AttestationResult {
  if (policy.mode === "dual") {
    return { status: "dual_required", approverIds: distinctApprovers(ctx.humanApproverIds), required: 2, effects: NO_EFFECTS };
  }
  const reasons = autoMismatchReasons(policy, frozen, ctx);
  if (reasons.length > 0) return { status: "mismatch", reasons, effects: NO_EFFECTS };
  return {
    status: "passing",
    attestation: {
      artifactId: frozen.artifactId,
      configHash: frozen.configHash,
      status: "passing",
      mode: "auto",
      recordedAt: new Date(nowMs(ctx.now)).toISOString(),
      effects: NO_EFFECTS,
    },
    effects: NO_EFFECTS,
  };
}

/**
 * Approve a standalone RoE artifact under the configured policy.
 *
 * - `dual` (default): approval only from two distinct human approvers,
 *   preserving the existing separation-of-duties behaviour.
 * - `auto`: independently re-derives and re-checks the frozen configuration
 *   (it does not trust a previously supplied attestation), then auto-approves
 *   only that artifact. Any changed draft or active hold is a `mismatch`.
 *
 * Approval here approves the RoE artifact record only. It does not authorize
 * or launch any mission.
 */
export function approveRoeArtifact(
  policy: ApprovalPolicyConfig,
  frozen: FrozenRoeArtifact,
  ctx: EvaluateContext,
): ApprovalDecision {
  if (policy.mode === "dual") {
    const approverIds = distinctApprovers(ctx.humanApproverIds);
    if (approverIds.length >= 2) {
      return { status: "dual_approved", approverIds, required: 2, effects: NO_EFFECTS };
    }
    return { status: "dual_required", approverIds, required: 2, effects: NO_EFFECTS };
  }
  const attested = attestRoeArtifact(policy, frozen, ctx);
  if (attested.status !== "passing") {
    return attested.status === "mismatch"
      ? { status: "mismatch", reasons: attested.reasons, effects: NO_EFFECTS }
      : { status: "dual_required", approverIds: [], required: 2, effects: NO_EFFECTS };
  }
  return {
    status: "auto_approved",
    attestation: attested.attestation,
    approvedBy: "approval-policy:auto",
    effects: NO_EFFECTS,
  };
}
