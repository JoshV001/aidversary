import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderDebrief, reviewFindings } from "./review.mjs";

const fixture = JSON.parse(readFileSync(new URL("./findings.json", import.meta.url), "utf8"));

test("independent acceptance verifies only cited evidence and retains its provenance", () => {
  const [accepted] = reviewFindings(fixture);
  assert.equal(accepted.claim, fixture[0].claim);
  assert.equal(accepted.submittedBy, "submitter-lee");
  assert.equal(accepted.decision.status, "accepted");
  assert.equal(accepted.decision.reviewer, "reviewer-sam");
  assert.deepEqual(accepted.evidence.map(({ id }) => id), ["E-01", "E-02"]);
  assert.deepEqual(accepted.verifiedEvidenceIds, ["E-01"]);
  assert.deepEqual(accepted.evidence[0].provenance, {
    source: "Synthetic facilitator log, entry 4",
    collectedBy: "observer-mika",
    capturedOn: "2026-01-15",
  });
});

test("rejection preserves rationale and citations without verifying evidence; missing review stays pending", () => {
  const [, rejected, pending] = reviewFindings(fixture);
  assert.deepEqual(rejected.decision, {
    status: "rejected",
    reviewer: "reviewer-sam",
    reason: "The cited worksheet does not establish approval.",
    evidenceIds: ["E-03"],
  });
  assert.equal(pending.decision.status, "pending");
  assert.deepEqual(rejected.verifiedEvidenceIds, []);
  assert.deepEqual(pending.verifiedEvidenceIds, []);
});

test("submitters and evidence collectors cannot review their own finding", () => {
  for (const reviewer of [" SUBMITTER-LEE ", "Observer-Mika"]) {
    const finding = structuredClone(fixture[0]);
    finding.review.reviewer = reviewer;
    const [reviewed] = reviewFindings([finding]);
    assert.equal(reviewed.decision.status, "pending");
    assert.match(reviewed.decision.reason, /not independent/);
    assert.deepEqual(reviewed.verifiedEvidenceIds, []);
  }
});

test("an acceptance without a reason or with missing, foreign, or duplicate citations stays pending", () => {
  const valid = fixture[0].review;
  for (const review of [
    { ...valid, reason: " " },
    { ...valid, evidenceIds: [] },
    { ...valid, evidenceIds: ["E-01", "E-03"] },
    { ...valid, evidenceIds: ["E-01", "E-01"] },
  ]) {
    const [reviewed] = reviewFindings([{ ...fixture[0], review }, fixture[1]]);
    assert.equal(reviewed.decision.status, "pending");
    assert.deepEqual(reviewed.verifiedEvidenceIds, []);
  }
});

test("invalid provenance and ambiguous evidence IDs fail closed", () => {
  const incomplete = structuredClone(fixture[0]);
  delete incomplete.evidence[0].provenance.capturedOn;
  assert.throws(() => reviewFindings([incomplete]), /complete provenance/);

  const duplicate = structuredClone(fixture[0]);
  duplicate.evidence[1].id = duplicate.evidence[0].id;
  assert.throws(() => reviewFindings([duplicate]), /unique ID/);
  assert.throws(() => reviewFindings([fixture[0], fixture[0]]), /unique ID/);
});

test("secret-like field values are masked recursively without mutating synthetic input", () => {
  const finding = structuredClone(fixture[0]);
  const rawDetails = finding.evidence[0].details;
  rawDetails["Client-Secret"] = { note: "SYNTHETIC_CLIENT_DO_NOT_SHARE" };
  rawDetails.refreshToken = ["SYNTHETIC_TOKEN_DO_NOT_SHARE"];
  rawDetails["Set-Cookie"] = "SYNTHETIC_COOKIE_DO_NOT_SHARE";
  rawDetails.PrivateKey = "SYNTHETIC_PRIVATE_KEY_DO_NOT_SHARE";
  const before = structuredClone(finding);
  const reviewed = reviewFindings([finding]);
  assert.deepEqual(reviewed[0].evidence[0].details, {
    exercisePhase: "notification",
    note: { format: "paper transcript", api_key: "[REDACTED]" },
    attachments: [{ label: "line 4", Authorization: "[REDACTED]" }],
    "Client-Secret": "[REDACTED]",
    refreshToken: "[REDACTED]",
    "Set-Cookie": "[REDACTED]",
    PrivateKey: "[REDACTED]",
  });
  assert.deepEqual(finding, before);
  assert.doesNotMatch(JSON.stringify(reviewed), /DO_NOT_SHARE/);
  assert.doesNotMatch(renderDebrief(reviewed), /DO_NOT_SHARE|api_key|Authorization/);
});

test("debrief labels claims, decisions, and the sole verified fact separately", () => {
  const output = renderDebrief(reviewFindings(fixture));
  assert.match(output, /Submitted claim \(submitter-lee\): Both teams acknowledged/);
  assert.match(output, /Evidence review: accepted by reviewer-sam \(cites E-01\)/);
  assert.match(output, /Verified fact \(E-01\): The exercise log contains one acknowledgement.*\[Synthetic facilitator log, entry 4; observer-mika; 2026-01-15\]/);
  assert.match(output, /Evidence review: rejected by reviewer-sam \(cites E-03\).*?\n- Verified facts: none\./);
  assert.match(output, /Evidence review: pending\. No review submitted\.\n- Verified facts: none\./);
  assert.equal(output.match(/^- Verified fact \(/gm)?.length, 1);
  assert.doesNotMatch(output, /E-02|E-04/);
});
