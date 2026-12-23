#!/usr/bin/env bash
# Regression: isolated ops tests refuse the live compose project even if ops.env.example is sourced.
# Uses a fake docker on PATH — must never invoke the real daemon.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../lib/ops-common.sh
source "$ROOT/scripts/lib/ops-common.sh"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

pass() {
  echo "OK  $*"
}

fake_docker_dir="$(mktemp -d)"
cleanup() {
  rm -rf "$fake_docker_dir"
}
trap cleanup EXIT

cat >"$fake_docker_dir/docker" <<'EOF'
#!/usr/bin/env bash
echo "real docker must not run in ops-project-guard.test.sh" >&2
exit 99
EOF
chmod +x "$fake_docker_dir/docker"
export PATH="$fake_docker_dir:$PATH"

# Example env documents the live project name — sourcing it must not bypass the guard.
set -a
# shellcheck disable=SC1090
source "$ROOT/infra/ops/ops.env.example"
set +a
[[ "${AIDVERSARY_COMPOSE_PROJECT_NAME:-}" == "aidversary" ]] || fail "ops.env.example should default project to aidversary"

if ops_require_isolated_compose_project >/dev/null 2>&1; then
  fail "guard should reject live project after sourcing ops.env.example"
fi
pass "rejects live project when example env sets aidversary"

export AIDVERSARY_COMPOSE_PROJECT_NAME=aidversary-test-guard-$$
ops_require_isolated_compose_project || fail "guard should allow aidversary-test-*"
pass "allows aidversary-test-* project prefix"

# ops_compose must not run when the guard would fail.
export AIDVERSARY_COMPOSE_PROJECT_NAME=aidversary
if ops_compose "$ROOT" ps >/dev/null 2>&1; then
  fail "compose should not have been called for live project in this harness"
fi

# With test project, compose reaches fake docker (expected failure 99, not guard).
export AIDVERSARY_COMPOSE_PROJECT_NAME=aidversary-test-guard-compose-$$
set +e
ops_compose "$ROOT" ps >/dev/null 2>&1
code=$?
set -e
[[ "$code" -eq 99 ]] || fail "expected fake docker exit 99, got $code"
pass "compose invokes docker only after isolated project is allowed"

echo "All ops-project-guard checks passed."