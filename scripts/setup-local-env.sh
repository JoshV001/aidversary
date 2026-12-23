#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-$ROOT/.env}"
EXAMPLE="$ROOT/.env.example"
PLACEHOLDER="REPLACE_ME_RUN_setup-local-env.sh"

sed_inplace() {
  local expr="$1"
  local file="$2"
  if sed --version >/dev/null 2>&1; then
    sed -i "$expr" "$file"
  else
    sed -i '' "$expr" "$file"
  fi
}

if [[ -f "$TARGET" ]]; then
  if ! grep -q "$PLACEHOLDER" "$TARGET"; then
    echo "Refusing to overwrite $TARGET (secrets already set). Delete the file to regenerate." >&2
    exit 1
  fi
else
  cp "$EXAMPLE" "$TARGET"
fi

gen_b64_32() { openssl rand -base64 32 2>/dev/null || node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))'; }
gen_secret() { openssl rand -hex 24 2>/dev/null || node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))'; }
SECRETS_KEY="$(gen_b64_32)"; SERVICE_JWT_SECRET="$(gen_secret)"; WORKER_TOKEN_SECRET="$(gen_secret)"
sed_inplace "s|^SECRETS_KEY=.*|SECRETS_KEY=${SECRETS_KEY}|" "$TARGET"
sed_inplace "s|^SERVICE_JWT_SECRET=.*|SERVICE_JWT_SECRET=${SERVICE_JWT_SECRET}|" "$TARGET"
if grep -q '^WORKER_TOKEN_SECRET=' "$TARGET"; then
  sed_inplace "s|^WORKER_TOKEN_SECRET=.*|WORKER_TOKEN_SECRET=${WORKER_TOKEN_SECRET}|" "$TARGET"
else
  printf '\nWORKER_TOKEN_SECRET=%s\n' "$WORKER_TOKEN_SECRET" >> "$TARGET"
fi
echo "Wrote $TARGET"
