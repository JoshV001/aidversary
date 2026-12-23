import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { URL } from "node:url";

const port = Number(process.env.PORT ?? 8090);
const issuer = process.env.ISSUER ?? `http://127.0.0.1:${port}`;
const clientId = process.env.OIDC_CLIENT_ID ?? "aidversary-console";
const audience = process.env.OIDC_AUDIENCE ?? "aidversary-api";
const orgId = process.env.OIDC_ORG_ID ?? "00000000-0000-4000-8000-000000000001";
/** Second local client id accepted for API/MCP automation against the same issuer. */
const extraClientIds = new Set(
  String(process.env.OIDC_EXTRA_CLIENT_IDS ?? "aidversary-mcp,aidversary-smoke")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
extraClientIds.add(clientId);

const users = [
  { id: "admin", sub: "11111111-1111-4111-8111-111111111111", name: "Admin", email: "admin@lab.aidversary.local" },
  { id: "lead", sub: "22222222-2222-4222-8222-222222222222", name: "Lead", email: "lead@lab.aidversary.local" },
  { id: "lead2", sub: "33333333-3333-4333-8333-333333333333", name: "Lead Two", email: "lead2@lab.aidversary.local" },
  { id: "red", sub: "44444444-4444-4444-8444-444444444444", name: "Red", email: "red@lab.aidversary.local" },
  { id: "blue", sub: "55555555-5555-4555-8555-555555555555", name: "Blue", email: "blue@lab.aidversary.local" },
  { id: "validator", sub: "66666666-6666-4666-8666-666666666666", name: "Validator", email: "validator@lab.aidversary.local" },
  { id: "fix", sub: "77777777-7777-4777-8777-777777777777", name: "Fix Evaluator", email: "fix@lab.aidversary.local" },
  { id: "auditor", sub: "88888888-8888-4888-8888-888888888888", name: "Auditor", email: "auditor@lab.aidversary.local" },
];

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "dev";
jwk.alg = "RS256";
jwk.use = "sig";

const codes = new Map();
const accessSessions = new Map();

function b64url(value) {
  return Buffer.from(value).toString("base64url");
}

function signJwt(payload) {
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "dev", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const signingInput = `${header}.${body}`;
  const signature = createSign("RSA-SHA256").update(signingInput).sign(privateKey);
  return `${signingInput}.${b64url(signature)}`;
}

function allowedRedirect(value) {
  try {
    const url = new URL(value);
    const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    return local && (url.port === "8080" || url.port === "5173") && url.pathname === "/callback";
  } catch {
    return false;
  }
}

function send(req, res, status, body, type = "application/json") {
  const origin = req.headers.origin;
  const headers = { "content-type": type };
  if (typeof origin === "string" && (origin.startsWith("http://127.0.0.1:") || origin.startsWith("http://localhost:"))) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-headers"] = "content-type,authorization";
    headers["access-control-allow-methods"] = "GET,POST,OPTIONS";
  }
  res.writeHead(status, headers);
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("error", reject);
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function issueTokens(user, client) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: issuer, sub: user.sub, org_id: orgId, name: user.name, email: user.email, iat: now, exp: now + 3600 };
  const accessToken = signJwt({ ...claims, aud: audience, client_id: client });
  const idToken = signJwt({ ...claims, aud: client });
  accessSessions.set(accessToken, { sub: user.sub, name: user.name, email: user.email, org_id: orgId, exp: now + 3600 });
  return {
    access_token: accessToken,
    id_token: idToken,
    token_type: "Bearer",
    expires_in: 3600,
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", issuer);
  if (req.method === "OPTIONS") {
    send(req, res, 204, "");
    return;
  }
  if (url.pathname === "/.well-known/openid-configuration") {
    send(req, res, 200, {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`,
      end_session_endpoint: `${issuer}/end-session`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "urn:aidversary:params:oauth:grant-type:lab-token"],
      claims_supported: ["sub", "iss", "aud", "exp", "iat", "org_id", "name", "email", "client_id"],
      scopes_supported: ["openid", "profile", "email"],
    });
    return;
  }
  if (url.pathname === "/jwks") {
    send(req, res, 200, { keys: [jwk] });
    return;
  }
  if (url.pathname === "/clients" && req.method === "GET") {
    send(req, res, 200, {
      items: [...extraClientIds].map((id) => ({
        client_id: id,
        token_endpoint_auth_method: "none",
        redirect_uris: id === clientId ? ["http://127.0.0.1:8080/callback", "http://127.0.0.1:5173/callback"] : [],
        note: id === clientId ? "console PKCE" : "lab automation / MCP (lab-token grant)",
      })),
    });
    return;
  }
  if (url.pathname === "/authorize" && req.method === "GET") {
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    const challenge = url.searchParams.get("code_challenge") ?? "";
    const method = url.searchParams.get("code_challenge_method") ?? "";
    const requestClient = url.searchParams.get("client_id") ?? "";
    if (!extraClientIds.has(requestClient) || !allowedRedirect(redirectUri) || method !== "S256" || !challenge) {
      send(req, res, 400, { error: "invalid_request" });
      return;
    }
    const links = users
      .map((user) => {
        const next = new URL("/authorize/complete", issuer);
        for (const [key, value] of url.searchParams) next.searchParams.set(key, value);
        next.searchParams.set("user", user.id);
        return `<li><a href="${next.pathname}${next.search}">${user.name}</a></li>`;
      })
      .join("");
    send(req, res, 200, `<!doctype html><html><body><h1>Local sign-in</h1><ul>${links}</ul></body></html>`, "text/html; charset=utf-8");
    return;
  }
  if (url.pathname === "/authorize/complete" && req.method === "GET") {
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    const user = users.find((item) => item.id === url.searchParams.get("user"));
    if (!user || !allowedRedirect(redirectUri)) {
      send(req, res, 400, { error: "invalid_request" });
      return;
    }
    const code = b64url(Buffer.from(`${user.id}.${Date.now()}.${Math.random()}`));
    codes.set(code, {
      sub: user.sub,
      name: user.name,
      email: user.email,
      challenge: url.searchParams.get("code_challenge"),
      redirectUri,
      clientId: url.searchParams.get("client_id"),
      exp: Date.now() + 5 * 60 * 1000,
    });
    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    const state = url.searchParams.get("state");
    if (state) target.searchParams.set("state", state);
    res.writeHead(302, { location: target.toString() });
    res.end();
    return;
  }
  if (url.pathname === "/token" && req.method === "POST") {
    const raw = await readBody(req);
    const form = new URLSearchParams(raw);
    const grant = form.get("grant_type") ?? "";
    const requestClient = form.get("client_id") ?? "";
    if (!extraClientIds.has(requestClient)) {
      send(req, res, 400, { error: "invalid_client" });
      return;
    }
    if (grant === "urn:aidversary:params:oauth:grant-type:lab-token") {
      const user = users.find((item) => item.id === (form.get("user") ?? "lead"));
      if (!user) {
        send(req, res, 400, { error: "invalid_grant" });
        return;
      }
      send(req, res, 200, issueTokens(user, requestClient));
      return;
    }
    if (grant !== "authorization_code") {
      send(req, res, 400, { error: "unsupported_grant_type" });
      return;
    }
    const code = form.get("code") ?? "";
    const saved = codes.get(code);
    codes.delete(code);
    const verifier = form.get("code_verifier") ?? "";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    if (
      !saved ||
      saved.exp < Date.now() ||
      saved.challenge !== challenge ||
      saved.redirectUri !== form.get("redirect_uri") ||
      saved.clientId !== requestClient
    ) {
      send(req, res, 400, { error: "invalid_grant" });
      return;
    }
    const user = users.find((item) => item.sub === saved.sub);
    send(req, res, 200, issueTokens(user ?? { sub: saved.sub, name: saved.name, email: saved.email }, requestClient));
    return;
  }
  if (url.pathname === "/userinfo" && req.method === "GET") {
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    const session = accessSessions.get(token);
    if (!session || session.exp < Math.floor(Date.now() / 1000)) {
      send(req, res, 401, { error: "invalid_token" });
      return;
    }
    send(req, res, 200, {
      sub: session.sub,
      name: session.name,
      email: session.email,
      org_id: session.org_id,
    });
    return;
  }
  if (url.pathname === "/end-session" && (req.method === "GET" || req.method === "POST")) {
    const postLogout = url.searchParams.get("post_logout_redirect_uri") ?? "http://127.0.0.1:8080/";
    try {
      const target = new URL(postLogout);
      if (target.hostname !== "127.0.0.1" && target.hostname !== "localhost") {
        send(req, res, 400, { error: "invalid_request" });
        return;
      }
      res.writeHead(302, { location: target.toString() });
      res.end();
    } catch {
      send(req, res, 400, { error: "invalid_request" });
    }
    return;
  }
  send(req, res, 404, { error: "not_found" });
});

server.listen(port, "0.0.0.0", () => {
  process.stdout.write(`dev issuer listening on ${issuer}\n`);
});
