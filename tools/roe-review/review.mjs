import { createHash } from "node:crypto";

const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const utcPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;

function utcTime(value) {
  if (typeof value !== "string" || !utcPattern.test(value)) return undefined;
  const ms = Date.parse(value);
  const canonical = value.length === 20 ? `${value.slice(0, -1)}.000Z` : value;
  // Date.parse can roll a nonexistent calendar day into the next month.
  return Number.isFinite(ms) && new Date(ms).toISOString() === canonical ? ms : undefined;
}

function checks(issue) {
  function shape(value, path, fields) {
    if (value === null || typeof value !== "object" ||
        ![null, Object.prototype].includes(Object.getPrototypeOf(value))) {
      issue(path, "must be an object");
      return false;
    }
    for (const key of Object.keys(value)) {
      if (!fields.includes(key)) issue(path, `unknown field: ${key}`);
    }
    return true;
  }

  function text(value, path) {
    if (typeof value !== "string" || value.trim() === "") issue(path, "must be nonblank text");
    else return value.trim().normalize("NFC");
  }

  function id(value, path) {
    if (typeof value === "string" && value === value.trim() && idPattern.test(value)) return value;
    issue(path, "must be a lowercase identifier with hyphens between words");
  }

  function timestamp(value, path) {
    const time = utcTime(value);
    if (time === undefined) issue(path, "must be a real UTC timestamp (YYYY-MM-DDTHH:mm:ss[.sss]Z)");
    return time;
  }

  function digest(value, path) {
    if (typeof value !== "string" || value.length !== 71 || !digestPattern.test(value)) {
      issue(path, "must be sha256: followed by 64 lowercase hexadecimal digits");
    }
  }

  return { shape, text, id, timestamp, digest };
}

function inspectRecord(record) {
  const issues = [];
  const issue = (path, message) => issues.push({ path, message });
  const { shape, text, id, timestamp, digest } = checks(issue);

  function topics(value, path) {
    const seen = new Map();
    if (!Array.isArray(value) || value.length === 0) {
      issue(path, "must list at least one explicit topic");
      return seen;
    }
    for (const [index, topic] of value.entries()) {
      const item = `${path}[${index}]`;
      if (!shape(topic, item, ["id", "description"])) continue;
      const topicId = id(topic.id, `${item}.id`);
      const description = text(topic.description, `${item}.description`);
      if (topicId === undefined) continue;
      if (seen.has(topicId)) issue(`${item}.id`, "duplicates another topic in this list");
      seen.set(topicId, { id: topicId, description });
    }
    return seen;
  }

  function person(value, path, extra = []) {
    if (!shape(value, path, ["id", "name", ...extra])) return;
    return { id: id(value.id, `${path}.id`), name: text(value.name, `${path}.name`) };
  }

  if (!shape(record, "record", [
    "schemaVersion", "mode", "exerciseId", "scope", "exclusions", "owner",
    "approver", "window", "expiresAt", "stopAuthority", "approval",
  ])) return { issues };
  if (record.schemaVersion !== 1) issue("schemaVersion", "must be 1");
  if (record.mode !== "human-led-tabletop") issue("mode", "must be human-led-tabletop");
  const exerciseId = id(record.exerciseId, "exerciseId");

  const scope = topics(record.scope, "scope");
  const exclusions = topics(record.exclusions, "exclusions");
  for (const topic of exclusions.keys()) {
    if (scope.has(topic)) issue("exclusions", `topic is also in scope: ${topic}`);
  }

  const owner = person(record.owner, "owner");
  const approver = person(record.approver, "approver");
  if (owner?.id !== undefined && owner.id === approver?.id) issue("approver.id", "must differ from owner.id");
  const stopAuthority = person(record.stopAuthority, "stopAuthority", ["procedure"]);
  if (stopAuthority) stopAuthority.procedure = text(record.stopAuthority.procedure, "stopAuthority.procedure");

  let start, end;
  if (shape(record.window, "window", ["startsAt", "endsAt"])) {
    start = timestamp(record.window.startsAt, "window.startsAt");
    end = timestamp(record.window.endsAt, "window.endsAt");
    if (end <= start) issue("window.endsAt", "must be after window.startsAt");
  }
  const expiry = timestamp(record.expiresAt, "expiresAt");
  if (expiry <= start) issue("expiresAt", "must be after window.startsAt");

  const approval = record.approval;
  const humanFields = approval?.state === "approved" ? ["approvedBy", "approvedAt", "configurationDigest"] : [];
  let approvedAt;
  if (shape(approval, "approval", ["state", "holds", ...humanFields])) {
    if (!["draft", "approved", "rejected"].includes(approval.state)) {
      issue("approval.state", "must be draft, approved, or rejected");
    }
    if (!Array.isArray(approval.holds)) issue("approval.holds", "must be a list (empty when there are no holds)");
    else for (const [index, hold] of approval.holds.entries()) text(hold, `approval.holds[${index}]`);
    if (approval.state === "approved") {
      const approvedBy = id(approval.approvedBy, "approval.approvedBy");
      if (approvedBy !== undefined && approver?.id !== undefined && approvedBy !== approver.id) {
        issue("approval.approvedBy", "must match the designated approver");
      }
      approvedAt = timestamp(approval.approvedAt, "approval.approvedAt");
      digest(approval.configurationDigest, "approval.configurationDigest");
    }
  }

  if (issues.length) return { issues };
  const byId = (topics) => [...topics.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const utc = (ms) => new Date(ms).toISOString();
  const normalized = {
    schemaVersion: record.schemaVersion, mode: record.mode, exerciseId,
    scope: byId(scope), exclusions: byId(exclusions), owner, approver, stopAuthority,
    window: { startsAt: utc(start), endsAt: utc(end) }, expiresAt: utc(expiry),
  };
  const configurationDigest = `sha256:${createHash("sha256")
    .update("aidversary-tabletop-roe/v1\0").update(JSON.stringify(normalized)).digest("hex")}`;
  return { issues, configurationDigest, start, end, expiry, approvedAt };
}

export function fingerprintRecord(record) {
  const { configurationDigest, issues } = inspectRecord(record);
  return { ...(configurationDigest && { configurationDigest }), issues };
}

/**
 * Review one JSON record against a separately supplied policy and clock.
 * The outcome is a tabletop record decision, not an access grant or action.
 */
export function reviewRecord(record, policy, evaluatedAt = new Date().toISOString()) {
  const { issues, configurationDigest, start, end, expiry, approvedAt } = inspectRecord(record);
  const { shape, timestamp, digest } = checks((path, message) => issues.push({ path, message }));
  const now = timestamp(evaluatedAt, "evaluatedAt");
  if (shape(policy, "policy", policy?.mode === "auto" ? ["mode", "frozenDigest"] : ["mode"])) {
    if (!["dual", "auto"].includes(policy.mode)) issues.push({ path: "policy.mode", message: "must be dual or auto" });
    if (policy.mode === "auto") digest(policy.frozenDigest, "policy.frozenDigest");
  }

  const result = (status, details = {}) => ({
    status, ...details, ...(now !== undefined && { evaluatedAt: new Date(now).toISOString() }),
    ...(configurationDigest && { configurationDigest }), issues,
  });
  if (issues.length) return result("invalid");

  const approval = record.approval;
  const human = (reason) => result("human-review", { reason });
  if (approval.state === "rejected") return result("rejected");
  if (approval.holds.length) return human("hold");
  if (approval.state === "approved" && approval.configurationDigest !== configurationDigest) {
    return human("changed-configuration");
  }
  if (approval.state === "draft" && policy.mode === "auto" && policy.frozenDigest !== configurationDigest) {
    return human("changed-configuration");
  }
  if (now >= expiry) return result("expired");
  if (now >= end) return result("window-ended");
  if (now < start) return result("window-not-open");

  if (approval.state === "approved") {
    if (now < approvedAt) return human("approval-not-yet-effective");
    return result("approved", { approvalSource: "independent-approver" });
  }
  if (policy.mode === "dual") return human("dual-approval-required");
  return result("approved", { approvalSource: "frozen-attestation" });
}
