#!/usr/bin/env bash
# Throwaway backup/restore smoke test on an isolated compose project (aidversary-test-*).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

export AIDVERSARY_REPO_ROOT="$ROOT"
rnd=$(( (RANDOM % 20000) + 40000 ))
export AIDVERSARY_COMPOSE_PROJECT_NAME="${AIDVERSARY_COMPOSE_PROJECT_NAME:-aidversary-test-backup-$$}"
export AIDVERSARY_COMPOSE_PROFILES=""
export AIDVERSARY_COMPOSE_BUILD="${AIDVERSARY_COMPOSE_BUILD:-0}"
export AIDVERSARY_BACKUP_DIR="${AIDVERSARY_BACKUP_DIR:-/tmp/aidversary-backup-test-$$}"
export AIDVERSARY_HOST_PORT_API=$rnd
export AIDVERSARY_HOST_PORT_CONSOLE=$((rnd + 1))
export AIDVERSARY_HOST_PORT_PG=$((rnd + 2))

cleanup() {
  # shellcheck source=../lib/ops-common.sh
  source "$ROOT/scripts/lib/ops-common.sh"
  ops_load_env "$ROOT"
  ops_require_isolated_compose_project || return 0
  AIDVERSARY_KILL_ALL_VOLUMES=1 "$ROOT/scripts/aidversary-ops.sh" kill-all >/dev/null 2>&1 || true
  rm -rf "$AIDVERSARY_BACKUP_DIR"
}
trap cleanup EXIT

echo "== backup smoke (project=$AIDVERSARY_COMPOSE_PROJECT_NAME ports=$rnd) =="
# Postgres (+ Redis/MinIO) only — avoids colliding with the lab API/console on :3000/:8080.
# shellcheck source=../lib/ops-common.sh
source "$ROOT/scripts/lib/ops-common.sh"
ops_load_env "$ROOT"
ops_require_isolated_compose_project
ops_compose "$ROOT" up -d postgres redis minio
sleep 6

pg_cid="$(ops_service_container "$ROOT" postgres)"
expected="${AIDVERSARY_COMPOSE_PROJECT_NAME}-postgres-1"
actual="$(docker inspect "$pg_cid" --format '{{.Name}}' | tr -d '/')"
if [[ "$actual" != "$expected" ]]; then
  echo "Refusing to run: postgres container is $actual, expected $expected (check AIDVERSARY_COMPOSE_PROJECT_NAME)" >&2
  exit 1
fi
docker exec "$pg_cid" psql -U aidversary -d aidversary -v ON_ERROR_STOP=1 \
  -c "CREATE TABLE IF NOT EXISTS aidversary_backup_probe (id serial PRIMARY KEY, note text);"
docker exec "$pg_cid" psql -U aidversary -d aidversary -v ON_ERROR_STOP=1 \
  -c "INSERT INTO aidversary_backup_probe (note) VALUES ('before-backup');"

"$ROOT/scripts/backup/run-backup.sh"
BACKUP_DIR="$(find "$AIDVERSARY_BACKUP_DIR" -maxdepth 1 -type d -name '20*' | sort | tail -n1)"
[[ -n "$BACKUP_DIR" ]]

docker exec "$pg_cid" psql -U aidversary -d aidversary -v ON_ERROR_STOP=1 \
  -c "DROP TABLE aidversary_backup_probe;"

"$ROOT/scripts/backup/restore-backup.sh" "$BACKUP_DIR"

count="$(docker exec "$pg_cid" psql -U aidversary -d aidversary -tA -c "SELECT count(*) FROM aidversary_backup_probe;")"
if [[ "${count// /}" != "1" ]]; then
  echo "Restore verification failed: expected 1 row in aidversary_backup_probe, got '$count'" >&2
  exit 1
fi

echo "OK backup + restore verified on project $AIDVERSARY_COMPOSE_PROJECT_NAME"