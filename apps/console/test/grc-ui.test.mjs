import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("GRC mapping chips and filter helpers", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => vite.close());
  const { MappingChips } = await vite.ssrLoadModule("/src/components/MappingChips.tsx");
  const { matchesMappingFilter, groupMappings } = await vite.ssrLoadModule("/src/lib/grc.ts");

  const mappings = [
    { framework: "owasp-top10-2021", controlId: "A05:2021", source: "auto", basis: ["cwe:CWE-1188"] },
    { framework: "cwe", controlId: "CWE-1188", source: "auto", basis: ["cwe:CWE-1188"] },
  ];
  const frameworks = [{ id: "owasp-top10-2021", shortName: "OWASP Top 10" }];
  const html = renderToStaticMarkup(createElement(MappingChips, { mappings, frameworks, linkFilter: false }));
  assert.match(html, /OWASP Top 10:A05:2021/);
  assert.equal(matchesMappingFilter(mappings, "owasp-top10-2021", "A05:2021"), true);
  assert.equal(matchesMappingFilter(mappings, "owasp-top10-2021", "A01:2021"), false);
  assert.equal(groupMappings(mappings, frameworks).length, 2);

  const { MappingGroups } = await vite.ssrLoadModule("/src/components/MappingGroups.tsx");
  const grouped = renderToStaticMarkup(
    createElement(MappingGroups, { mappings, frameworks, linkFilter: false }),
  );
  assert.match(grouped, /OWASP Top 10/);
  assert.match(grouped, /grc-mapping-group/);
  assert.match(grouped, /A05:2021/);

  const { formatAgentId } = await vite.ssrLoadModule("/src/lib/findingAgents.ts");
  assert.equal(formatAgentId("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1"), "Red agent (lab worker)");
});