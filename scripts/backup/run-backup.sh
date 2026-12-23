#!/usr/bin/env bash
# pg_dump + MinIO bucket mirror for the configured compose project.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/ops-common.sh
source "$SCRIPT_DIR/../lib/ops-common.sh"

ROOT="$(ops_repo_root)"
ops_load_env "$ROOT"

BACKUP_ROOT="${AIDVERSARY_BACKUP_DIR:-$HOME/.local/share/aidversary/backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$BACKUP_ROOT/$STAMP"
mkdir -p "$DEST"

PG_USER="${AIDVERSARY_PG_USER:-aidversary}"
PG_DB="${AIDVERSARY_PG_DB:-aidversary}"
MINIO_USER="${AIDVERSARY_MINIO_USER:-aidversary}"
MINIO_PASSWORD="${AIDVERSARY_MINIO_PASSWORD:-aidversary-local-dev}"
MINIO_BUCKET="${AIDVERSARY_MINIO_BUCKET:-aidversary}"

pg_cid="$(ops_service_container "$ROOT" postgres || true)"
minio_cid="$(ops_service_container "$ROOT" minio || true)"

if [[ -z "$pg_cid" ]]; then
  echo "postgres service is not running for project ${AIDVERSARY_COMPOSE_PROJECT_NAME:-aidversary}" >&2
  exit 1
fi

echo "Backing up Postgres to $DEST/postgres.sql.gz"
docker exec "$pg_cid" pg_dump -U "$PG_USER" -d "$PG_DB" --no-owner --no-acl | gzip -c >"$DEST/postgres.sql.gz"

manifest="$DEST/manifest.env"
{
  echo "AIDVERSARY_COMPOSE_PROJECT_NAME=${AIDVERSARY_COMPOSE_PROJECT_NAME:-aidversary}"
  echo "AIDVERSARY_PG_USER=$PG_USER"
  echo "AIDVERSARY_PG_DB=$PG_DB"
  echo "AIDVERSARY_MINIO_BUCKET=$MINIO_BUCKET"
  echo "STAMP=$STAMP"
  echo "CREATED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} >"$manifest"

if [[ -n "$minio_cid" ]]; then
  echo "Backing up MinIO volume for project ${AIDVERSARY_COMPOSE_PROJECT_NAME:-aidversary} to $DEST/minio-data.tgz"
  minio_mount="${AIDVERSARY_MINIO_DATA_MOUNT:-/bitnami/minio/data}"
  minio_vol="$(docker inspect "$minio_cid" --format "{{range .Mounts}}{{if eq .Destination \"${minio_mount}\"}}{{.Name}}{{end}}{{end}}")"
  alpine_image="${AIDVERSARY_BACKUP_ALPINE_IMAGE:-alpine:3.20}"
  if [[ -n "$minio_vol" ]] && docker run --rm \
    -v "${minio_vol}:/data:ro" \
    -v "$DEST:/out:rw" \
    "$alpine_image" \
    tar -czf "/out/minio-data.tgz" -C /data .; then
    echo "minio_volume=true" >>"$manifest"
    echo "minio_volume_name=$minio_vol" >>"$manifest"
  else
    echo "minio_volume=false" >>"$manifest"
    echo "MinIO volume backup skipped (mount not found or tar failure)."
  fi
else
  echo "minio_objects=false" >>"$manifest"
  echo "MinIO service not running; Postgres-only backup."
fi

echo "Backup complete: $DEST"