#!/usr/bin/env node
/**
 * Read-only console smoke: sign in through the OIDC issuer, visit every route in
 * routes.json at each viewport, and fail on console errors/warnings, uncaught page
 * errors, failed network requests or non-2xx/3xx API responses. It never clicks
 * mutating controls. All endpoints come from env, nothing is tied to one stack.
 *
 *   CONSOLE_URL               console base URL (required)
 *   SMOKE_SIGNIN_USER         user id on the issuer's picker page (default "lead")
 *   SMOKE_AUTH_LINK_SELECTOR  override for the picker link, default `a[href*="user=<id>"]`
 *   SMOKE_TOKEN               skip sign-in and use this access token
 *   SMOKE_TOKEN_STORAGE_KEY   sessionStorage key holding the token (default "aidversary.access_token")
 *   SMOKE_ROUTES_FILE         alternative routes config (default ./routes.json)
 *   SMOKE_SCREENSHOT_DIR      write one PNG per route/viewport here (optional)
 *   AIDVERSARY_PLAYWRIGHT_PATH  directory whose node_modules contains `playwright`
 *                               (only needed when it is not installed in the repo)
 *   --self-test               launch the browser against an inline page, no stack needed
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;

function loadPlaywright() {
  const bases = [env.AIDVERSARY_PLAYWRIGHT_PATH, here].filter(Boolean);
  for (const base of bases) {
    try {
      return createRequire(path.join(path.resolve(base), "noop.js"))("playwright");
    } catch {
      /* try next */
    }
  }
  throw new Error("playwright is not installed. Install it (`pnpm dlx playwright install chromium`) and set AIDVERSARY_PLAYWRIGHT_PATH to a node_modules parent.");
}

let chromium;
try {
  ({ chromium } = loadPlaywright());
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const config = JSON.parse(readFileSync(env.SMOKE_ROUTES_FILE || path.join(here, "routes.json"), "utf8"));
const ignore = (config.ignoreConsole ?? []).map((pattern) => new RegExp(pattern));
const tokenKey = env.SMOKE_TOKEN_STORAGE_KEY || "aidversary.access_token";

async function observe(page, problems, label) {
  page.on("console", (message) => {
    if (!["error", "warning"].includes(message.type())) return;
    const text = message.text();
    if (!ignore.some((pattern) => pattern.test(text))) problems.push(`${label} console.${message.type()}: ${text.slice(0, 200)}`);
  });
  page.on("pageerror", (error) => problems.push(`${label} pageerror: ${error.message}`));
  page.on("requestfailed", (request) => problems.push(`${label} request failed: ${request.method()} ${request.url()} ${request.failure()?.errorText}`));
  page.on("response", (response) => {
    if (response.url().includes("/v1/") && response.status() >= 400) problems.push(`${label} ${response.status()} ${response.url()}`);
  });
}

async function selfTest(browser) {
  const page = await browser.newPage();
  const problems = [];
  await observe(page, problems, "self-test");
  await page.setContent("<script>console.error('boom')</script><p>ok</p>");
  await page.waitForTimeout(100);
  await browser.close();
  if (problems.length !== 1 || !problems[0].includes("boom")) throw new Error(`self-test did not capture the console error: ${problems}`);
  console.log("self-test ok: browser launches and console errors are captured");
}

async function signIn(browser, base) {
  if (env.SMOKE_TOKEN) return env.SMOKE_TOKEN;
  const user = env.SMOKE_SIGNIN_USER || "lead";
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base + "/");
  const button = page.getByRole("button", { name: /sign in|log in|continue/i }).first();
  if (await button.count()) await button.click();
  await page.locator(env.SMOKE_AUTH_LINK_SELECTOR || `a[href*="user=${user}"]`).first().click({ timeout: 15000 });
  await page.waitForFunction((key) => sessionStorage.getItem(key), tokenKey, { timeout: 15000 });
  const token = await page.evaluate((key) => sessionStorage.getItem(key), tokenKey);
  await context.close();
  return token;
}

const browser = await chromium.launch();
try {
  if (process.argv.includes("--self-test")) {
    await selfTest(browser);
  } else {
    const base = (env.CONSOLE_URL || "").replace(/\/$/, "");
    if (!base) throw new Error("CONSOLE_URL is required");
    const token = await signIn(browser, base);
    if (env.SMOKE_SCREENSHOT_DIR) mkdirSync(env.SMOKE_SCREENSHOT_DIR, { recursive: true });
    const problems = [];
    let visited = 0;
    for (const viewport of config.viewports) {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      await context.addInitScript(([key, value]) => sessionStorage.setItem(key, value), [tokenKey, token]);
      for (const route of config.routes) {
        const page = await context.newPage();
        const label = `[${viewport.name} ${route}]`;
        await observe(page, problems, label);
        const response = await page.goto(base + route, { waitUntil: "networkidle" });
        if (!response || response.status() >= 400) problems.push(`${label} document status ${response?.status()}`);
        if (page.url().includes("/authorize")) problems.push(`${label} redirected to sign-in`);
        if (env.SMOKE_SCREENSHOT_DIR) {
          await page.screenshot({ path: path.join(env.SMOKE_SCREENSHOT_DIR, `${viewport.name}${route.replace(/\//g, "_")}.png`) });
        }
        visited += 1;
        await page.close();
      }
      await context.close();
    }
    const unique = [...new Set(problems)];
    console.log(`visited ${visited} route views, ${unique.length} problem(s)`);
    for (const problem of unique) console.log(` - ${problem}`);
    process.exitCode = unique.length ? 1 : 0;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
}
