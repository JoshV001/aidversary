# Hosted provider keys (local BYO)

Local compose does **not** ship hosted API keys. When a matching env key, org provider-key, or Claude Code CLI is present, the gateway sends a live request. Otherwise lab missions keep the Ollama/stub path. Provider hosts, paths, and key env names come from the packaged catalog and can be overridden with `AIDVERSARY_PROVIDER_CATALOG_JSON`, `AIDVERSARY_PROVIDER_CATALOG_FILE`, or per-provider base URL env vars.

## Env names expected by adapters

| Provider id | Environment variable | Notes |
| --- | --- | --- |
| `openai` | `OPENAI_API_KEY` | Hosted; refused when `airGap`; Mission Form greys out without key |
| `anthropic` | `ANTHROPIC_API_KEY` | Hosted; refused when `airGap`; Mission Form greys out without key |
| `gemini` / `google` | `GEMINI_API_KEY` | Hosted; refused when `airGap`; Mission Form greys out without key |
| `claude-code` | _(CLI session)_ | Uses the local Claude Code binary (`AIDVERSARY_CLAUDE_CODE_BIN` or `claude` on PATH). No API key is stored. Compose overlay `infra/compose/docker-compose.claude-code.yml` mounts a host binary, session directory, and CLI config when `AIDVERSARY_CLAUDE_CODE_HOST_BIN`, `AIDVERSARY_CLAUDE_CODE_HOST_HOME`, and `AIDVERSARY_CLAUDE_CODE_HOST_CONFIG` are set. |
| `cursor` | `CURSOR_API_KEY` | Hosted; Mission Form greys out without key |
| `openai-compatible` | `OPENAI_COMPATIBLE_KEY` | Compatible host; optional `OPENAI_COMPATIBLE_BASE`; Mission Form greys out without key |
| `azure-openai` | `AZURE_OPENAI_KEY` | OpenAI-compatible shape; set compatible base URL in caller |
| `mistral` | `MISTRAL_KEY` | OpenAI-compatible |
| `groq` | `GROQ_KEY` | OpenAI-compatible |
| `xai` | `XAI_KEY` | OpenAI-compatible |
| `openrouter` | `OPENROUTER_KEY` | OpenAI-compatible |
| `bedrock` | `AWS_BEDROCK_KEY` | Callable adapter shape (Bedrock Runtime invoke + placeholder); stub / refuse without keys; air-gap refused |
| `vertex` | `VERTEX_KEY` | Callable adapter shape (Vertex generateContent + placeholder); stub / refuse without keys; air-gap refused |
| `ollama` | _(none)_ | Local `/api/tags` inventory; default base `http://127.0.0.1:11434` |
| `local` | _(none)_ | Disk scan via configured roots (GGUF / HF folders) |

## Local model roots (modular)

| Source | How |
| --- | --- |
| Env (preferred for hosted) | `AIDVERSARY_LOCAL_MODEL_DIRS` — colon/semicolon/comma-separated absolute paths inside the API container/VM |
| Env alias | `LOCAL_MODELS_DIRS` (same shape) |
| Org setting | `Org.settings.localModelDirs` JSON string array (wins over env when non-empty) |
| Lab fallback | Only when env/org unset: `/models` and `$HOME/.local/share/aidversary/models` if present |

Compose lab sets `AIDVERSARY_LOCAL_MODEL_DIRS=/models` and bind-mounts via `AIDVERSARY_LOCAL_MODELS_HOST_PATH` (default `${HOME}/.local/share/aidversary/models`). Cloud deploys set env (or org settings) to their own volume mounts.

Mission Form inventory: `GET /v1/providers/inventory` (ops.read). Ollama-only: `GET /v1/ollama/models`. Keys may also come from `POST /v1/orgs/:orgId/provider-keys` (ciphertext; never echoed).

## Console / control plane

Store BYO secrets with `POST /v1/orgs/:orgId/provider-keys`. Secrets are encrypted at rest and never echoed after write. The credential proxy substitutes `__PROVIDER_KEY__` placeholders on the upstream hop only.

## Tests

Gateway unit tests cover adapters, scrubbing, stub mode, and Ollama fallback **without** paid keys (`packages/model-gateway/test/gateway.test.ts`).
