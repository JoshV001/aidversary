# Local ops

Config-driven helpers for reboot persistence, backups, and day-two commands. Nothing here is enabled on the host automatically.

## Quick commands

From the repository root (with Docker running):

```bash
scripts/aidversary-ops.sh status
scripts/aidversary-ops.sh doctor
scripts/aidversary-ops.sh up      # same as compose up -d --build
scripts/aidversary-ops.sh down
scripts/aidversary-ops.sh kill-all   # compose down + remove mission sandbox containers
```

Throwaway stacks (do not touch the lab `aidversary` project):

```bash
export AIDVERSARY_COMPOSE_PROJECT_NAME=aidversary-test-myfeature
export AIDVERSARY_COMPOSE_BUILD=0
scripts/aidversary-ops.sh up
```

## Configuration

1. `mkdir -p ~/.config/aidversary`
2. Copy `infra/ops/ops.env.example` → `~/.config/aidversary/ops.env`
3. Set `AIDVERSARY_REPO_ROOT` to the absolute path of this checkout.

All URLs, project names, backup paths, and credentials are read from that file (or environment overrides). Compose defaults for Postgres/MinIO match `infra/compose/docker-compose.yml`.

## Compose changes

- Core services use `restart: unless-stopped` (lab `worker-image` keeps `restart: "no"` by design).
- Redis persists the BullMQ queue with AOF (`appendonly yes`) on the `redisdata` volume.

## Systemd user units (optional host persistence)

Units live in `infra/systemd/user/`:

| Unit | Role |
|------|------|
| `aidversary-ollama.service` | `ollama serve` |
| `aidversary-dev-issuer.service` | `node infra/dev-issuer/server.mjs` |
| `aidversary-compose.service` | `scripts/aidversary-ops.sh up` / `down` |
| `aidversary-backup.timer` + `.service` | Daily `scripts/backup/run-backup.sh` |

Install (does **not** enable or start):

```bash
mkdir -p ~/.config/systemd/user
for u in infra/systemd/user/aidversary-*.service infra/systemd/user/aidversary-*.timer; do
  ln -sf "$PWD/$u" ~/.config/systemd/user/
done
systemctl --user daemon-reload
```

When an operator approves host persistence:

```bash
systemctl --user enable --now aidversary-ollama.service
systemctl --user enable --now aidversary-dev-issuer.service
systemctl --user enable --now aidversary-compose.service
systemctl --user enable --now aidversary-backup.timer
loginctl enable-linger "$USER"   # optional: start user units at boot without a login session
```

## Backups

Manual backup:

```bash
scripts/backup/run-backup.sh
```

Restore (destructive to the target Postgres database):

```bash
scripts/backup/restore-backup.sh ~/.local/share/aidversary/backups/20251208T031500Z
```

Verify on an isolated project:

```bash
scripts/backup/test-restore.sh
scripts/test/ops-project-guard.test.sh   # no real docker; refuses live project name
```

Isolated tests **must** use `AIDVERSARY_COMPOSE_PROJECT_NAME=aidversary-test-*`. `ops_require_isolated_compose_project` blocks the live `aidversary` project even if `ops.env.example` is sourced. `kill-all` with `AIDVERSARY_KILL_ALL_VOLUMES=1` is refused on the live project.