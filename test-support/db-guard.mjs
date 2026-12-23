/**
 * Hard guard for tests that write to Postgres. A test database is only accepted
 * when it is explicitly marked as one, lives on a local host, and carries a
 * throwaway name. Every rule is overridable through env, none depends on the
 * name or port of any particular lab stack.
 */

const DEFAULT_NAME_PATTERN = "^aidversary_test(_[a-z0-9]+)*$";
const DEFAULT_HOSTS = "127.0.0.1,localhost,::1";

function list(value) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/** @returns {{ ok: true, database: string, host: string, port: string } | { ok: false, reason: string }} */
export function checkTestDatabase(env = process.env) {
  const raw = env.DATABASE_URL;
  if (!raw) return { ok: false, reason: "DATABASE_URL is not set" };
  if (env.AIDVERSARY_TEST_DB !== "1") {
    return { ok: false, reason: "AIDVERSARY_TEST_DB=1 marker is missing (only a throwaway stack sets it)" };
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "DATABASE_URL is not a valid URL" };
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const pattern = new RegExp(env.AIDVERSARY_TEST_DB_NAME_PATTERN || DEFAULT_NAME_PATTERN);
  if (!pattern.test(database)) {
    return { ok: false, reason: `database name "${database}" does not match test pattern ${pattern}` };
  }
  const hosts = list(env.AIDVERSARY_TEST_DB_HOSTS || DEFAULT_HOSTS);
  if (!hosts.includes(host)) {
    return { ok: false, reason: `database host "${host}" is not in the test host allowlist (${hosts.join(", ")})` };
  }
  return { ok: true, database, host, port: url.port };
}

export function assertTestDatabase(env = process.env) {
  const result = checkTestDatabase(env);
  if (!result.ok) {
    throw new Error(
      `Refusing to run: ${result.reason}.\n` +
        "DB-backed tests only run against a throwaway stack. Use `pnpm test:stack` or `pnpm verify` (see scripts/test-stack.mjs).",
    );
  }
  return result;
}
