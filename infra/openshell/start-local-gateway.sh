#!/usr/bin/env bash
# Start (or restart) a local OpenShell Docker gateway with launch-scoped JWT minting.
# Gateway health alone is not enough: create needs OPENSHELL_LOCAL_TLS_DIR so the
# gateway can mint per-sandbox JWTs for the Docker supervisor.
set -euo pipefail

PATH="${HOME}/.local/bin:${PATH}"
CONFIG_DIR="${OPENSHELL_CONFIG_DIR:-${HOME}/.config/openshell}"
TLS_DIR="${OPENSHELL_LOCAL_TLS_DIR:-${CONFIG_DIR}/local-tls}"
GATEWAY_TOML="${OPENSHELL_GATEWAY_CONFIG:-${CONFIG_DIR}/gateway.toml}"
REPO_TOML="$(cd "$(dirname "$0")" && pwd)/gateway.toml"
NAME="${OPENSHELL_GATEWAY_NAME:-local}"
BIND="${OPENSHELL_BIND_ADDRESS:-127.0.0.1}"
PORT="${OPENSHELL_SERVER_PORT:-17670}"
LOG_FILE="${OPENSHELL_GATEWAY_LOG:-/tmp/openshell-gw.log}"

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "missing binary: $1 (expected under PATH, usually ~/.local/bin)" >&2
    exit 1
  }
}

need openshell-gateway
need openshell

mkdir -p "${CONFIG_DIR}"
if [[ ! -f "${GATEWAY_TOML}" ]]; then
  cp "${REPO_TOML}" "${GATEWAY_TOML}"
fi

if [[ ! -f "${TLS_DIR}/jwt/signing.pem" || ! -f "${TLS_DIR}/jwt/public.pem" || ! -f "${TLS_DIR}/jwt/kid" ]]; then
  rm -rf "${TLS_DIR}"
  mkdir -p "${TLS_DIR}"
  openshell-gateway generate-certs \
    --output-dir "${TLS_DIR}" \
    --server-san 127.0.0.1 \
    --server-san localhost
fi

# Stop any prior local gateway on this port.
if command -v pkill >/dev/null 2>&1; then
  pkill -f "openshell-gateway .*--port ${PORT}" >/dev/null 2>&1 || true
  pkill -f "openshell-driver-docker serve" >/dev/null 2>&1 || true
  sleep 1
fi

: >"${LOG_FILE}"
nohup env OPENSHELL_LOCAL_TLS_DIR="${TLS_DIR}" \
  openshell-gateway \
  --config "${GATEWAY_TOML}" \
  --name "${NAME}" \
  --bind-address "${BIND}" \
  --port "${PORT}" \
  --disable-tls \
  >"${LOG_FILE}" 2>&1 &
echo "openshell-gateway pid $! (log ${LOG_FILE})"

for _ in $(seq 1 30); do
  if openshell --gateway "${NAME}" status 2>/dev/null | grep -q "Connected"; then
    break
  fi
  sleep 0.2
done

if ! grep -q "gateway-minted sandbox JWT enabled" "${LOG_FILE}"; then
  echo "gateway started but launch-scoped JWT minting is not enabled; check OPENSHELL_LOCAL_TLS_DIR=${TLS_DIR}" >&2
  exit 1
fi

openshell --gateway "${NAME}" status
openshell --gateway "${NAME}" whoami
echo "OK: launch-scoped sandbox JWT minting ready (OPENSHELL_LOCAL_TLS_DIR=${TLS_DIR})"
