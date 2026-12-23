import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiClient, loadMcpConfig } from "../src/client";
import { createMcpServer, sanitizeEvidence } from "../src/server";

describe("aidversary mcp helpers", () => {
  it("requires a bearer token in config", () => {
    expect(() => loadMcpConfig({ AIDVERSARY_API_URL: "http://127.0.0.1:3000" })).toThrow(/AIDVERSARY_ACCESS_TOKEN/);
    expect(loadMcpConfig({ AIDVERSARY_ACCESS_TOKEN: "tok", AIDVERSARY_ORG_ID: "org" }).token).toBe("tok");
  });

  it("scrubs exploit step arrays from evidence payloads", () => {
    const cleaned = sanitizeEvidence({
      items: [{ id: "1", steps: [{ ordinal: 0, action: "http.get" }], title: "lab" }],
    }) as { items: Array<{ steps: string; title: string }> };
    expect(cleaned.items[0]?.steps).toMatch(/redacted/);
    expect(cleaned.items[0]?.title).toBe("lab");
  });

  it("registers core tools on the MCP server", () => {
    const server = createMcpServer({
      apiUrl: "http://127.0.0.1:9",
      token: "test",
      orgId: "00000000-0000-4000-8000-000000000001",
    });
    expect(server).toBeTruthy();
  });
});

describe("api client against a stub control plane", () => {
  let base = "";
  let close: () => Promise<void>;

  beforeAll(async () => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const auth = req.headers.authorization;
      const org = req.headers["x-org-id"];
      if (auth !== "Bearer good" || org !== "org-1") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "nope" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items: [{ id: "m1", name: "Lab" }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
    close = () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
  });

  afterAll(async () => {
    await close();
  });

  it("forwards bearer + org and surfaces API errors", async () => {
    const ok = new ApiClient({ apiUrl: base, token: "good", orgId: "org-1" });
    await expect(ok.request("GET", "/v1/missions")).resolves.toMatchObject({ items: [{ id: "m1" }] });
    const bad = new ApiClient({ apiUrl: base, token: "bad", orgId: "org-1" });
    await expect(bad.request("GET", "/v1/missions")).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
  });
});
