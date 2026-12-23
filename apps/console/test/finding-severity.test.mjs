import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("the console keeps every severity, including findings on older pages", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => vite.close());
  const { apiPages } = await vite.ssrLoadModule("/src/api.ts");
  const { listFindingsHubRows, listMissionFindings } = await vite.ssrLoadModule("/src/lib/findingQueries.ts");
  const { FindingsTable } = await vite.ssrLoadModule("/src/components/FindingsTable.tsx");

  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => null } });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
    else delete globalThis.sessionStorage;
  });

  const severities = ["low", "medium", "high", "critical", "info"];
  const fixtures = severities.map((severity, index) => ({
    id: `finding-${index}`,
    missionId: "older",
    status: "candidate",
    title: `Fixture ${index}`,
    severity,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, -index)).toISOString(),
  }));
  const newest = Array.from({ length: 20 }, (_, i) => ({ id: `m-${i}`, name: `Mission ${i}` }));
  const older = { id: "older", name: "Older mission" };
  const page = (items, nextCursor = null) => Response.json({ items, nextCursor });

  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    const cursor = url.searchParams.get("cursor");
    if (url.pathname === "/v1/missions") {
      return cursor === "next+missions" ? page([older]) : page(newest, "next+missions");
    }
    if (url.pathname === "/v1/missions/older/findings") {
      return cursor === "next+findings" ? page(fixtures.slice(3)) : page(fixtures.slice(0, 3), "next+findings");
    }
    if (url.pathname === "/v1/missions/m-0/findings") {
      return Response.json({ error: { message: "Synthetic request failure" } }, { status: 503 });
    }
    if (url.pathname.endsWith("/findings") || url.pathname === "/v1/missions/older/agents") return page([]);
    assert.fail(`Unexpected request: ${url.pathname}`);
  });

  const missions = await apiPages("/v1/missions");
  assert.equal(missions.length, 21);
  assert.deepEqual((await listMissionFindings(older.id)).map(({ severity }) => severity), severities);

  const { rows, error } = await listFindingsHubRows(missions);
  assert.equal(error?.message, "Synthetic request failure");
  assert.deepEqual(rows.map(({ finding }) => finding.severity), severities);
  const html = renderToStaticMarkup(createElement(FindingsTable, { rows, showMission: true }));
  for (const severity of severities) {
    assert.ok(html.includes(`sev-${severity} is-compact`), `Missing ${severity} styling`);
    const label = severity.charAt(0).toUpperCase() + severity.slice(1);
    assert.ok(html.includes(`<strong>${label}</strong>`), `Missing ${label} label`);
  }
});
