import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "@aidversary/db";
import { decodeSecretsKey, encryptSecret } from "@aidversary/shared";
import { startProxy } from "../src/main";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";
import { freePort } from "../../../test-support/net.mjs";

const ORG = "00000000-0000-4000-8000-0000000000bb";
const root = path.resolve(__dirname, "../../..");

function post(
  port: number,
  requestPath: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; json: { error: { code: string; details?: { names?: string[] } } } }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: requestPath,
        method: "POST",
        headers: { "content-length": Buffer.byteLength(body), ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

describe("credential proxy", () => {
  const databaseUrl = process.env.DATABASE_URL;
  const secretsKey = process.env.SECRETS_KEY;
  let close: (() => Promise<void>) | undefined;
  let proxyPort = 0;

  beforeAll(async () => {
    assertTestDatabase();
    if (!databaseUrl || !secretsKey) throw new Error("DATABASE_URL and SECRETS_KEY are required");
    const { execSync } = await import("node:child_process");
    execSync("pnpm --filter @aidversary/db exec prisma migrate deploy", {
      cwd: root,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: "inherit",
    });
    const prisma = createPrismaClient(databaseUrl);
    await prisma.org.upsert({
      where: { id: ORG },
      update: { name: "Proxy lab" },
      create: { id: ORG, name: "Proxy lab" },
    });
    await prisma.$disconnect();
    const started = await startProxy({ ...process.env, DATABASE_URL: databaseUrl, SECRETS_KEY: secretsKey, PORT: String((proxyPort = await freePort())) });
    close = started.close;
  });

  afterAll(async () => {
    await close?.();
  });

  it("refuses an unsubstituted placeholder, audits it, and does not forward", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error("forwarded");
    };
    try {
      const response = await post(
        proxyPort,
        "/v1/chat",
        {
          "content-type": "application/json",
          authorization: "Bearer __OPENAI_KEY__",
          "x-org-id": ORG,
        },
        JSON.stringify({ prompt: "use {{ANTHROPIC_KEY}}" }),
      );
      expect(response.status).toBe(403);
      expect(response.json.error.code).toBe("FORBIDDEN");
      expect(response.json.error.details?.names).toEqual(expect.arrayContaining(["__OPENAI_KEY__", "{{ANTHROPIC_KEY}}"]));
    } finally {
      globalThis.fetch = originalFetch;
    }
    const prisma = createPrismaClient(databaseUrl!);
    const audit = await prisma.auditEvent.findFirst({
      where: { orgId: ORG, action: "proxy.placeholder_refused" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.action).toBe("proxy.placeholder_refused");
    await prisma.$disconnect();
  });

  it("substitutes a route placeholder upstream and scrubs the secret from the caller", async () => {
    let seenAuthorization = "";
    const upstream = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        seenAuthorization = String(req.headers.authorization ?? "");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ echo: seenAuthorization }));
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const port = (upstream.address() as AddressInfo).port;
    const prisma = createPrismaClient(databaseUrl!);
    const secret = "sk-test-provider-key-value";
    await prisma.providerKey.create({
      data: {
        id: randomUUID(),
        orgId: ORG,
        providerId: "openai",
        name: "lab",
        ciphertext: encryptSecret(decodeSecretsKey(secretsKey!), secret),
        createdBy: "22222222-2222-4222-8222-222222222222",
      },
    });
    await prisma.$disconnect();
    const vaultPort = await freePort();
    const started = await startProxy({
      ...process.env,
      DATABASE_URL: databaseUrl,
      SECRETS_KEY: secretsKey,
      PORT: String(vaultPort),
      PROXY_HOST_OPENAI: "127.0.0.1",
    });
    try {
      const response = await post(
        vaultPort,
        "/v1/chat",
        {
          "content-type": "application/json",
          "x-org-id": ORG,
          "x-proxy-route": "openai",
          "x-upstream-url": `http://127.0.0.1:${port}/v1/chat/completions`,
          authorization: "Bearer __OPENAI_KEY__",
        },
        JSON.stringify({ prompt: "Bearer __OPENAI_KEY__" }),
      );
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.json)).not.toContain(secret);
      expect(seenAuthorization).toContain(secret);
      const wrong = await post(
        vaultPort,
        "/v1/chat",
        {
          "content-type": "application/json",
          "x-org-id": ORG,
          "x-proxy-route": "openai",
          "x-upstream-url": `http://127.0.0.1:${port}/v1/chat/completions`,
        },
        JSON.stringify({ prompt: "{{ANTHROPIC_KEY}}" }),
      );
      expect(wrong.status).toBe(403);
    } finally {
      await started.close();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("refuses to start when the vault is unreachable", async () => {
    const child = spawn(process.execPath, ["dist/main.js"], {
      cwd: path.resolve(__dirname, ".."),
      env: {
        ...process.env,
        DATABASE_URL: "postgresql://aidversary:aidversary@127.0.0.1:1/none?connect_timeout=2",
        SECRETS_KEY: secretsKey,
        PORT: String(await freePort()),
      },
    });
    const code = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve(null);
      }, 10000);
      child.on("exit", (exitCode) => {
        clearTimeout(timer);
        resolve(exitCode);
      });
    });
    expect(code).not.toBe(0);
    expect(code).not.toBeNull();
  });
});
