// Standalone demo: build first (`pnpm --filter @aidversary/approval-policy build`),
// then `node demo/demo.mjs`. Pure data in, decisions out; nothing is executed.
import { approveRoeArtifact, freezeRoeArtifact, parseApprovalPolicyConfig } from "../dist/index.js";

const frozenAt = new Date().toISOString();
const draft = {
  title: "Lab observe RoE",
  scopeAssets: ["juice-shop", "dvwa"],
  exclusions: ["production"],
  impactTierMax: "observe",
  killSwitchArmed: true,
};
const frozen = freezeRoeArtifact(draft, { artifactId: "roe-demo-1", frozenAt });
const now = new Date(Date.now() + 60_000).toISOString();

for (const mode of ["dual", "auto"]) {
  const policy = parseApprovalPolicyConfig({ mode });
  console.log(mode, approveRoeArtifact(policy, frozen, { now, currentDraft: draft, humanApproverIds: ["lead-a"] }));
}
console.log(
  "auto + changed draft",
  approveRoeArtifact(parseApprovalPolicyConfig({ mode: "auto" }), frozen, {
    now,
    currentDraft: { ...draft, scopeAssets: [...draft.scopeAssets, "changed-host"] },
  }),
);
console.log(
  "auto + hold",
  approveRoeArtifact(parseApprovalPolicyConfig({ mode: "auto" }), frozen, { now, hold: true }),
);
