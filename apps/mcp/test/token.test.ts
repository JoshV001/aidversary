import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiClient, loadMcpConfig } from "../src/client";
import { endpointTokenProvider } from "../src/token";

function tokenResponse(token: string, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ access_token: token, ...extra }), { status: 200 });
}

describe("token provider", () => {
  it("caches until near expiry, then mints again", async () => {
    let clock = 1_000_000;
    let calls = 0;
    const provider = endpointTokenProvider({
      url: "http://idp/token",
      form: "grant_type=client_credentials&client_id=x",
      now: () => clock,
      fetchImpl: (async () => tokenResponse(`tok-${++calls}`, { expires_in: 300 })) as typeof fetch,
    });
    expect(await provider.get()).toBe("tok-1");
    expect(await provider.get()).toBe("tok-1");
    clock += 250_000;
    expect(await provider.get()).toBe("tok-2");
    provider.invalidate();
    expect(await provider.get()).toBe("tok-3");
  });

  it("rotates refresh tokens and shares one in-flight mint", async () => {
    const bodies: string[] = [];
    const provider = endpointTokenProvider({
      url: "http://idp/token",
      form: "grant_type=refresh_token&refresh_token=r1",
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return tokenResponse(`tok-${bodies.length}`, { expires_in: 1, refresh_token: `r${bodies.length + 1}` });
      }) as typeof fetch,
    });
    const [a, b] = await Promise.all([provider.get(), provider.get()]);
    expect(a).toBe(b);
    expect(bodies).toHaveLength(1);
    await provider.get();
    expect(bodies[1]).toContain("refresh_token=r2");
  });

  it("surfaces endpoint failures without leaking the form", async () => {
    const provider = endpointTokenProvider({
      url: "http://idp/token",
      form: "grant_type=refresh_token&refresh_token=secret",
      fetchImpl: (async () => new Response("no", { status: 400 })) as typeof fetch,
    });
    await expect(provider.get()).rejects.toThrow(/400/);
    await expect(provider.get()).rejects.not.toThrow(/secret/);
  });

  it("builds a minting config from env", () => {
    const config = loadMcpConfig({ AIDVERSARY_TOKEN_URL: "http://idp/token", AIDVERSARY_TOKEN_FORM: "grant_type=x" });
    expect(config.tokenProvider).toBeDefined();
    expect(() => loadMcpConfig({})).toThrow(/AIDVERSARY_TOKEN_URL/);
  });
});

describe("api client with a minting provider", () => {
  let base = "";
  let server: ReturnType<typeof createServer>;
  const accepted = new Set<string>();
  let minted = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/token") {
        minted += 1;
        const token = `fresh-${minted}`;
        accepted.add(token);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ access_token: token, expires_in: 3600 }));
        return;
      }
      const ok = accepted.has((req.headers.authorization ?? "").replace("Bearer ", ""));
      res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify(ok ? { items: [] } : { error: { code: "UNAUTHORIZED", message: "expired" } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => void server.close());

  it("re-mints once when the API rejects a cached token", async () => {
    const config = loadMcpConfig({ AIDVERSARY_API_URL: base, AIDVERSARY_TOKEN_URL: `${base}/token`, AIDVERSARY_TOKEN_FORM: "grant_type=x" });
    const client = new ApiClient(config);
    await client.request("GET", "/v1/missions");
    expect(minted).toBe(1);
    accepted.clear();
    await client.request("GET", "/v1/missions");
    expect(minted).toBe(2);
  });
});
