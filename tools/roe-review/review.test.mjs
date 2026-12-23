import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fingerprintRecord, reviewRecord } from "./review.mjs";

const fixture = (name) => new URL(`fixtures/synthetic-${name}.json`, import.meta.url);
const readFixture = (name) => JSON.parse(readFileSync(fixture(name), "utf8"));
const auto = readFixture("auto-policy");
const dual = readFixture("dual-policy");
const at = "2030-05-02T15:00:00Z";
const draft = () => readFixture("tabletop");

function independentlyApproved(record = draft()) {
  record.approval = {
    state: "approved",
    holds: [],
    approvedBy: record.approver.id,
    approvedAt: "2030-05-01T14:00:00Z",
    configurationDigest: fingerprintRecord(record).configurationDigest,
  };
  return record;
}

test("the two configured modes make different decisions on the same draft", () => {
  const record = draft();
  assert.equal(fingerprintRecord(record).configurationDigest, auto.frozenDigest);
  const automatic = reviewRecord(record, auto, at);
  assert.equal(automatic.status, "approved");
  assert.equal(automatic.approvalSource, "frozen-attestation");
  const pending = reviewRecord(record, dual, at);
  assert.equal(pending.status, "human-review");
  assert.equal(pending.reason, "dual-approval-required");
  assert.deepEqual(record, draft());
});

test("dual approval is bound to the independent approver, time, and exact configuration", () => {
  const record = independentlyApproved();
  const result = reviewRecord(record, dual, at);
  assert.equal(result.status, "approved");
  assert.equal(result.approvalSource, "independent-approver");
  record.approval.approvedAt = "2030-05-02T15:01:00Z";
  assert.equal(reviewRecord(record, dual, at).reason, "approval-not-yet-effective");
  record.approval.approvedBy = record.owner.id;
  assert.equal(reviewRecord(record, dual, at).status, "invalid");

  const changed = independentlyApproved();
  changed.scope[0].description = "Discuss a revised synthetic role card.";
  assert.equal(reviewRecord(changed, dual, at).reason, "changed-configuration");
  independentlyApproved(changed);
  assert.equal(reviewRecord(changed, dual, at).approvalSource, "independent-approver");
  assert.equal(reviewRecord(changed, auto, at).approvalSource, "independent-approver");
});

test("normalization tolerates key/list order, equivalent UTC precision, and harmless text differences", () => {
  const equivalent = Object.fromEntries(Object.entries(draft()).reverse());
  equivalent.scope.reverse();
  equivalent.exclusions.reverse();
  equivalent.owner = { name: ` ${equivalent.owner.name}\n`, id: equivalent.owner.id };
  equivalent.window.startsAt = "2030-05-02T14:00:00.000Z";
  assert.equal(reviewRecord(equivalent, auto, at).approvalSource, "frozen-attestation");
  equivalent.stopAuthority.name = "Café Observer";
  const digest = fingerprintRecord(equivalent).configurationDigest;
  equivalent.stopAuthority.name = "Cafe\u0301 Observer";
  assert.equal(fingerprintRecord(equivalent).configurationDigest, digest);
});

test("a material change to any frozen section routes a draft to human review", () => {
  const changes = [
    (record) => { record.exerciseId = "different-tabletop"; },
    (record) => { record.scope[0].description = "Discuss revised fictional responsibilities."; },
    (record) => { record.exclusions.pop(); },
    (record) => { record.owner.id = "different-owner"; },
    (record) => { record.approver.id = "different-approver"; },
    (record) => { record.stopAuthority.procedure = "Raise a paper stop card."; },
    (record) => { record.window.endsAt = "2030-05-02T16:30:00Z"; },
    (record) => { record.expiresAt = "2030-05-02T15:40:00Z"; },
  ];
  for (const change of changes) {
    const record = draft();
    change(record);
    const result = reviewRecord(record, auto, at);
    assert.equal(result.status, "human-review");
    assert.equal(result.reason, "changed-configuration");
    assert.notEqual(result.configurationDigest, auto.frozenDigest);
  }
});

test("holds and rejection cannot be bypassed by a matching frozen or human attestation", () => {
  const record = draft();
  record.approval.holds.push("Wait for the synthetic observer.");
  assert.equal(reviewRecord(record, auto, at).reason, "hold");
  const approved = independentlyApproved();
  approved.approval.holds.push("Facilitator paused the discussion.");
  for (const policy of [dual, auto]) {
    assert.equal(reviewRecord(approved, policy, at).reason, "hold");
    record.approval.state = "rejected";
    assert.equal(reviewRecord(record, policy, at).status, "rejected");
  }
  record.approval.holds = [];
  assert.equal(fingerprintRecord(record).configurationDigest, auto.frozenDigest);
  assert.equal(reviewRecord(record, auto, at).status, "rejected");
});

test("approval is limited to the inclusive start and earlier exclusive end or expiry", () => {
  const record = draft();
  assert.equal(reviewRecord(record, auto, "2030-05-02T13:59:59.999Z").status, "window-not-open");
  assert.equal(reviewRecord(record, auto, "2030-05-02T14:00:00Z").status, "approved");
  assert.equal(reviewRecord(record, auto, "2030-05-02T15:44:59.999Z").status, "approved");
  assert.equal(reviewRecord(record, auto, "2030-05-02T15:45:00Z").status, "expired");
  record.expiresAt = "2030-05-02T17:00:00Z";
  assert.equal(reviewRecord(independentlyApproved(record), dual, "2030-05-02T16:00:00Z").status, "window-ended");
  assert.equal(reviewRecord(record, dual, "2030-05-02T17:00:00Z").status, "expired");
});

test("malformed scope, roles, dates, stop procedure, and execution fields are invalid", () => {
  const record = draft();
  record.scope.push(record.scope[0]);
  record.exclusions.push(record.scope[0]);
  record.owner.id = record.approver.id;
  record.window.endsAt = "2030-02-30T15:00:00Z";
  record.expiresAt = record.window.startsAt;
  record.stopAuthority.procedure = " ";
  record.command = "unused synthetic text";
  const invalid = reviewRecord(record, auto, at);
  assert.equal(invalid.status, "invalid");
  assert.deepEqual(new Set(invalid.issues.map(({ path }) => path)), new Set([
    "record", "scope[2].id", "exclusions", "approver.id", "window.endsAt", "expiresAt", "stopAuthority.procedure",
  ]));
  assert.equal(fingerprintRecord(record).configurationDigest, undefined);
  assert.equal(reviewRecord(null, auto, at).status, "invalid");
  const empty = draft();
  empty.scope = [];
  empty.exclusions = [];
  assert.deepEqual(reviewRecord(empty, auto, at).issues.map(({ path }) => path), ["scope", "exclusions"]);
});

test("auto requires a separate well-formed policy and explicit hold state", () => {
  for (const policy of [undefined, { mode: "auto" }, { mode: "auto", frozenDigest: `${auto.frozenDigest}\n` },
    { mode: "dual", frozenDigest: auto.frozenDigest }, { mode: "unknown" }]) {
    assert.equal(reviewRecord(draft(), policy, at).status, "invalid");
  }
  assert.equal(reviewRecord(draft(), auto, "2030-05-02T15:00:00+00:00").status, "invalid");
  const record = draft();
  delete record.approval.holds;
  assert.equal(reviewRecord(record, auto, at).status, "invalid");
});

test("CLI reads only local inputs and distinguishes approval, review, and input errors", () => {
  const cli = fileURLToPath(new URL("cli.mjs", import.meta.url));
  const record = fileURLToPath(fixture("tabletop"));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  const frozen = run("fingerprint", record);
  assert.equal(frozen.status, 0, frozen.stderr);
  assert.equal(JSON.parse(frozen.stdout).configurationDigest, auto.frozenDigest);
  const approved = run("review", record, fileURLToPath(fixture("auto-policy")), "--at", at);
  assert.equal(approved.status, 0, approved.stderr);
  assert.equal(JSON.parse(approved.stdout).status, "approved");
  const pending = run("review", record, fileURLToPath(fixture("dual-policy")), "--at", at);
  assert.equal(pending.status, 1, pending.stderr);
  assert.equal(JSON.parse(pending.stdout).status, "human-review");
  assert.equal(run("review", record).status, 2);
  assert.match(run("review", record, cli).stderr, /policy is not valid JSON/);
});
