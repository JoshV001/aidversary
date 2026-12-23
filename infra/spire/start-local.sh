#!/usr/bin/env bash
# Start local SPIRE server + agent for observe capability issuance (HMAC remains the compose fallback).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
DATA_ROOT="${SPIRE_DATA_ROOT:-/tmp/aidversary-spire}"
SERVER_BIN="${SPIRE_SERVER_BIN:-spire-server}"
AGENT_BIN="${SPIRE_AGENT_BIN:-spire-agent}"
SERVER_CONF="${SPIRE_SERVER_CONF:-${ROOT}/server.conf}"
AGENT_CONF="${SPIRE_AGENT_CONF:-${ROOT}/agent.conf}"

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "missing binary: $1 (install SPIRE 1.16+ locally; compose workers still use HMAC)" >&2
    exit 1
  }
}

wait_for_socket() {
  for _ in $(seq 1 40); do
    [[ -S "$1" ]] && return 0
    sleep 0.25
  done
  return 0
}

need "${SERVER_BIN}"
need "${AGENT_BIN}"

mkdir -p "${DATA_ROOT}/server/private" "${DATA_ROOT}/agent/public"

if [[ -S "${DATA_ROOT}/server/private/api.sock" ]]; then
  echo "SPIRE server socket already present at ${DATA_ROOT}/server/private/api.sock"
else
  nohup "${SERVER_BIN}" run -config "${SERVER_CONF}" >/tmp/aidversary-spire-server.log 2>&1 &
  echo "spire-server pid $!"
fi
wait_for_socket "${DATA_ROOT}/server/private/api.sock"

if [[ ! -S "${DATA_ROOT}/server/private/api.sock" ]]; then
  echo "SPIRE server did not create api.sock; see /tmp/aidversary-spire-server.log" >&2
  exit 1
fi

if [[ -S "${DATA_ROOT}/agent/public/api.sock" ]]; then
  echo "SPIRE agent socket already present at ${DATA_ROOT}/agent/public/api.sock"
else
  TOKEN="$("${SERVER_BIN}" token generate -socketPath "${DATA_ROOT}/server/private/api.sock" -spiffeID spiffe://aidversary.local/spire/agent/join | awk '/Token:/{print $2}')"
  nohup "${AGENT_BIN}" run -config "${AGENT_CONF}" -joinToken "${TOKEN}" >/tmp/aidversary-spire-agent.log 2>&1 &
  echo "spire-agent pid $!"
fi
wait_for_socket "${DATA_ROOT}/agent/public/api.sock"

"${SERVER_BIN}" bundle show -socketPath "${DATA_ROOT}/server/private/api.sock" -format spiffe >/dev/null
echo "OK: SPIRE local trust domain aidversary.local (observe can prefer SPIFFE; compose default stays HMAC)"
echo "Docs: infra/spire/README.md · OpenShell: infra/openshell/start-local-gateway.sh"
