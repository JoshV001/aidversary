import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { decodeSecretsKey, type AppConfig } from "@aidversary/shared";
import { createApp } from "../src/create-app";
import { PrismaService } from "../src/prisma.service";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";

function captureStdout(): { text: () => string; restore: () => void } {
  const chunks: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return original(chunk as never, ...(args as never[]));
  }) as typeof process.stdout.write;
  return {
    text: () => chunks.join(""),
    restore: () => {
      process.stdout.write = original;
    },
  };
}

function extractBootstrapKey(output: string): string {
  const match = output.match(/API process output\.\n([A-Za-z0-9_-]+)\n/);
  if (!match?.[1]) throw new Error("first-launch key was not printed");
  return match[1];
}

describe("local first-launch auth", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let bootstrapKey = "";

  beforeAll(async () => {
    assertTestDatabase();
    if (!process.env.DATABASE_URL || !process.env.SECRETS_KEY) {
      throw new Error("DATABASE_URL and SECRETS_KEY are required");
    }
    const captured = captureStdout();
    const config: AppConfig = {
      DATABASE_URL: process.env.DATABASE_URL,
      SECRETS_KEY: process.env.SECRETS_KEY,
      secretsKey: decodeSecretsKey(process.env.SECRETS_KEY),
      OIDC_ISSUER: "http://127.0.0.1:9",
      OIDC_AUDIENCE: "aidversary-api",
      OIDC_CLIENT_ID: "aidversary-console",
      SERVICE_JWT_SECRET: "test-service-jwt-secret",
      SERVICE_JWT_ISSUER: "aidversary-internal",
      SERVICE_JWT_AUDIENCE: "aidversary-api-internal",
      PORT: 3000,
      CONSOLE_ORIGIN: "http://127.0.0.1:8080",
      SEED_DEV: "false",
      AUTH_MODE: "local",
      LOCAL_AUTH_ORG_ID: "00000000-0000-4000-8000-000000000099",
      LOCAL_AUTH_ORG_NAME: "Auth Lab",
    };
    try {
      app = await createApp(config);
      bootstrapKey = extractBootstrapKey(captured.text());
    } finally {
      captured.restore();
    }
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  it("reports that setup is required and never returns the key", async () => {
    const status = await request(app.getHttpServer()).get("/v1/auth/status").expect(200);
    expect(status.body).toEqual({ mode: "local", initialized: false, needsSetup: true });
    expect(JSON.stringify(status.body)).not.toContain(bootstrapKey);
    const stored = await prisma.localAuthInstall.findUnique({ where: { id: "default" } });
    expect(stored?.bootstrapKeyHash).toBeTruthy();
    expect(stored?.bootstrapKeyHash).not.toBe(bootstrapKey);
    expect(stored?.bootstrapKeyCiphertext).toBeTruthy();
    expect(stored?.bootstrapKeyCiphertext).not.toContain(bootstrapKey);
  });

  it("rejects a wrong first-launch key and keeps the install uninitialized", async () => {
    const response = await request(app.getHttpServer())
      .post("/v1/auth/setup")
      .send({ bootstrapKey: "wrong-key", username: "operator", password: "correct-horse" })
      .expect(403);
    expect(response.body.error.message).toMatch(/incorrect/i);
    const status = await request(app.getHttpServer()).get("/v1/auth/status").expect(200);
    expect(status.body.needsSetup).toBe(true);
  });

  it("accepts the printed key, then requires login", async () => {
    await request(app.getHttpServer())
      .post("/v1/auth/setup")
      .send({ bootstrapKey, username: "operator", password: "correct-horse" })
      .expect(200);
    const status = await request(app.getHttpServer()).get("/v1/auth/status").expect(200);
    expect(status.body).toEqual({ mode: "local", initialized: true, needsSetup: false });
    await request(app.getHttpServer()).get("/v1/missions").expect(401);

    const bad = await request(app.getHttpServer())
      .post("/v1/auth/login")
      .send({ username: "operator", password: "wrong-password" })
      .expect(401);
    expect(bad.body.error.message).toMatch(/incorrect/i);

    const login = await request(app.getHttpServer())
      .post("/v1/auth/login")
      .send({ username: "operator", password: "correct-horse" })
      .expect(200);
    expect(login.body.access_token).toEqual(expect.any(String));

    const missions = await request(app.getHttpServer())
      .get("/v1/missions")
      .set("Authorization", `Bearer ${login.body.access_token}`)
      .expect(200);
    expect(missions.body.items).toEqual([]);
  });

  it("does not mint a new key after initialization", async () => {
    const before = await prisma.localAuthInstall.findUnique({ where: { id: "default" } });
    expect(before?.initializedAt).toBeTruthy();
    expect(before?.bootstrapKeyHash).toBeNull();
    const captured = captureStdout();
    try {
      await request(app.getHttpServer()).get("/v1/auth/status").expect(200);
      expect(captured.text()).not.toMatch(/first-launch key/);
    } finally {
      captured.restore();
    }
    const again = await request(app.getHttpServer())
      .post("/v1/auth/setup")
      .send({ bootstrapKey, username: "other", password: "correct-horse" })
      .expect(409);
    expect(again.body.error.message).toMatch(/already initialized/i);
  });
});
