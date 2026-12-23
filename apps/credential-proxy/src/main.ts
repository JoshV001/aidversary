import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createPrismaClient } from "@aidversary/db";
import { interpolate, loadProviderCatalog, providerSpec, resolveRegion, type ProviderSpec } from "@aidversary/model-gateway";
import { decodeSecretsKey, decryptSecret, log } from "@aidversary/shared";
import { Prisma, type PrismaClient } from "@prisma/client";

const PLACEHOLDER = /__[A-Z][A-Z0-9_]*__|\{\{[^{}]+\}\}/g;

export function placeholderNames(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((match) => match[0]);
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

export function collectPlaceholders(body: string, headers: IncomingMessage["headers"]): string[] {
  const names = new Set(placeholderNames(body));
  for (const [key, value] of Object.entries(headers)) {
    if (key === "host" || key === "content-length" || key === "accept" || key === "user-agent" || key === "connection") {
      continue;
    }
    const values = Array.isArray(value) ? value : value ? [value] : [];
    for (const entry of values) {
      for (const name of placeholderNames(entry)) names.add(name);
    }
  }
  return [...names];
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function send(response: ServerResponse, status: number, code: string, message: string, details: Record<string, unknown> = {}): void {
  sendJson(response, status, { error: { code, message, details } });
}

function proxySpec(routeName: string, env: NodeJS.ProcessEnv): { spec: ProviderSpec; host: string; placeholder: string } | undefined {
  const catalog = loadProviderCatalog(env);
  const spec = providerSpec(routeName, catalog);
  if (!spec || spec.protocol === "claude-cli") return undefined;
  const region = resolveRegion(spec, undefined, env);
  const host =
    env[`PROXY_HOST_${routeName.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`]?.trim() ||
    spec.host ||
    (spec.hostTemplate && region ? interpolate(spec.hostTemplate, { region, location: region }) : undefined);
  const placeholder = spec.placeholder ?? `__${routeName.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_KEY__`;
  if (!host) return undefined;
  return { spec, host, placeholder };
}

function substitute(text: string, placeholder: string, secret: string): string {
  return text.split(placeholder).join(secret);
}

function upstreamHeaders(
  request: IncomingMessage,
  spec: ProviderSpec,
  placeholder: string,
  secret: string,
): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(spec.extraHeaders ?? {}) };
  for (const [key, value] of Object.entries(request.headers)) {
    if (!value || key === "host" || key === "content-length" || key.startsWith("x-proxy") || key.startsWith("x-org") || key.startsWith("x-mission") || key === "x-upstream-url") {
      continue;
    }
    headers[key] = substitute(Array.isArray(value) ? value.join(",") : value, placeholder, secret);
  }
  if (spec.auth === "bearer") headers.authorization = `Bearer ${secret}`;
  if (spec.auth === "x-api-key") {
    headers["x-api-key"] = secret;
    headers.authorization = `Bearer ${secret}`;
  }
  if (spec.auth === "x-goog-api-key") headers["x-goog-api-key"] = secret;
  return headers;
}

function scrubUpstream(text: string): string {
  return text.replace(/sk-[A-Za-z0-9_-]{8,}|__[A-Z][A-Z0-9_]*__|\{\{[^{}]+\}\}/g, "[redacted]");
}

export async function handle(request: IncomingMessage, response: ServerResponse, prisma: PrismaClient, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const url = new URL(request.url ?? "/", "http://proxy.internal");
  if (request.method === "GET" && url.pathname === "/healthz") {
    sendJson(response, 200, { ok: true });
    return;
  }
  const body = await readBody(request);
  const routeName = request.headers["x-proxy-route"];
  if (typeof routeName === "string") {
    await forward(request, response, prisma, env, routeName, body);
    return;
  }
  const names = collectPlaceholders(body, request.headers);
  const orgId = request.headers["x-org-id"];
  const missionHeader = request.headers["x-mission-id"];
  const missionId = typeof missionHeader === "string" ? missionHeader : undefined;
  const unsubstituted = names.length > 0;
  if (typeof orgId === "string") {
    await audit(prisma, orgId, unsubstituted ? "proxy.placeholder_refused" : "proxy.refused", { names, method: request.method ?? "GET" }, {
      missionId,
      resourceId: url.pathname,
    });
  }
  if (unsubstituted) {
    send(response, 403, "FORBIDDEN", "Unsubstituted placeholder refused", { names });
    return;
  }
  send(response, 403, "FORBIDDEN", "Credential proxy does not forward requests");
}

async function forward(
  request: IncomingMessage,
  response: ServerResponse,
  prisma: PrismaClient,
  env: NodeJS.ProcessEnv,
  routeName: string,
  body: string,
): Promise<void> {
  const resolved = proxySpec(routeName, env);
  const upstreamHeader = request.headers["x-upstream-url"];
  const orgHeader = request.headers["x-org-id"];
  const orgId = typeof orgHeader === "string" ? orgHeader : "";
  if (!resolved || typeof upstreamHeader !== "string" || !orgId) {
    send(response, 403, "FORBIDDEN", "Proxy route is not allowed");
    return;
  }
  const { spec, host: expectedHost, placeholder } = resolved;
  let target: URL;
  try {
    target = new URL(upstreamHeader);
  } catch {
    send(response, 403, "FORBIDDEN", "Proxy route is not allowed");
    return;
  }
  if (target.hostname !== expectedHost) {
    send(response, 403, "FORBIDDEN", "Upstream is outside the proxy route");
    return;
  }
  const names = collectPlaceholders(body, request.headers);
  if (names.some((name) => name !== placeholder)) {
    await audit(prisma, orgId, "proxy.placeholder_refused", { names, route: routeName });
    send(response, 403, "FORBIDDEN", "Placeholder is not on this route", { names });
    return;
  }
  const aliases = [routeName, spec.id, ...(spec.aliases ?? [])];
  const stored = await prisma.providerKey.findFirst({ where: { orgId, providerId: { in: [...new Set(aliases)] } } });
  if (!stored || !env.SECRETS_KEY) {
    await audit(prisma, orgId, "proxy.vault_miss", { route: routeName });
    send(response, 403, "FORBIDDEN", "Vault is missing the provider key");
    return;
  }
  const secret = decryptSecret(decodeSecretsKey(env.SECRETS_KEY), stored.ciphertext);
  const upstreamBody = substitute(body, placeholder, secret);
  const upstreamUrl = substitute(upstreamHeader, placeholder, secret);
  const upstream = await fetch(upstreamUrl, {
    method: "POST",
    headers: upstreamHeaders(request, spec, placeholder, secret),
    body: upstreamBody,
  });
  const text = scrubUpstream(await upstream.text());
  await audit(prisma, orgId, "proxy.forwarded", { route: routeName, host: target.hostname });
  response.writeHead(upstream.status, { "content-type": "application/json" });
  response.end(text);
}

async function audit(
  prisma: PrismaClient,
  orgId: string,
  action: string,
  payload: Record<string, unknown>,
  target: { missionId?: string; resourceId?: string } = {},
): Promise<void> {
  try {
    await prisma.auditEvent.create({
      data: {
        id: randomUUID(),
        orgId,
        missionId: target.missionId,
        actorType: "system",
        actorId: "credential-proxy",
        action,
        resourceType: "proxy_request",
        resourceId: target.resourceId,
        payload: payload as Prisma.InputJsonValue,
      },
    });
  } catch (error) {
    log("error", "proxy audit failed", { name: error instanceof Error ? error.name : "unknown" });
  }
}

export async function connectVault(databaseUrl: string, secretsKey: string): Promise<PrismaClient> {
  decodeSecretsKey(secretsKey);
  const prisma = createPrismaClient(databaseUrl);
  await prisma.$queryRaw`SELECT 1`;
  return prisma;
}

export async function startProxy(env: NodeJS.ProcessEnv = process.env): Promise<{ close: () => Promise<void> }> {
  if (!env.DATABASE_URL || !env.SECRETS_KEY) {
    throw new Error("DATABASE_URL and SECRETS_KEY are required");
  }
  const prisma = await connectVault(env.DATABASE_URL, env.SECRETS_KEY);
  const server = createServer((request, response) => {
    handle(request, response, prisma, env).catch(() => {
      if (!response.headersSent) send(response, 403, "FORBIDDEN", "Credential proxy refused the request");
    });
  });
  const port = Number(env.PORT ?? 8081);
  await new Promise<void>((resolve) => server.listen(port, "0.0.0.0", resolve));
  log("info", "credential proxy listening", { port });
  return {
    async close() {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await prisma.$disconnect();
    },
  };
}

function invokedDirectly(): boolean {
  try {
    return typeof require !== "undefined" && require.main === module;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  startProxy().catch((error: unknown) => {
    log("error", "credential proxy refused to start", { name: error instanceof Error ? error.name : "unknown" });
    process.exit(1);
  });
}
