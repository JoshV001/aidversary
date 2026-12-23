# @aidversary/approval-policy

Configuration-driven approval policy for **standalone Rules-of-Engagement (RoE)
artifacts**. Pure TypeScript, unit-tested, non-executing: it returns data
records and decisions only.

## Modes

| Mode | Behaviour |
| --- | --- |
| `dual` (default, existing behaviour) | No auto-approval. Approval requires two distinct human approver ids. `attestRoeArtifact` reports `dual_required`. |
| `auto` | May record a passing attestation and independently auto-approve a **fresh standalone RoE artifact** from its normalized frozen configuration. |

Configuration: `parseApprovalPolicyConfig({ mode, auto: { maxArtifactAgeMs, clockSkewMs } })`
or env via `approvalPolicyFromEnv` (`APPROVAL_POLICY_MODE`,
`APPROVAL_POLICY_AUTO_MAX_AGE_MS`). Missing config defaults to `dual`; unknown
modes throw (fail closed).

## Auto-mode guarantees

`approveRoeArtifact` in `auto` mode re-derives the canonical hash from the
frozen normalized configuration on every call — it does not trust a supplied
attestation — and returns `{ status: "mismatch", reasons }` when:

- the current draft normalizes to a different hash (`draft_changed_since_freeze`),
- a hold is active (`hold_active`, boolean or `{ active: true }`),
- the frozen config was tampered with or is not normalized,
- the artifact is stale, frozen in the future, replayed (seen hash/artifact id),
  or is not `kind: "roe-standalone"`.

Every decision carries `effects` with all flags `false`: this package grants
no network access, changes no firewall/router rules, authorizes or launches
no mission, makes no tool calls, creates no separate gate bypass, and reuses
no health poller (freshness uses only `frozenAt` plus the caller-supplied
`now`). A source-scan unit test enforces the absence of network/process/
filesystem/timer/poller machinery.

## Demo

```bash
pnpm --filter @aidversary/approval-policy build
pnpm --filter @aidversary/approval-policy demo
```
