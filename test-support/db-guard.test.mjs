import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTestDatabase, checkTestDatabase } from "./db-guard.mjs";

const ok = {
  DATABASE_URL: "postgresql://u:p@127.0.0.1:5999/aidversary_test_ab12?schema=public",
  AIDVERSARY_TEST_DB: "1",
};

test("accepts a marked, local, throwaway database", () => {
  assert.equal(checkTestDatabase(ok).ok, true);
});

test("rejects a missing URL", () => {
  assert.equal(checkTestDatabase({ AIDVERSARY_TEST_DB: "1" }).ok, false);
});

test("rejects a missing marker even for a test-looking name", () => {
  assert.equal(checkTestDatabase({ DATABASE_URL: ok.DATABASE_URL }).ok, false);
});

test("rejects a shared database name even with the marker", () => {
  const result = checkTestDatabase({ ...ok, DATABASE_URL: "postgresql://u:p@127.0.0.1:54329/aidversary" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /name/);
});

test("rejects non-local hosts unless allowlisted", () => {
  const url = "postgresql://u:p@db.internal:5432/aidversary_test_x";
  assert.equal(checkTestDatabase({ ...ok, DATABASE_URL: url }).ok, false);
  assert.equal(checkTestDatabase({ ...ok, DATABASE_URL: url, AIDVERSARY_TEST_DB_HOSTS: "db.internal" }).ok, true);
});

test("name pattern is configurable", () => {
  const url = "postgresql://u:p@127.0.0.1:1/scratch_9";
  assert.equal(checkTestDatabase({ ...ok, DATABASE_URL: url }).ok, false);
  assert.equal(checkTestDatabase({ ...ok, DATABASE_URL: url, AIDVERSARY_TEST_DB_NAME_PATTERN: "^scratch_" }).ok, true);
});

test("assertTestDatabase throws with guidance", () => {
  assert.throws(() => assertTestDatabase({ DATABASE_URL: "postgresql://u:p@127.0.0.1:54329/aidversary" }), /test:stack/);
});
