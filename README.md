<div align="center">
  <img src="docs/brand/aidversary-readme-lockup-light.svg#gh-light-mode-only" alt="AIdversary" width="330" height="96" />
  <img src="docs/brand/aidversary-readme-lockup-dark.svg#gh-dark-mode-only" alt="AIdversary" width="330" height="96" />
</div>

<p align="center"><strong>Local-first platform for authorized adversary-emulation and security exercises</strong></p>

AIdversary is a lab control plane you run on your own machine. Operators open a scoped mission, send governed agents against lab targets, review findings that a separate validator has checked, and map the evidence onto control frameworks from one console.

The product covers the exercise loop rather than a single scanner pass: mission authoring, an optional lab range, live agent activity, findings, org governance, and an append-only audit trail. Local models can run through Ollama. Hosted providers stay unused until you add keys. Secrets stay in your environment files and the console, not in this repository.

## What you can do

- Author missions with targets, impact caps, and distinct red and validator models
- Follow a live agent map, findings hub, and mission control view
- Govern model profiles, write-only provider keys, and a global kill switch
- Export GRC coverage, including NIST CSF 2.0, from mission evidence
- Start optional lab targets (Juice Shop, DVWA, and directory LDAP) with Compose profiles

## Download

Clone this repository:

```bash
git clone https://github.com/JoshV001/aidversary.git
cd aidversary
```

## Local install

**Requirements:** Docker with Compose, **Node.js 22+** (see `package.json` `engines`), Corepack (for pnpm), and [Ollama](https://ollama.com/) on the host for local models.

### 1. Dependencies and environment

```bash
./scripts/setup-local-env.sh
corepack enable && pnpm install
```

The setup script creates `.env` from `.env.example` and writes random local `SECRETS_KEY`, `SERVICE_JWT_SECRET`, and `WORKER_TOKEN_SECRET` values. Optional GGUF/HF weights go in `${HOME}/.local/share/aidversary/models` (override with `AIDVERSARY_LOCAL_MODELS_HOST_PATH`).

### 2. Host services (sign-in and models)

Default `AUTH_MODE=local` generates a first-launch key in the API process output. Type that key on the console first-launch screen, create the operator login, then sign in on later visits. Set `AUTH_MODE=oidc` and `VITE_AUTH_MODE=oidc` only when you want the issuer redirect flow.

The API still reads OIDC settings from `.env.example` for identity status. `.env.example` sets `AUTH_MODE=local`. With `AUTH_MODE=oidc`, start the dev issuer on the host (default **http://127.0.0.1:8090**). Start Ollama on **http://127.0.0.1:11434** for local models. Start them in separate terminals from the repo root:

```bash
node infra/dev-issuer/server.mjs
```

```bash
ollama serve
```

### 3. Core Compose stack

```bash
docker compose -f infra/compose/docker-compose.yml up -d --build
```

Or use the ops helper (same compose file; honors `AIDVERSARY_COMPOSE_PROFILES` when set):

```bash
scripts/aidversary-ops.sh up
```

### 4. Lab targets (optional)

Juice Shop, DVWA, directory LDAP, and the worker image use Compose **profiles** `lab` and `identity`. A plain `compose up` does not start them. Enable profiles via the ops env variable (comma-separated, as in `infra/ops/ops.env.example`):

```bash
export AIDVERSARY_COMPOSE_PROFILES=lab,identity
scripts/aidversary-ops.sh up
```

Equivalent with Compose directly:

```bash
docker compose -f infra/compose/docker-compose.yml --profile lab --profile identity up -d --build
```

### Console URL

Open the console URL from your `.env` / Compose settings. The stack binds the UI at `127.0.0.1:${AIDVERSARY_HOST_PORT_CONSOLE:-8080}`; `.env.example` sets `CONSOLE_ORIGIN=http://127.0.0.1:8080`, so the default is **http://127.0.0.1:8080** unless you changed the port.

### Ops and configuration

Day-two commands (`status`, `doctor`, `down`, and related helpers) are documented in [infra/ops/README.md](infra/ops/README.md). Optional host persistence uses `infra/ops/ops.env.example` → `~/.config/aidversary/ops.env` (set `AIDVERSARY_REPO_ROOT` to your checkout path).

See [docs/hosted-provider-keys.md](docs/hosted-provider-keys.md) for provider key configuration. Hosted adapters use the packaged catalog and stay stubbed until a matching env key, org provider key, or Claude Code CLI is present. Optional Claude Code mounts use `infra/compose/docker-compose.claude-code.yml` with host paths from `.env`, not committed machine paths.

## Feature preview (animated)

### Mission board

![Mission board — list and card layouts with status, assets, and agent rosters](docs/gifs/01-missions-board.gif)

Scan engagements in list or card layout with status, assets, and agent rosters.

### Mission authoring

![Mission authoring — scope targets, impact caps, and model selection](docs/gifs/02-mission-create.gif)

Scope a lab target, set impact caps, and pick distinct red vs validator models.

### Findings hub

![Findings hub — org-wide findings grouped by mission](docs/gifs/03-findings-hub.gif)

Org-wide findings grouped by mission with severity spread and in-row expansion.

### Live agent map

![Live agent map — swimlane mission graph with live API nodes](docs/gifs/04-agent-map.gif)

Swimlane mission graph with live API nodes and mission switching.

### Mission control

![Mission control — validated findings with framework mappings](docs/gifs/05-mission-detail.gif)

Validated findings with framework mappings on a completed lab mission.

### Audit trail

![Audit trail — append-only JSON timeline](docs/gifs/06-audit-trail.gif)

Append-only JSON timeline for every mission lifecycle and agent action.

### Org governance

![Org governance — model profiles, provider keys, kill switch](docs/gifs/07-org-governance.gif)

Model profiles, write-only provider keys, and the global kill switch in one directory.

### GRC heatmap

![GRC heatmap — NIST CSF 2.0 control coverage](docs/gifs/08-grc-heatmap.gif)

NIST CSF 2.0 control cells light up after mission evidence export.

## Project layout

| Path | Role |
|------|------|
| `apps/api` | HTTP API |
| `apps/console` | Web UI |
| `apps/orchestrator` | Mission runner / observe loop |
| `apps/credential-proxy` | Credential broker for lab tools |
| `apps/mcp` | MCP server integration |
| `infra/compose` | Local Docker stack |
| `packages/` | Shared libraries (GRC, guardrails, sandbox, model gateway, benchmark, …) |
| `docs/` | Docs, feature GIFs, screenshots |

## License

Apache License 2.0 — see [LICENSE](LICENSE).