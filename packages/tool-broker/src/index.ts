import { spawnSync } from "node:child_process";
import { createHmac, createPublicKey, createVerify, randomUUID, timingSafeEqual, type JsonWebKey } from "node:crypto";
import { existsSync } from "node:fs";

export const IMPACT_TIERS = ["observe", "prove", "remediate"] as const;
export type ImpactTier = (typeof IMPACT_TIERS)[number];

const TOOLS: Record<string, Record<ImpactTier, string[]>> = {
  red_operator: {
    observe: ["dns.resolve", "http.get"],
    prove: ["dns.resolve", "http.get", "http.request"],
    remediate: ["dns.resolve", "http.get", "http.request", "change.propose"],
  },
};

const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const MAX_REQUEST_BODY = 8192;

export function toolAllowlists(): Record<string, Record<ImpactTier, string[]>> {
  return structuredClone(TOOLS);
}

export function toolsForTier(tier: ImpactTier, role = "red_operator"): string[] {
  return [...(TOOLS[role]?.[tier] ?? [])];
}

export function isImpactTier(value: unknown): value is ImpactTier {
  return typeof value === "string" && (IMPACT_TIERS as readonly string[]).includes(value);
}

export type WorkerClaims = {
  missionId: string;
  role: "red_operator";
  tier: ImpactTier;
  exp: number;
  jti: string;
};

export type ToolRequest = { tool: string; args?: Record<string, string> };

export type ToolDecision = { allow: boolean; reason: string; host?: string };

const TRUST_DOMAIN = "aidversary.local";

const nowSeconds = () => Math.floor(Date.now() / 1000);

function decodeSegment<T>(segment: string): T {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as T;
}

function signEnvelope(secret: string, body: object): string {
  const encoded = Buffer.from(JSON.stringify(body)).toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

/** Verified, parsed `encoded.signature` body, or null on bad signature / JSON / non-object. */
function openEnvelope<T>(secret: string, token: string): T | null {
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return null;
  const expected = createHmac("sha256", secret).update(encoded).digest("base64url");
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const body = decodeSegment<unknown>(encoded);
    return body && typeof body === "object" ? (body as T) : null;
  } catch {
    return null;
  }
}

export function issueWorkerToken(secret: string, claims: Omit<WorkerClaims, "jti" | "exp"> & { ttlSeconds?: number }): string {
  const body: WorkerClaims = {
    missionId: claims.missionId,
    role: claims.role,
    tier: claims.tier,
    exp: nowSeconds() + (claims.ttlSeconds ?? 900),
    jti: randomUUID(),
  };
  return signEnvelope(secret, body);
}

export function verifyWorkerToken(secret: string, token: string): WorkerClaims | null {
  const claims = openEnvelope<WorkerClaims>(secret, token);
  if (!claims || claims.role !== "red_operator" || !isImpactTier(claims.tier)) return null;
  if (!claims.missionId || claims.exp * 1000 <= Date.now()) return null;
  return claims;
}

export function decideTool(input: {
  claims: WorkerClaims;
  request: ToolRequest;
  destinations: Array<{ host?: string; value: string; port?: number }>;
  paused: boolean;
  revoked: boolean;
  toolCalls: number;
  maxToolCalls: number;
  /** Compiled mission policy tools. When present, the tool must also be in this list. */
  policyTools?: string[];
}): ToolDecision {
  if (input.revoked) return { allow: false, reason: "worker token revoked" };
  if (input.paused) return { allow: false, reason: "mission is paused" };
  if (input.toolCalls >= input.maxToolCalls) return { allow: false, reason: "tool budget exhausted" };
  const allowed = TOOLS[input.claims.role]?.[input.claims.tier] ?? [];
  if (!allowed.includes(input.request.tool)) {
    return { allow: false, reason: `tool is outside the ${input.claims.tier} allowlist` };
  }
  if (input.policyTools && !input.policyTools.includes(input.request.tool)) {
    return { allow: false, reason: "tool is outside the compiled policy" };
  }
  const target = targetOf(input.request);
  if (!target) return { allow: false, reason: "tool is missing a destination" };
  const { host, port } = target;
  const matches = input.destinations.filter(
    (destination) => destination.host?.toLowerCase() === host || destination.value.toLowerCase() === host,
  );
  if (!matches.length) return { allow: false, reason: "destination is outside the compiled scope", host };
  // A destination without a compiled port allows no port: the scope must name host:port.
  if (port !== undefined && !matches.some((destination) => destination.port === port)) {
    return { allow: false, reason: "port is outside the compiled scope", host };
  }
  return { allow: true, reason: "allowed", host };
}

export type CapabilityClaims = {
  spiffeId: string;
  missionId: string;
  tool: string;
  operation: string;
  resource: string;
  tier: ImpactTier;
  exp: number;
  budget: number;
  delegatable: false;
  jti: string;
};

export function issueCapabilityToken(
  secret: string,
  claims: Omit<CapabilityClaims, "jti" | "exp" | "spiffeId" | "delegatable"> & { ttlSeconds?: number },
): string {
  const body: CapabilityClaims = {
    spiffeId: missionSpiffeId(claims.missionId),
    missionId: claims.missionId,
    tool: claims.tool,
    operation: claims.operation,
    resource: claims.resource,
    tier: claims.tier,
    exp: nowSeconds() + (claims.ttlSeconds ?? 900),
    budget: claims.budget,
    delegatable: false,
    jti: randomUUID(),
  };
  return signEnvelope(secret, body);
}

export function narrowCapabilityToken(secret: string, parentToken: string, child: { tool: string; operation: string; resource: string; budget: number; ttlSeconds: number }): string {
  const parent = verifyCapabilityToken(secret, parentToken, "", new Set());
  if (!parent) throw new Error("parent capability is not valid");
  if (child.budget > parent.budget) throw new Error("child budget is wider than the parent");
  if (child.ttlSeconds <= 0 || child.ttlSeconds > parent.exp - nowSeconds()) {
    throw new Error("child ttl is wider than the parent");
  }
  if (child.tool !== parent.tool || child.resource !== parent.resource) throw new Error("child capability is not narrower");
  const body: CapabilityClaims = {
    ...parent,
    operation: child.operation,
    budget: child.budget,
    exp: nowSeconds() + child.ttlSeconds,
    delegatable: false,
    jti: randomUUID(),
  };
  return signEnvelope(secret, body);
}

export function verifyCapabilityToken(secret: string, token: string, missionId: string, revoked: ReadonlySet<string>): CapabilityClaims | null {
  const claims = openEnvelope<CapabilityClaims>(secret, token);
  if (!claims || claims.delegatable !== false) return null;
  if (claims.spiffeId !== missionSpiffeId(claims.missionId)) return null;
  if (missionId && claims.missionId !== missionId) return null;
  if (revoked.has(claims.jti)) return null;
  if (claims.exp * 1000 <= Date.now()) return null;
  return claims;
}

export type SpiffeJwks = { keys: Array<JsonWebKey & { kid?: string; use?: string; alg?: string }> };

export type SpiffeVerifyOptions = {
  audience: string;
  trustDomain: string;
  /** Mission/workload SPIFFE IDs killed or otherwise invalidated. */
  revokedSpiffeIds?: ReadonlySet<string>;
  /** Specific JWT-SVID jtis invalidated on kill or cache flush. */
  revokedJtis?: ReadonlySet<string>;
};

const revokedSpiffeIds = new Set<string>();
const revokedJwtJtis = new Set<string>();

function missionSpiffeId(missionId: string, trustDomain = TRUST_DOMAIN): string {
  return `spiffe://${trustDomain}/mission/${missionId}`;
}

/** Soften SPIRE's cached JWT gap: kill marks the mission identity revoked in-process. */
export function revokeMissionSpiffe(missionId: string, trustDomain = TRUST_DOMAIN): string {
  const id = missionSpiffeId(missionId, trustDomain);
  revokedSpiffeIds.add(id);
  return id;
}

export function revokeSpiffeJwt(jti: string): void {
  if (jti) revokedJwtJtis.add(jti);
}

export function clearSpiffeRevocations(): void {
  revokedSpiffeIds.clear();
  revokedJwtJtis.clear();
}

export function verifySpiffeJwt(
  token: string,
  jwks: SpiffeJwks,
  options: SpiffeVerifyOptions,
): { spiffeId: string; jti: string | null } | null {
  const [encodedHeader, encodedPayload, encodedSignature] = token.split(".");
  if (!encodedHeader || !encodedPayload || !encodedSignature) return null;
  let header: { alg?: string; kid?: string };
  let payload: { sub?: string; aud?: string | string[]; exp?: number; iss?: string; jti?: string };
  try {
    header = decodeSegment(encodedHeader);
    payload = decodeSegment(encodedPayload);
  } catch {
    return null;
  }
  const audiences = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!audiences.includes(options.audience)) return null;
  if (!payload.sub?.startsWith(`spiffe://${options.trustDomain}/`)) return null;
  if (typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) return null;
  const jti = typeof payload.jti === "string" ? payload.jti : null;
  const revokedIds = options.revokedSpiffeIds ?? revokedSpiffeIds;
  const revokedJtis = options.revokedJtis ?? revokedJwtJtis;
  if (revokedIds.has(payload.sub)) return null;
  if (jti && revokedJtis.has(jti)) return null;
  const keys = jwks.keys.filter((key) => !header.kid || key.kid === header.kid);
  const data = Buffer.from(`${encodedHeader}.${encodedPayload}`);
  const signature = Buffer.from(encodedSignature, "base64url");
  for (const jwk of keys) {
    try {
      const key = createPublicKey({ key: jwk, format: "jwk" });
      const algorithm = header.alg === "RS256" ? "RSA-SHA256" : "sha256";
      const verifier = createVerify(algorithm);
      verifier.update(data);
      verifier.end();
      const verified = header.alg === "ES256" ? verifier.verify({ key, dsaEncoding: "ieee-p1363" }, signature) : verifier.verify(key, signature);
      if (verified) return { spiffeId: payload.sub, jti };
    } catch {
      continue;
    }
  }
  return null;
}

export function issueCapabilityFromSvid(
  secret: string,
  svid: string,
  jwks: SpiffeJwks,
  claims: Omit<CapabilityClaims, "jti" | "exp" | "spiffeId" | "delegatable"> & { ttlSeconds?: number },
): string {
  const identity = verifySpiffeJwt(svid, jwks, { audience: SPIFFE_AUDIENCE, trustDomain: TRUST_DOMAIN });
  const expected = missionSpiffeId(claims.missionId);
  if (!identity || identity.spiffeId !== expected) throw new Error("SPIFFE identity does not match the mission");
  return issueCapabilityToken(secret, claims);
}

function targetOf(request: ToolRequest): { host: string; port?: number } | null {
  if (request.tool === "dns.resolve") {
    const name = request.args?.name?.trim().toLowerCase();
    return name ? { host: name } : null;
  }
  if (request.tool === "http.get") {
    if (request.args?.method && request.args.method.toUpperCase() !== "GET") return null;
    return httpTarget(request.args?.url);
  }
  if (request.tool === "http.request") {
    const method = (request.args?.method ?? "GET").toUpperCase();
    if (!HTTP_METHODS.has(method)) return null;
    if ((request.args?.body ?? "").length > MAX_REQUEST_BODY) return null;
    return httpTarget(request.args?.url);
  }
  if (request.tool === "change.propose") {
    if (request.args?.url) return httpTarget(request.args.url);
    const name = request.args?.name?.trim().toLowerCase();
    return name ? { host: name } : null;
  }
  return null;
}

function httpTarget(raw: string | undefined): { host: string; port?: number } | null {
  try {
    const url = new URL(raw ?? "");
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    return { host: url.hostname.replace(/^\[|\]$/g, ""), port };
  } catch {
    return null;
  }
}

export function httpRequestMethod(args: Record<string, string> | undefined): string | null {
  const method = (args?.method ?? "GET").toUpperCase();
  return HTTP_METHODS.has(method) ? method : null;
}

export type ObserveIdentityMode = "hmac" | "prefer-spiffe" | "spiffe";

export type ObserveIdentity = {
  token: string;
  kind: "hmac-worker-token" | "spiffe-jwt-svid";
  spiffePreferred: boolean;
};

export type SpiffeLocalClient = {
  available(): boolean;
  ensureMissionEntry(missionId: string): boolean;
  fetchJwtSvid(missionId: string, audience?: string): string | null;
  loadJwks(): SpiffeJwks | null;
  deleteMissionEntry(missionId: string): void;
};

export type LocalSpiffeOptions = {
  dataRoot?: string;
  serverBin?: string;
  agentBin?: string;
  trustDomain?: string;
  uid?: number;
};

const SPIFFE_AUDIENCE = "aidversary-tool-broker";
const SPIRE_DEFAULT_ROOT = "/tmp/aidversary-spire";

function runSpire(bin: string, args: string[]): string {
  const result = spawnSync(bin, args, { encoding: "utf8" });
  return `${result.stdout ?? ""}${result.stderr ?? ""}`;
}

export function createLocalSpiffeClient(options: LocalSpiffeOptions = {}): SpiffeLocalClient {
  const dataRoot = options.dataRoot ?? process.env.SPIRE_DATA_ROOT ?? SPIRE_DEFAULT_ROOT;
  const serverBin = options.serverBin ?? process.env.SPIRE_SERVER_BIN ?? "spire-server";
  const agentBin = options.agentBin ?? process.env.SPIRE_AGENT_BIN ?? "spire-agent";
  const trustDomain = options.trustDomain ?? TRUST_DOMAIN;
  const serverSock = `${dataRoot}/server/private/api.sock`;
  const agentSock = `${dataRoot}/agent/public/api.sock`;
  const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);

  return {
    available() {
      return existsSync(serverSock) && existsSync(agentSock);
    },
    ensureMissionEntry(missionId: string) {
      if (!this.available()) return false;
      const spiffeId = missionSpiffeId(missionId, trustDomain);
      const listed = runSpire(serverBin, ["agent", "list", "-socketPath", serverSock]);
      const parent = listed.match(/spiffe:\/\/aidversary\.local\/spire\/agent\/\S+/)?.[0];
      if (!parent) return false;
      const shown = runSpire(serverBin, ["entry", "show", "-socketPath", serverSock, "-spiffeID", spiffeId]);
      if (shown.includes("Entry ID")) return true;
      const created = runSpire(serverBin, [
        "entry",
        "create",
        "-socketPath",
        serverSock,
        "-spiffeID",
        spiffeId,
        "-parentID",
        parent,
        "-selector",
        `unix:uid:${uid}`,
      ]);
      return /Entry ID/i.test(created);
    },
    fetchJwtSvid(missionId: string, audience = SPIFFE_AUDIENCE) {
      if (!this.available()) return null;
      const spiffeId = missionSpiffeId(missionId, trustDomain);
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const fetched = runSpire(agentBin, [
          "api",
          "fetch",
          "jwt",
          "-socketPath",
          agentSock,
          "-audience",
          audience,
          "-spiffeID",
          spiffeId,
        ]);
        const svid = fetched.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/)?.[0];
        if (svid) return svid;
        spawnSync("sleep", ["0.5"]);
      }
      return null;
    },
    loadJwks() {
      if (!this.available()) return null;
      const raw = runSpire(serverBin, ["bundle", "show", "-socketPath", serverSock, "-format", "spiffe"]);
      try {
        const bundle = JSON.parse(raw) as { keys?: SpiffeJwks["keys"] };
        const keys = (bundle.keys ?? []).filter((key) => key.use === "jwt-svid" || !key.use);
        return keys.length ? { keys } : null;
      } catch {
        return null;
      }
    },
    deleteMissionEntry(missionId: string) {
      if (!this.available()) return;
      const spiffeId = missionSpiffeId(missionId, trustDomain);
      const shown = runSpire(serverBin, ["entry", "show", "-socketPath", serverSock, "-spiffeID", spiffeId]);
      const entryId = shown.match(/Entry ID\s*:\s*(\S+)/)?.[1];
      if (entryId) runSpire(serverBin, ["entry", "delete", "-socketPath", serverSock, "-entryID", entryId]);
    },
  };
}

export function parseObserveIdentityMode(value: string | undefined): ObserveIdentityMode {
  if (value === "spiffe" || value === "prefer-spiffe" || value === "hmac") return value;
  return "hmac";
}

export function issueObserveIdentity(
  secret: string,
  claims: Omit<WorkerClaims, "jti" | "exp"> & { ttlSeconds?: number },
  options: { mode?: ObserveIdentityMode; spiffe?: SpiffeLocalClient } = {},
): ObserveIdentity {
  const mode = options.mode ?? "hmac";
  const hmac = (): ObserveIdentity => ({
    token: issueWorkerToken(secret, claims),
    kind: "hmac-worker-token",
    spiffePreferred: false,
  });
  if (mode === "hmac") return hmac();
  const client = options.spiffe ?? createLocalSpiffeClient();
  if (!client.available()) {
    if (mode === "spiffe") throw new Error("SPIRE is not available");
    return hmac();
  }
  if (!client.ensureMissionEntry(claims.missionId)) {
    if (mode === "spiffe") throw new Error("SPIRE mission entry failed");
    return hmac();
  }
  const svid = client.fetchJwtSvid(claims.missionId);
  if (!svid) {
    if (mode === "spiffe") throw new Error("SPIRE JWT-SVID fetch failed");
    return hmac();
  }
  const jwks = client.loadJwks();
  const verified = jwks
    ? verifySpiffeJwt(svid, jwks, { audience: SPIFFE_AUDIENCE, trustDomain: TRUST_DOMAIN })
    : null;
  if (!verified || verified.spiffeId !== missionSpiffeId(claims.missionId)) {
    if (mode === "spiffe") throw new Error("SPIRE JWT-SVID did not verify");
    return hmac();
  }
  return { token: svid, kind: "spiffe-jwt-svid", spiffePreferred: true };
}

export function verifyObserveToken(
  secret: string,
  token: string,
  options: { jwks?: SpiffeJwks | null; audience?: string; trustDomain?: string } = {},
): WorkerClaims | null {
  const parts = token.split(".");
  if (parts.length === 3 && options.jwks) {
    const identity = verifySpiffeJwt(token, options.jwks, {
      audience: options.audience ?? SPIFFE_AUDIENCE,
      trustDomain: options.trustDomain ?? TRUST_DOMAIN,
    });
    if (!identity) return null;
    const match = /^spiffe:\/\/[^/]+\/mission\/([0-9a-fA-F-]{36})$/.exec(identity.spiffeId);
    if (!match) return null;
    let exp = nowSeconds() + 900;
    try {
      const payload = decodeSegment<{ exp?: number }>(parts[1]);
      if (typeof payload.exp === "number") exp = payload.exp;
    } catch {
      return null;
    }
    return {
      missionId: match[1],
      role: "red_operator",
      tier: "observe",
      exp,
      jti: identity.jti ?? match[1],
    };
  }
  return verifyWorkerToken(secret, token);
}
