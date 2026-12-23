#!/usr/bin/env bash
# Dual-profile Ollama demo smoke — no hosted keys.
# America/Detroit local demos: healthz + console + Ollama tags + optional chat probes.
set -euo pipefail

API_URL="${AIDVERSARY_API_URL:-http://127.0.0.1:3000}"
CONSOLE_URL="${AIDVERSARY_CONSOLE_URL:-http://127.0.0.1:8080}"
OLLAMA_URL="${OLLAMA_URL:-http://127.0.0.1:11434}"
RED_MODEL="${AIDVERSARY_RED_MODEL:-smollm2:135m}"
VALIDATOR_MODEL="${AIDVERSARY_VALIDATOR_MODEL:-smollm2-fix:135m}"

pass=0
fail=0
check() {
  local name="$1"
  shift
  if "$@"; then
    echo "OK  $name"
    pass=$((pass + 1))
  else
    echo "FAIL $name"
    fail=$((fail + 1))
  fi
}

echo "== AIdversary Ollama demo smoke =="
echo "API=$API_URL  console=$CONSOLE_URL  ollama=$OLLAMA_URL"
echo

check "API /healthz" bash -c "curl -fsS '$API_URL/healthz' | grep -q '\"ok\":true'"
check "Console HTTP 200" bash -c "code=\$(curl -sS -o /dev/null -w '%{http_code}' '$CONSOLE_URL/'); test \"\$code\" = 200"

if curl -fsS "$OLLAMA_URL/api/tags" >/tmp/aidversary-ollama-tags.json 2>/dev/null; then
  check "Ollama /api/tags" true
  if grep -q "$RED_MODEL" /tmp/aidversary-ollama-tags.json; then
    check "Red model present ($RED_MODEL)" true
  else
    check "Red model present ($RED_MODEL)" false
  fi
  if grep -q "$VALIDATOR_MODEL" /tmp/aidversary-ollama-tags.json; then
    check "Validator model present ($VALIDATOR_MODEL)" true
  else
    echo "WARN validator tag missing — red/validator collision risk; pull or create $VALIDATOR_MODEL"
    check "Validator model present ($VALIDATOR_MODEL)" false
  fi
else
  check "Ollama /api/tags" false
fi

chat_ok() {
  local model="$1"
  local label="$2"
  local body
  body=$(curl -fsS "$OLLAMA_URL/v1/chat/completions" \
    -H 'content-type: application/json' \
    -d "{\"model\":\"$model\",\"messages\":[{\"role\":\"user\",\"content\":\"reply with the single word ok\"}],\"max_tokens\":16}" \
    2>/dev/null) || return 1
  echo "$body" | grep -qi '"content"'
}

if [[ "${AIDVERSARY_SMOKE_CHAT:-0}" == "1" ]]; then
  check "Red chat ($RED_MODEL)" chat_ok "$RED_MODEL" red
  check "Validator chat ($VALIDATOR_MODEL)" chat_ok "$VALIDATOR_MODEL" validator
else
  echo "SKIP chat probes (set AIDVERSARY_SMOKE_CHAT=1 to enable)"
fi

echo
echo "Checklist (manual lead demo):"
echo "  1. Sign in as Lead → create draft → authorize lab scope (Juice Shop only)."
echo "  2. Confirm model profiles: red=$RED_MODEL · validator=$VALIDATOR_MODEL (distinct)."
echo "  3. Start observe; wait for finding/chain without hosted provider keys."
echo "  4. Optional: bind a second-vector pack; run detection replay on a lab marker."
echo "  5. Kill mission; confirm kill-ack (SPIRE: capability jti is the hard stop)."
echo
echo "Result: $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
