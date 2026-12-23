import { describe, expect, it } from "vitest";
import { decideFinish, parseLifecyclePolicy } from "../src/lifecycle-policy";

describe("lifecycle policy", () => {
  it("defaults to auto completion with both conditions and target-aware resolution", () => {
    const policy = parseLifecyclePolicy({});
    expect(policy).toMatchObject({ completionMode: "auto", failOnObserveError: true, teardownOnFinish: true });
    expect(policy.modelResolution).toBeUndefined();
    expect(parseLifecyclePolicy({ AIDVERSARY_MODEL_RESOLUTION: "invalid" }).modelResolution).toBeUndefined();
    expect([...policy.conditions].sort()).toEqual(["findings_settled", "observe_ok"]);
  });

  it("reads overrides and ignores unknown conditions", () => {
    const policy = parseLifecyclePolicy({
      AIDVERSARY_COMPLETION_MODE: "Manual",
      AIDVERSARY_COMPLETION_CONDITIONS: "observe_ok, bogus",
      AIDVERSARY_FAIL_ON_OBSERVE_ERROR: "false",
      AIDVERSARY_TEARDOWN_ON_FINISH: "0",
      AIDVERSARY_MODEL_RESOLUTION: "STRICT",
    });
    expect(policy.completionMode).toBe("manual");
    expect([...policy.conditions]).toEqual(["observe_ok"]);
    expect(policy.failOnObserveError).toBe(false);
    expect(policy.teardownOnFinish).toBe(false);
    expect(policy.modelResolution).toBe("strict");
  });

  it("completes when every configured condition holds", () => {
    const policy = parseLifecyclePolicy({});
    expect(decideFinish(policy, { ok: true }, { openFindings: 0 })).toMatchObject({ action: "complete" });
    expect(decideFinish(policy, { ok: true }, { openFindings: 2 })).toMatchObject({ action: "hold", reason: "findings_unsettled" });
    const relaxed = parseLifecyclePolicy({ AIDVERSARY_COMPLETION_CONDITIONS: "observe_ok" });
    expect(decideFinish(relaxed, { ok: true }, { openFindings: 2 })).toMatchObject({ action: "complete" });
  });

  it("fails errored passes, but never on revoke or pause", () => {
    const policy = parseLifecyclePolicy({});
    expect(decideFinish(policy, { ok: false, reason: "assess_claim_failed" }, { openFindings: 0 })).toMatchObject({ action: "fail" });
    expect(decideFinish(policy, { ok: false, reason: "revoked" }, { openFindings: 0 })).toMatchObject({ action: "hold" });
    expect(decideFinish(policy, { ok: false, reason: "not_running" }, { openFindings: 0 })).toMatchObject({ action: "hold" });
    const lenient = parseLifecyclePolicy({ AIDVERSARY_FAIL_ON_OBSERVE_ERROR: "no" });
    expect(decideFinish(lenient, { ok: false, reason: "assess_claim_failed" }, { openFindings: 0 })).toMatchObject({ action: "hold" });
  });

  it("does nothing in manual mode", () => {
    const policy = parseLifecyclePolicy({ AIDVERSARY_COMPLETION_MODE: "manual" });
    expect(decideFinish(policy, { ok: true }, { openFindings: 0 })).toMatchObject({ action: "hold" });
  });
});
