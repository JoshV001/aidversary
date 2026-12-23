import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("datetime-local helpers and nav highlight rules", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => vite.close());
  const { toDatetimeLocal, fromDatetimeLocal } = await vite.ssrLoadModule("/src/lib/datetimeLocal.ts");
  const { isNavActive, orgSectionFromPath } = await vite.ssrLoadModule("/src/lib/navActive.ts");

  const iso = "2026-12-22T22:42:46.001Z";
  const local = toDatetimeLocal(iso);
  assert.match(local, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.equal(new Date(fromDatetimeLocal(local)).toISOString().slice(0, 16), new Date(iso).toISOString().slice(0, 16));

  assert.equal(isNavActive("/missions", "/missions/new"), true);
  assert.equal(isNavActive("/missions", "/missions/abc"), true);
  assert.equal(isNavActive("/audit", "/missions/abc/audit"), true);
  assert.equal(isNavActive("/agent-map", "/missions/abc/map"), true);
  assert.equal(isNavActive("/findings", "/missions/abc/findings/f1"), true);
  assert.equal(isNavActive("/org", "/org/members"), false);
  assert.equal(isNavActive("/org/members", "/org/members"), true);
  assert.equal(orgSectionFromPath("/org/keys", ""), "keys");
  assert.equal(orgSectionFromPath("/org", "#profiles"), "profiles");
});
