#!/usr/bin/env bash
# Shared helpers for AIdversary local ops scripts. Config via ops.env — never hardcode paths.
set -euo pipefail

OPS_LIVE_COMPOSE_PROJECT="${AIDVERSARY_LIVE_COMPOSE_PROJECT_NAME:-aidversary}"

ops_repo_root() {
  if [[ -n "${AIDVERSARY_REPO_ROOT:-}" ]]; then
    printf '%s\n' "$AIDVERSARY_REPO_ROOT"
    return
  fi
  local lib_dir
  lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  (cd "$lib_dir/../.." && pwd)
}

ops_load_env() {
  local root="$1"
  local user_cfg="${AIDVERSARY_OPS_ENV:-$HOME/.config/aidversary/ops.env}"
  if [[ -f "$user_cfg" ]]; then
    # shellcheck disable=SC1090
    set -a && source "$user_cfg" && set +a
  fi
  export AIDVERSARY_REPO_ROOT="${AIDVERSARY_REPO_ROOT:-$root}"
}

ops_compose_project_name() {
  printf '%s\n' "${AIDVERSARY_COMPOSE_PROJECT_NAME:-$OPS_LIVE_COMPOSE_PROJECT}"
}

# Isolated throwaway tests must never target the live compose project (even if ops.env.example is sourced).
ops_require_isolated_compose_project() {
  local project
  project="$(ops_compose_project_name)"
  if [[ "$project" == "$OPS_LIVE_COMPOSE_PROJECT" ]]; then
    echo "Refusing: isolated tests cannot target the live compose project \"$OPS_LIVE_COMPOSE_PROJECT\"." >&2
    return 1
  fi
  case "$project" in
    aidversary-test-* ) return 0 ;;
    *)
      echo "Refusing: isolated tests require AIDVERSARY_COMPOSE_PROJECT_NAME=aidversary-test-* (got \"$project\")." >&2
      return 1
      ;;
  esac
}

ops_compose_files() {
  local root="$1"
  local files="${AIDVERSARY_COMPOSE_FILES:-infra/compose/docker-compose.yml}"
  local out=()
  local IFS=':'
  read -r -a parts <<<"$files"
  for rel in "${parts[@]}"; do
  [[ -z "$rel" ]] && continue
    out+=("-f" "$root/$rel")
  done
  printf '%s\n' "${out[@]}"
}

ops_compose() {
  local root="$1"
  shift
  local -a file_args
  mapfile -t file_args < <(ops_compose_files "$root")
  local project
  project="$(ops_compose_project_name)"
  local -a profile_args=()
  if [[ -n "${AIDVERSARY_COMPOSE_PROFILES:-}" ]]; then
    local IFS=','
    read -r -a profiles <<<"${AIDVERSARY_COMPOSE_PROFILES}"
    for p in "${profiles[@]}"; do
      [[ -z "$p" ]] && continue
      profile_args+=(--profile "$p")
    done
  fi
  (
    cd "$root"
    COMPOSE_PROJECT_NAME="$project" docker compose "${file_args[@]}" "${profile_args[@]}" "$@"
  )
}

ops_service_container() {
  local root="$1"
  local service="$2"
  ops_compose "$root" ps -q "$service" 2>/dev/null | head -n1
}

ops_refuse_live_volume_destroy() {
  local project
  project="$(ops_compose_project_name)"
  if [[ "${AIDVERSARY_KILL_ALL_VOLUMES:-0}" == "1" && "$project" == "$OPS_LIVE_COMPOSE_PROJECT" ]]; then
    echo "Refusing: compose down -v is blocked for the live project \"$OPS_LIVE_COMPOSE_PROJECT\"." >&2
    return 1
  fi
  return 0
}