const secretLike = /authorization|password|passwd|passphrase|secret|credential|(?:api|access|private|signing|session|ssh)key|token|cookie/;
const isText = (value) => typeof value === "string" && value.trim().length > 0;
const actorId = (value) => value.trim().toLowerCase();

function redactDetails(value) {
  if (Array.isArray(value)) return value.map(redactDetails);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key,
    secretLike.test(key.toLowerCase().replace(/[^a-z0-9]/g, "")) ? "[REDACTED]" : redactDetails(child),
  ]));
}

function decide(finding, evidence) {
  const pending = (reason) => ({ status: "pending", reason, evidenceIds: [] });
  const review = finding.review;
  if (review == null) return pending("No review submitted.");
  if (!isText(review.reviewer) || !isText(review.reason) ||
      !["accept", "reject"].includes(review.decision)) {
    return pending("Review is incomplete or invalid.");
  }

  const reviewer = actorId(review.reviewer);
  if ([finding.submittedBy, ...evidence.map((item) => item.provenance.collectedBy)]
    .some((participant) => actorId(participant) === reviewer)) {
    return pending("Review is not independent of submission and collection.");
  }

  const ids = review.evidenceIds;
  const knownIds = new Set(evidence.map((item) => item.id));
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      !ids.every((id) => knownIds.has(id))) {
    return pending("Review must cite distinct evidence IDs from this finding.");
  }

  return {
    status: review.decision === "accept" ? "accepted" : "rejected",
    reviewer: review.reviewer.trim(),
    reason: review.reason,
    evidenceIds: [...ids],
  };
}

export function reviewFindings(findings) {
  if (!Array.isArray(findings)) throw new TypeError("Expected an array of synthetic findings.");
  const findingIds = new Set();
  return findings.map((finding) => {
    if (!isText(finding?.id) || findingIds.has(finding.id) ||
        !isText(finding.submittedBy) || !isText(finding.claim) || !Array.isArray(finding.evidence)) {
      throw new TypeError("A finding needs a unique ID, submitter, claim, and evidence array.");
    }
    findingIds.add(finding.id);
    const evidenceIds = new Set();
    const evidence = finding.evidence.map((item) => {
      const { source, collectedBy, capturedOn } = item?.provenance ?? {};
      if (!isText(item?.id) || evidenceIds.has(item.id) ||
          ![item.observation, source, collectedBy, capturedOn].every(isText)) {
        throw new TypeError("Evidence needs a unique ID, observation, and complete provenance.");
      }
      evidenceIds.add(item.id);
      return {
        id: item.id,
        observation: item.observation,
        provenance: { source, collectedBy, capturedOn },
        ...(item.details === undefined ? {} : { details: redactDetails(item.details) }),
      };
    });
    const decision = decide(finding, evidence);
    return {
      id: finding.id,
      submittedBy: finding.submittedBy,
      claim: finding.claim,
      evidence,
      decision,
      verifiedEvidenceIds: decision.status === "accepted" ? [...decision.evidenceIds] : [],
    };
  });
}

export function renderDebrief(reviewed) {
  const lines = [
    "# Synthetic tabletop debrief",
    "",
    "Verified facts below reflect recorded independent review of fixture evidence only.",
    "They do not verify the full submitted claim or any real-world event.",
  ];
  for (const { id, submittedBy, claim, evidence, decision, verifiedEvidenceIds } of reviewed) {
    const reviewer = decision.reviewer ? ` by ${decision.reviewer}` : "";
    const citations = decision.evidenceIds.length ? ` (cites ${decision.evidenceIds.join(", ")})` : "";
    lines.push("", `## ${id}`, `- Submitted claim (${submittedBy}): ${claim}`,
      `- Evidence review: ${decision.status}${reviewer}${citations}. ${decision.reason}`);
    const verified = evidence.filter((item) => verifiedEvidenceIds.includes(item.id));
    if (!verified.length) lines.push("- Verified facts: none.");
    for (const { id: evidenceId, observation, provenance } of verified) {
      const { source, collectedBy, capturedOn } = provenance;
      lines.push(`- Verified fact (${evidenceId}): ${observation} [${source}; ${collectedBy}; ${capturedOn}]`);
    }
  }
  return lines.join("\n");
}
