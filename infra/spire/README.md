# Local SPIRE (optional observe path)

Compose workers still authenticate with **HMAC worker tokens**. SPIRE is the preferred local identity path for capability issuance when the server/agent are up.

## Start

```bash
infra/spire/start-local.sh
```

Configs: `server.conf`, `agent.conf` (trust domain `aidversary.local`, sockets under `/tmp/aidversary-spire`).

## Prefer SPIFFE, keep HMAC fallback

1. Start SPIRE (`start-local.sh`).
2. Run the orchestrator on the host with `OBSERVE_IDENTITY=prefer-spiffe` (compose stays `hmac` — containers do not mount SPIRE sockets by default).
3. Or use the documented compose override: `docker compose -f infra/compose/docker-compose.yml -f infra/compose/docker-compose.prefer-spiffe.yml …` (sets `OBSERVE_IDENTITY=prefer-spiffe`; still falls back to HMAC if SPIRE sockets are unreachable inside the container).
4. On mission start, `issueObserveIdentity` registers the mission, fetches a JWT-SVID, and stores it as the observe worker token. Tool calls accept JWT-SVID or HMAC via `verifyObserveToken`.
5. If SPIRE is down (or mode is `hmac`), the orchestrator mints HMAC observe tokens — no compose change required.
6. Capability tokens (`issueCapabilityFromSvid`) remain available for narrower tool grants.

## Kill path: entry delete ≠ JWT invalidate

Operators often expect “delete the SPIRE registration → worker dies immediately.” That is **not** how JWT-SVIDs work:

| Action | Effect |
| --- | --- |
| Delete SPIRE registration / entry | Stops **new** SVID minting for that SPIFFE id. An agent that already holds a JWT may keep using it until `exp`. |
| Revoke capability token `jti` | Immediate fail-closed for tool/capability verification (`verifyCapabilityToken` returns null when `jti` is in the revoked set). |
| Mission kill | Sets redis revoke flag, calls `revokeMissionSpiffe`, deletes registration when possible, clears the redis worker token, and records kill-ack. Capability `jti` revocation is the authoritative kill for in-flight tool grants. |

**Operator rule:** treat capability **`jti` kill** as the hard stop. Entry deletion is cleanup and prevents renewals; it does not retroactively invalidate a cached JWT-SVID.

## Live test

```bash
SPIRE_LIVE=1 pnpm --filter @aidversary/tool-broker exec vitest run test/spiffe.live.test.ts
```

## OpenShell pairing

OpenShell sandboxes are optional (`infra/openshell/start-local-gateway.sh`). Docker + HMAC remain the compose default runner.
