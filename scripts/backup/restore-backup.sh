#!/usr/bin/env bash
# Restore Postgres (+ optional MinIO objects) from a backup directory created by run-backup.sh.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/ops-common.sh
source "$SCRIPT_DIR/../lib/ops-common.sh"

ROOT="$(ops_repo_root)"
ops_load_env "$ROOT"

BACKUP_DIR="${1:-}"
if [[ -z "$BACKUP_DIR" || ! -d "$BACKUP_DIR" ]]; then
  echo "Usage: $0 <backup-directory>" >&2
  exit 2
fi

if [[ -f "$BACKUP_DIR/manifest.env" ]]; then
  # shellcheck disable=SC1090
  set -a && source "$BACKUP_DIR/manifest.env" && set +a
fi

PG_USER="${AIDVERSARY_PG_USER:-aidversary}"
PG_DB="${AIDVERSARY_PG_DB:-aidversary}"
MINIO_USER="${AIDVERSARY_MINIO_USER:-aidversary}"
MINIO_PASSWORD="${AIDVERSARY_MINIO_PASSWORD:-aidversary-local-dev}"
MINIO_BUCKET="${AIDVERSARY_MINIO_BUCKET:-aidversary}"

SQL="$BACKUP_DIR/postgres.sql.gz"
if [[ ! -f "$SQL" ]]; then
  echo "Missing $SQL" >&2
  exit 1
fi

pg_cid="$(ops_service_container "$ROOT" postgres || true)"
if [[ -z "$pg_cid" ]]; then
  echo "postgres service is not running" >&2
  exit 1
fi

echo "Restoring Postgres from $SQL (this replaces data in $PG_DB)"
gunzip -c "$SQL" | docker exec -i "$pg_cid" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$PG_DB' AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true
gunzip -c "$SQL" | docker exec -i "$pg_cid" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$PG_DB\";"
gunzip -c "$SQL" | docker exec -i "$pg_cid" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$PG_DB\" OWNER \"$PG_USER\";"
gunzip -c "$SQL" | docker exec -i "$pg_cid" psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1

minio_cid="$(ops_service_container "$ROOT" minio || true)"
minio_archive="$BACKUP_DIR/minio-data.tgz"
if [[ -f "$minio_archive" && -n "$minio_cid" ]]; then
  echo "Restoring MinIO volume from $minio_archive"
  minio_mount="${AIDVERSARY_MINIO_DATA_MOUNT:-/bitnami/minio/data}"
  minio_vol="$(docker inspect "$minio_cid" --format "{{range .Mounts}}{{if eq .Destination \"${minio_mount}\"}}{{.Name}}{{end}}{{end}}")"
  alpine_image="${AIDVERSARY_BACKUP_ALPINE_IMAGE:-alpine:3.20}"
  if [[ -n "$minio_vol" ]]; then
    ops_compose "$ROOT" stop minio
    docker run --rm \
      -v "${minio_vol}:/data:rw" \
      -v "$BACKUP_DIR:/in:ro" \
      "$alpine_image" \
      sh -c "rm -rf /data/* /data/.[!.]* 2>/dev/null; tar -xzf /in/minio-data.tgz -C /data"
    ops_compose "$ROOT" start minio
  fi
fi

echo "Restore finished for ${AIDVERSARY_COMPOSE_PROJECT_NAME:-aidversary}"