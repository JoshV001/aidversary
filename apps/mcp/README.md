# AIdversary platform MCP server

First-party **Model Context Protocol** server that proxies to the local control-plane API (`/v1`) with the same OIDC bearer token, org header, RBAC, and SoD as the console.

## Run locally

1. Start the stack (API + dev issuer) as in the repo README.
2. Sign in as Lead (or another role) and copy the access token from the browser session, **or** obtain one via the issuer token endpoint after a PKCE code exchange.
3. Start the MCP process over stdio:

```bash
export AIDVERSARY_API_URL=http://127.0.0.1:3000
export AIDVERSARY_ORG_ID=00000000-0000-4000-8000-000000000001
export AIDVERSARY_ACCESS_TOKEN=<oidc-access-token>
pnpm --filter @aidversary/mcp build
pnpm --filter @aidversary/mcp start
```

Short-lived tokens: instead of a static `AIDVERSARY_ACCESS_TOKEN`, set `AIDVERSARY_TOKEN_URL` (any OAuth2 token endpoint) and `AIDVERSARY_TOKEN_FORM` (the urlencoded request body, for example a `refresh_token` or `client_credentials` grant). The server mints a token on demand, caches it until shortly before expiry, rotates refresh tokens, and re-mints once if the API answers 401.

Cursor / IDE MCP config example:

```json
{
  "mcpServers": {
    "aidversary": {
      "command": "node",
      "args": ["/absolute/path/to/aidversary/apps/mcp/dist/main.js"],
      "env": {
        "AIDVERSARY_API_URL": "http://127.0.0.1:3000",
        "AIDVERSARY_ORG_ID": "00000000-0000-4000-8000-000000000001",
        "AIDVERSARY_ACCESS_TOKEN": "<oidc-access-token>"
      }
    }
  }
}
```

## Tools

| Tool | Maps to |
| --- | --- |
| `list_missions` / `get_mission` | `GET /v1/missions` |
| `list_findings` / `list_chains` / `list_retests` | evidence routes (metadata/hashes; steps scrubbed) |
| `get_agent_map` | `GET /v1/missions/:id/agent-map` |
| `list_controls` | `GET /v1/missions/:id/controls` |
| `authorize_mission` / `start_mission` / `pause_mission` / `kill_mission` | gated writes; SoD unchanged |
| `write_compensating_note` | `PUT .../controls/compensating` |

Auth failures and `FORBIDDEN_SOD` from the API are returned as tool errors — the MCP layer does not mint a second secret channel.
