import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  approveRoeArtifact,
  approvalPolicyFromEnv,
  attestRoeArtifact,
  freezeRoeArtifact,
  normalizeRoeConfig,
  parseApprovalPolicyConfig,
  type RoeConfigInput,
} from "../src/index";

const FROZEN_AT = "2026-12-08T12:00:00.000Z";
const NOW = "2026-12-08T12:05:00.000Z";

const draft: RoeConfigInput = {
  title: "Lab observe RoE",
  scopeAssets: ["juice-shop", "dvwa"],
  exclusions: ["production"],
  impactTierMax: "observe",
  killSwitchArmed: true,
  approvers: ["lead-b", "lead-a"],
};

function frozen(overrides: Partial<RoeConfigInput> = {}) {
  return freezeRoeArtifact({ ...draft, ...overrides }, { artifactId: "roe-1", frozenAt: FROZEN_AT });
}

const auto = parseApprovalPolicyConfig({ mode: "auto" });
const dual = parseApprovalPolicyConfig(undefined);

describe("configuration", () => {
  it("defaults to dual when config or env is absent, and fails closed on unknown modes", () => {
    expect(dual.mode).toBe("dual");
    expect(parseApprovalPolicyConfig({}).mode).toBe("dual");
    expect(approvalPolicyFromEnv({}).mode).toBe("dual");
    expect(approvalPolicyFromEnv({ APPROVAL_POLICY_MODE: "auto" }).mode).toBe("auto");
    expect(() => parseApprovalPolicyConfig({ mode: "sometimes" })).toThrow(/dual.*auto/);
    expect(() => approvalPolicyFromEnv({ APPROVAL_POLICY_MODE: "yolo" })).toThrow();
  });
});

describe("normalization and freezing", () => {
  it("normalizes lists deterministically regardless of input order and duplication", () => {
    const a = normalizeRoeConfig({ ...draft, scopeAssets: [" dvwa ", "juice-shop", "dvwa"] });
    const b = normalizeRoeConfig(draft);
    expect(a).toEqual(b);
    expect(frozen({ scopeAssets: ["dvwa", "juice-shop", "juice-shop"] }).configHash).toBe(frozen().configHash);
  });

  it("rejects empty scope and unknown impact tiers", () => {
    expect(() => normalizeRoeConfig({ ...draft, scopeAssets: [" "] })).toThrow(/scopeAssets/);
    expect(() => normalizeRoeConfig({ ...draft, impactTierMax: "unbounded" as never })).toThrow(/impactTierMax/);
  });
});

describe("dual mode (existing default)", () => {
  it("never auto-approves and requires two distinct human approvers", () => {
    expect(approveRoeArtifact(dual, frozen(), { now: NOW })).toMatchObject({ status: "dual_required", required: 2 });
    expect(approveRoeArtifact(dual, frozen(), { now: NOW, humanApproverIds: ["lead-a", "lead-a"] })).toMatchObject({
      status: "dual_required",
      approverIds: ["lead-a"],
    });
    expect(approveRoeArtifact(dual, frozen(), { now: NOW, humanApproverIds: ["lead-a", "lead-b"] })).toMatchObject({
      status: "dual_approved",
      approverIds: ["lead-a", "lead-b"],
    });
    expect(attestRoeArtifact(dual, frozen(), { now: NOW }).status).toBe("dual_required");
  });
});

describe("auto mode", () => {
  it("records a passing attestation and independently auto-approves a fresh frozen artifact", () => {
    const attested = attestRoeArtifact(auto, frozen(), { now: NOW, currentDraft: draft });
    expect(attested.status).toBe("passing");
    if (attested.status === "passing") {
      expect(attested.attestation).toMatchObject({ artifactId: "roe-1", status: "passing", mode: "auto" });
      expect(attested.attestation.configHash).toBe(frozen().configHash);
    }
    const approved = approveRoeArtifact(auto, frozen(), { now: NOW, currentDraft: draft });
    expect(approved.status).toBe("auto_approved");
    if (approved.status === "auto_approved") {
      expect(approved.approvedBy).toBe("approval-policy:auto");
      expect(approved.attestation.configHash).toBe(frozen().configHash);
    }
  });

  it("does not trust a tampered frozen hash even if presented as attested", () => {
    const tampered = { ...frozen(), normalized: { ...frozen().normalized, scopeAssets: ["evil-host"] } };
    expect(approveRoeArtifact(auto, tampered, { now: NOW }).status).toBe("mismatch");
    expect(attestRoeArtifact(auto, tampered, { now: NOW }).status).toBe("mismatch");
  });

  it("returns mismatch on any changed draft", () => {
    const changed = { ...draft, scopeAssets: [...draft.scopeAssets, "new-host"] };
    const result = approveRoeArtifact(auto, frozen(), { now: NOW, currentDraft: changed });
    expect(result.status).toBe("mismatch");
    if (result.status === "mismatch") expect(result.reasons).toContain("draft_changed_since_freeze");
    expect(attestRoeArtifact(auto, frozen(), { now: NOW, currentDraft: changed }).status).toBe("mismatch");
  });

  it("returns mismatch on hold, in both boolean and object forms", () => {
    for (const hold of [true, { active: true, reason: "legal review" }] as const) {
      const result = approveRoeArtifact(auto, frozen(), { now: NOW, hold });
      expect(result.status).toBe("mismatch");
      if (result.status === "mismatch") expect(result.reasons).toContain("hold_active");
    }
    expect(approveRoeArtifact(auto, frozen(), { now: NOW, hold: { active: false } }).status).toBe("auto_approved");
  });

  it("returns mismatch for stale, future, or replayed artifacts, and for non-RoE kinds", () => {
    expect(approveRoeArtifact(auto, frozen(), { now: "2026-12-08T13:00:00.000Z" }).status).toBe("mismatch");
    expect(approveRoeArtifact(auto, frozen(), { now: "2026-12-08T11:00:00.000Z" }).status).toBe("mismatch");
    expect(
      approveRoeArtifact(auto, frozen(), { now: NOW, seenConfigHashes: [frozen().configHash] }).status,
    ).toBe("mismatch");
    expect(approveRoeArtifact(auto, frozen(), { now: NOW, seenArtifactIds: ["roe-1"] }).status).toBe("mismatch");
    const notRoe = { ...frozen(), kind: "mission" as never };
    expect(approveRoeArtifact(auto, notRoe, { now: NOW }).status).toBe("mismatch");
  });

  it("honours a configured freshness window", () => {
    const lenient = parseApprovalPolicyConfig({ mode: "auto", auto: { maxArtifactAgeMs: 2 * 60 * 60 * 1000 } });
    expect(approveRoeArtifact(lenient, frozen(), { now: "2026-12-08T13:00:00.000Z" }).status).toBe("auto_approved");
  });
});

describe("non-executing boundary", () => {
  it("every decision explicitly grants no network, mission, or tool effects", () => {
    const decisions = [
      approveRoeArtifact(auto, frozen(), { now: NOW }),
      approveRoeArtifact(auto, frozen(), { now: NOW, hold: true }),
      approveRoeArtifact(dual, frozen(), { now: NOW, humanApproverIds: ["a", "b"] }),
    ];
    for (const decision of decisions) {
      expect(decision.effects).toEqual({
        grantsNetworkAccess: false,
        changesFirewallOrRouter: false,
        authorizesMission: false,
        launchesMission: false,
        makesToolCalls: false,
      });
    }
  });

  it("source contains no network, process, filesystem, timer, or poller machinery", () => {
    const source = readFileSync(join(__dirname, "..", "src", "index.ts"), "utf8");
    // Strip comments so the safety-boundary documentation cannot self-match.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const forbidden of [
      "fetch(",
      "node:http",
      "node:https",
      "node:net",
      "node:fs",
      "child_process",
      "setInterval",
      "setTimeout",
      "/healthz",
      "healthz",
      "iptables",
      "nftables",
    ]) {
      expect(code.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
    expect(code).not.toMatch(/from\s+["']@aidversary\/(api|orchestrator|tool-broker)/);
  });
});
