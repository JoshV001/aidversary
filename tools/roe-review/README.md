# Offline tabletop rules-of-engagement review

This is a standalone Node.js tool for a **human-led tabletop**. It reads local
JSON and returns a decision about the record. It does not grant network access,
launch actions, or connect to AIdversary services. No installation is required.

From the repository root, try the fictional record with the synthetic frozen
policy (replace `auto` with `dual` to see the same draft routed to human review):

```sh
node tools/roe-review/cli.mjs review \
  tools/roe-review/fixtures/synthetic-tabletop.json \
  tools/roe-review/fixtures/synthetic-auto-policy.json \
  --at 2030-05-02T15:00:00Z
node --test tools/roe-review/review.test.mjs
```

Omit `--at` to use the current clock. An explicit `--at` is useful for reviewing
fixtures or inspecting a historical snapshot; the output includes the evaluated
time. `review` exits `0` only for `approved`, `1` for any other decision
(including invalid record or policy), and `2` for usage, file, or JSON parse
errors.

## Record and policy

Use the synthetic record as the v1 template. `scope` and `exclusions` must each
list explicit discussion topics with distinct, non-overlapping IDs. People
carry stable IDs and display names; `approver.id` must differ from `owner.id`.
The named stop authority's `procedure` tells humans how to pause the exercise.
Timestamps use UTC with seconds and optional three-digit milliseconds. A record
can be approved only from the inclusive start until the earlier of the
exclusive window end and expiry.

Supply the policy separately from the draft:

- `{"mode":"dual"}` requires an independent human decision. Set `approval.state`
  to `approved` and record `approvedBy` (the designated approver ID),
  `approvedAt`, and the reviewed `configurationDigest`. The decision must
  already be effective and the digest must still match. This same independent
  review can resolve a changed draft under `auto`.
- `{"mode":"auto","frozenDigest":"sha256:..."}` can auto-approve a valid, current
  draft only when its configuration matches the supplied frozen digest. A
  changed configuration or any recorded hold routes to human review. A
  `rejected` record never becomes approved in either mode.

Use `approval.holds: []` for no holds; otherwise list the reason for each hold.
Keep the frozen policy independently of the editable draft. `fingerprint`
prints the digest of a valid record without approving it or writing a policy:

```sh
node tools/roe-review/cli.mjs fingerprint tools/roe-review/fixtures/synthetic-tabletop.json
```

The digest covers the exercise identity, mode, version, scope, exclusions,
roles, stop procedure, window, and expiry. It ignores JSON field order, topic
ordering, surrounding text whitespace, Unicode canonical equivalents, and
equivalent UTC precision. Approval state and holds are evaluated separately,
not hashed as configuration. The digest checks consistency with the trusted
input, not who made or signed a decision. This tool does not authenticate
identities, judge whether descriptions overlap in meaning, or track state
transitions across files.
