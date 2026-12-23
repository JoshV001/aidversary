#!/usr/bin/env node
import { parseArgs } from "node:util";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function main() {
  const { values } = parseArgs({
    options: {
      "api-url": { type: "string" },
      "org-id": { type: "string" },
      name: { type: "string" },
      "expected-count": { type: "string" },
      apply: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log("Usage: node scripts/archive-mission-drafts.mjs --api-url <loopback API origin> --org-id <uuid> --name <exact name> --expected-count <count> [--apply]");
    console.log("Read AIDVERSARY_ARCHIVE_TOKEN from the environment. Without --apply the script only lists matching drafts.");
    return;
  }
  const { "api-url": apiUrl, "org-id": orgId, name, "expected-count": countArg, apply } = values;
  const count = Number(countArg);
  const token = process.env.AIDVERSARY_ARCHIVE_TOKEN;
  if (!apiUrl || !orgId || !uuid.test(orgId) || !name?.trim() || !/^[1-9]\d*$/.test(countArg ?? "") || !Number.isSafeInteger(count) || !token) {
    throw new Error("Provide an API origin, org UUID, exact mission name, positive expected count, and AIDVERSARY_ARCHIVE_TOKEN. See --help.");
  }
  const base = new URL(apiUrl);
  if (!["http:", "https:"].includes(base.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) ||
      base.username || base.password || base.pathname !== "/" || base.search || base.hash) {
    throw new Error("--api-url must be a loopback HTTP(S) origin.");
  }
  async function request(path, body) {
    const response = await fetch(new URL(path, base), {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-org-id": orgId,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`API returned HTTP ${response.status} for ${path}.`);
    return response.json();
  }

  const matches = new Map();
  const seenCursors = new Set();
  let cursor;
  do {
    const query = new URLSearchParams({ archive: "all", limit: "200" });
    if (cursor) query.set("cursor", cursor);
    const page = await request(`/v1/missions?${query}`);
    for (const row of page.items) {
      if (row.orgId !== orgId) throw new Error("Unexpected organization in API response.");
      if (row.status !== "draft" || row.name !== name) continue;
      if (!uuid.test(row.id) || !("archivedAt" in row) || !Number.isFinite(Date.parse(row.updatedAt))) {
        throw new Error("Unexpected mission data; check that the archive migration and API are deployed.");
      }
      matches.set(row.id, row);
    }
    cursor = page.nextCursor;
    if (cursor && seenCursors.has(cursor)) throw new Error("Mission pagination returned a repeated cursor.");
    if (cursor) seenCursors.add(cursor);
  } while (cursor);

  const pending = [];
  for (const row of matches.values()) {
    console.log(`${row.id} ${row.archivedAt ? "already archived" : "would archive"}`);
    if (!row.archivedAt) pending.push(row);
  }
  if (matches.size !== count) throw new Error(`Expected ${count} matching drafts; found ${matches.size}. No writes made.`);
  if (!apply) {
    console.log(`Dry run: ${pending.length} to archive, ${matches.size - pending.length} already archived. No writes made.`);
    return;
  }

  for (const row of pending) {
    const result = await request(`/v1/missions/${row.id}/archive`, {
      expectedDraftName: name,
      expectedUpdatedAt: row.updatedAt,
    });
    if (result.id !== row.id || result.orgId !== orgId || result.name !== name || result.status !== "draft" || !result.archivedAt) {
      throw new Error(`Could not verify the archive of ${row.id}; inspect it before retrying.`);
    }
    console.log(`${row.id} archived`);
  }
  console.log(`Archived ${pending.length} drafts; ${matches.size - pending.length} already archived.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
