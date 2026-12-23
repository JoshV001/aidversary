# Offline tabletop evidence review
This standalone example reads only the checked-in, synthetic `findings.json`. It has no dependencies beyond Node.js, does not contact any service, and does not use the AIdversary stack or its test harness.

From the repository root:

```sh
node examples/tabletop-review/demo.mjs
node examples/tabletop-review/demo.mjs --json
node --test examples/tabletop-review/review.test.mjs
```

The default output is a short debrief; `--json` shows the redacted review records, including unverified candidate evidence. Each candidate has an observation, an evidence ID, a source label, a collector, and a capture date. Source labels describe fictional artifacts; the example does not open or authenticate them.

- A review is applied only if it includes a reason, cites evidence from the same finding, and comes from someone other than the submitter or any evidence collector for that finding.
- Accepting evidence promotes only the cited observations to verified facts **within the tabletop**. In the first record, one logged acknowledgement is verified, not the claim that both teams acknowledged the notice.
- Rejection records the reviewer’s decision and reason without establishing that the claim is false. Missing or invalid reviews stay pending; neither outcome promotes any observations.
- The JSON view masks values of secret-like keys in evidence `details`, including nested objects and arrays. The debrief omits `details` entirely. Redaction is key-based; it does not inspect free text for secrets. All fixture text and secret-shaped values are synthetic.
