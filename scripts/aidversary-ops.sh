#!/usr/bin/env bash
# AIdversary local stack control: up | down | status | doctor | kill-all
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/ops-common.sh
source "$SCRIPT_DIR/lib/ops-common.sh"

ROOT="$(ops_repo_root)"
ops_load_env "$ROOT"

usage() {
  cat <<'EOF'
Usage: scripts/aidversary-ops.sh <command> [options]

Commands:
  up          Start the compose stack (detached). Honors AIDVERSARY_COMPOSE_PROFILES.
  down        Stop the compose stack for this project (no volume removal).
  status      Show compose services and quick health probes.
  doctor      Deeper readiness checks (API, console, Redis AOF, Postgres, optional Ollama/issuer).
  kill-all    Stop this compose project and remove labeled mission sandboxes; does not remove volumes
              unless AIDVERSARY_KILL_ALL_VOLUMES=1.

Environment:
  AIDVERSARY_OPS_ENV          Path to ops.env (default ~/.config/aidversary/ops.env)
  AIDVERSARY_COMPOSE_PROJECT_NAME   Docker Compose project (default aidversary)
  AIDVERSARY_KILL_ALL_VOLUMES Set to 1 to pass -v to compose down (destructive).

Systemd user units for Ollama, dev issuer, and compose are under infra/systemd/user/.
See infra/ops/README.md — do not enable units on the host until an operator opts in.
EOF
}

cmd_up() {
  local build="${AIDVERSARY_COMPOSE_BUILD:-1}"
  local -a extra=()
  if [[ "$build" == "1" ]]; then extra+=(--build); fi
  ops_compose "$ROOT" up -d "${extra[@]}" --remove-orphans
}

cmd_down() {
  ops_compose "$ROOT" down --remove-orphans
}

http_code() {
  curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 "$1" 2>/dev/null || echo "000"
}

cmd_status() {
  echo "== compose (project=${AIDVERSARY_COMPOSE_PROJECT_NAME:-aidversary}) =="
  ops_compose "$ROOT" ps
  echo
  echo "== HTTP probes =="
  local api="${AIDVERSARY_API_URL:-http://127.0.0.1:3000}"
  local console="${AIDVERSARY_CONSOLE_URL:-http://127.0.0.1:8080}"
  local ollama="${AIDVERSARY_OLLAMA_URL:-http://127.0.0.1:11434}"
  local issuer="${AIDVERSARY_OIDC_ISSUER:-http://127.0.0.1:8090}"
  echo "API /healthz     $(http_code "$api/healthz")"
  echo "Console /        $(http_code "$console/")"
  echo "Ollama /api/tags $(http_code "$ollama/api/tags")"
  echo "Issuer /jwks     $(http_code "$issuer/jwks")"
}

redis_aof_enabled() {
  local cid
  cid="$(ops_service_container "$ROOT" redis || true)"
  [[ -z "$cid" ]] && return 1
  docker exec "$cid" redis-cli CONFIG GET appendonly 2>/dev/null | grep -q yes
}

cmd_doctor() {
  cmd_status
  echo
  echo "== infrastructure =="
  local pg_cid redis_cid
  pg_cid="$(ops_service_container "$ROOT" postgres || true)"
  redis_cid="$(ops_service_container "$ROOT" redis || true)"
  if [[ -n "$pg_cid" ]]; then
    if docker exec "$pg_cid" pg_isready -U "${AIDVERSARY_PG_USER:-aidversary}" -d "${AIDVERSARY_PG_DB:-aidversary}" >/dev/null 2>&1; then
      echo "Postgres         ready"
    else
      echo "Postgres         NOT READY"
    fi
  else
    echo "Postgres         (service not running)"
  fi
  if [[ -n "$redis_cid" ]]; then
    if docker exec "$redis_cid" redis-cli ping 2>/dev/null | grep -q PONG; then
      if redis_aof_enabled; then
        echo "Redis            PONG (AOF on)"
      else
        echo "Redis            PONG (AOF off — enable appendonly in compose)"
      fi
    else
      echo "Redis            NOT READY"
    fi
  else
    echo "Redis            (service not running)"
  fi
  local backups="${AIDVERSARY_BACKUP_DIR:-$HOME/.local/share/aidversary/backups}"
  if [[ -d "$backups" ]]; then
    local latest
    latest="$(find "$backups" -maxdepth 1 -type d -name '20*' 2>/dev/null | sort | tail -n1 || true)"
    if [[ -n "$latest" ]]; then
      echo "Latest backup    $latest"
    else
      echo "Latest backup    (none yet under $backups)"
    fi
  else
    echo "Backup dir       missing ($backups) — run scripts/backup/run-backup.sh once"
  fi
}

mission_sandbox_containers() {
  docker ps -aq --filter 'label=aidversary.mission' 2>/dev/null || true
}

cmd_kill_all() {
  echo "Stopping compose project $(ops_compose_project_name)..."
  ops_refuse_live_volume_destroy || exit 1
  if [[ "${AIDVERSARY_KILL_ALL_VOLUMES:-0}" == "1" ]]; then
    ops_compose "$ROOT" down -v --remove-orphans
  else
    ops_compose "$ROOT" down --remove-orphans
  fi
  local ids
  ids="$(mission_sandbox_containers)"
  if [[ -n "$ids" ]]; then
    echo "Removing mission sandbox containers..."
    # shellcheck disable=SC2086
    docker rm -f $ids >/dev/null 2>&1 || true
  fi
  echo "kill-all done (host Ollama/issuer are untouched; use systemd --user stop if installed)."
}

main() {
  local cmd="${1:-}"
  shift || true
  case "$cmd" in
    up) cmd_up "$@" ;;
    down) cmd_down "$@" ;;
    status) cmd_status "$@" ;;
    doctor) cmd_doctor "$@" ;;
    kill-all) cmd_kill_all "$@" ;;
    -h | --help | help | "") usage ;;
    *) echo "Unknown command: $cmd" >&2; usage >&2; exit 2 ;;
  esac
}

main "$@"