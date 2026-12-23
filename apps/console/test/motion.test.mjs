import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("staggerDelay uses capped platform cadence", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => vite.close());
  const { staggerDelay } = await vite.ssrLoadModule("/src/lib/motion.ts");
  assert.deepEqual(staggerDelay(0), { animationDelay: "0ms" });
  assert.deepEqual(staggerDelay(3), { animationDelay: "90ms" });
  assert.deepEqual(staggerDelay(20), { animationDelay: "240ms" });
  assert.deepEqual(staggerDelay(12, 22, 10), { animationDelay: "220ms" });
});
