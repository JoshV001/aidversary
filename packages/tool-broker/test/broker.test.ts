import { createSign, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  clearSpiffeRevocations,
  decideTool,
  issueCapabilityFromSvid,
  issueCapabilityToken,
  issueObserveIdentity,
  issueWorkerToken,
  narrowCapabilityToken,
  revokeMissionSpiffe,
  revokeSpiffeJwt,
  verifyCapabilityToken,
  verifyObserveToken,
  verifySpiffeJwt,
  verifyWorkerToken,
  type SpiffeLocalClient,
  type WorkerClaims,
} from "../src/index";

const SECRET = "worker-token-secret-test";
const MISSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

function claims(): WorkerClaims {
  const token = issueWorkerToken(SECRET, { missionId: MISSION, role: "red_operator", tier: "observe" });
  const verified = verifyWorkerToken(SECRET, token);
  if (!verified) throw new Error("token did not verify");
  return verified;
}

const destinations = [{ host: "juice-shop", value: "juice-shop", port: 3000 }];

describe("tool broker", () => {
  it("allows observe GET and DNS only for compiled hosts", () => {
    const decision = decideTool({
      claims: claims(),
      request: { tool: "http.get", args: { url: "http://juice-shop:3000/" } },
      destinations,
      paused: false,
      revoked: false,
      toolCalls: 0,
      maxToolCalls: 3,
    });
    expect(decision.allow).toBe(true);
    const dns = decideTool({
      claims: claims(),
      request: { tool: "dns.resolve", args: { name: "juice-shop" } },
      destinations,
      paused: false,
      revoked: false,
      toolCalls: 1,
      maxToolCalls: 3,
    });
    expect(dns.allow).toBe(true);
  });

  it("denies off-allowlist, write, paused, revoked, and over-budget calls", () => {
    const base = {
      claims: claims(),
      destinations,
      paused: false,
      revoked: false,
      toolCalls: 0,
      maxToolCalls: 2,
    };
    expect(decideTool({ ...base, request: { tool: "http.get", args: { url: "http://dvwa/" } } }).allow).toBe(false);
    expect(decideTool({ ...base, request: { tool: "change.propose", args: { url: "http://juice-shop:3000/" } } }).reason).toMatch(/allowlist/);
    expect(decideTool({ ...base, request: { tool: "http.request", args: { url: "http://juice-shop:3000/" } } }).allow).toBe(false);
    expect(decideTool({ ...base, paused: true, request: { tool: "dns.resolve", args: { name: "juice-shop" } } }).reason).toMatch(/paused/);
    expect(decideTool({ ...base, revoked: true, request: { tool: "dns.resolve", args: { name: "juice-shop" } } }).reason).toMatch(/revoked/);
    expect(decideTool({ ...base, toolCalls: 2, request: { tool: "dns.resolve", args: { name: "juice-shop" } } }).reason).toMatch(/budget/);
  });

  it("denies a port outside the compiled host:port allowlist, and port-less destinations for HTTP", () => {
    const base = { claims: claims(), paused: false, revoked: false, toolCalls: 0, maxToolCalls: 10 };
    const get = (url: string, dests: Array<{ host?: string; value: string; port?: number }> = destinations) =>
      decideTool({ ...base, destinations: dests, request: { tool: "http.get", args: { url } } });
    expect(get("http://juice-shop:3000/").allow).toBe(true);
    expect(get("http://juice-shop:8080/").reason).toMatch(/port/);
    expect(get("http://juice-shop/").reason).toMatch(/port/);
    expect(get("https://juice-shop:3000/").allow).toBe(true);
    expect(get("http://juice-shop:3000/", [{ host: "juice-shop", value: "juice-shop" }]).reason).toMatch(/port/);
    const multi = [3000, 3001].map((port) => ({ host: "juice-shop", value: "juice-shop", port }));
    expect(get("http://juice-shop:3001/", multi).allow).toBe(true);
    expect(get("http://JUICE-SHOP:3000/").allow).toBe(true);
    expect(decideTool({ ...base, destinations, request: { tool: "dns.resolve", args: { name: "juice-shop" } } }).allow).toBe(true);
  });

  it("allows prove http.request and remediate change.propose under the same destination guardrails", () => {
    const proveToken = issueWorkerToken(SECRET, { missionId: MISSION, role: "red_operator", tier: "prove" });
    const prove = verifyWorkerToken(SECRET, proveToken);
    expect(prove?.tier).toBe("prove");
    const remediateToken = issueWorkerToken(SECRET, { missionId: MISSION, role: "red_operator", tier: "remediate" });
    const remediate = verifyWorkerToken(SECRET, remediateToken);
    expect(remediate?.tier).toBe("remediate");
    const proveBase = {
      claims: prove!,
      destinations,
      paused: false,
      revoked: false,
      toolCalls: 0,
      maxToolCalls: 10,
      policyTools: ["dns.resolve", "http.get", "http.request"],
    };
    expect(decideTool({ ...proveBase, request: { tool: "http.request", args: { url: "http://juice-shop:3000/", method: "POST" } } }).allow).toBe(true);
    expect(decideTool({ ...proveBase, request: { tool: "change.propose", args: { url: "http://juice-shop:3000/" } } }).allow).toBe(false);
    expect(decideTool({ ...proveBase, request: { tool: "http.request", args: { url: "http://dvwa/", method: "GET" } } }).allow).toBe(false);
    expect(decideTool({ ...proveBase, request: { tool: "http.request", args: { url: "http://juice-shop:8080/", method: "GET" } } }).reason).toMatch(/port/);
    expect(decideTool({ ...proveBase, request: { tool: "http.request", args: { url: "http://juice-shop:3000/", method: "TRACE" } } }).allow).toBe(false);
    const remediateBase = {
      ...proveBase,
      claims: remediate!,
      policyTools: ["dns.resolve", "http.get", "http.request", "change.propose"],
    };
    expect(decideTool({ ...remediateBase, request: { tool: "change.propose", args: { url: "http://juice-shop:3000/", summary: "tighten auth" } } }).allow).toBe(true);
    expect(decideTool({ ...remediateBase, paused: true, request: { tool: "change.propose", args: { url: "http://juice-shop:3000/" } } }).reason).toMatch(/paused/);
    expect(
      decideTool({
        ...remediateBase,
        policyTools: ["dns.resolve", "http.get"],
        request: { tool: "http.request", args: { url: "http://juice-shop:3000/", method: "GET" } },
      }).reason,
    ).toMatch(/compiled policy/);
  });

  it("rejects a tampered token", () => {
    const token = issueWorkerToken(SECRET, { missionId: MISSION, role: "red_operator", tier: "observe" });
    expect(verifyWorkerToken("other-secret-value-xxxx", token)).toBeNull();
    expect(verifyWorkerToken(SECRET, `${token}x`)).toBeNull();
  });

  it("rejects a capability token on the wrong mission and after kill revokes it", () => {
    const missionA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const missionB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
    const token = issueCapabilityToken(SECRET, {
      missionId: missionA,
      tool: "dns.resolve",
      operation: "resolve",
      resource: "aidversary-directory",
      tier: "observe",
      budget: 2,
    });
    const onA = verifyCapabilityToken(SECRET, token, missionA, new Set());
    expect(onA?.spiffeId).toBe(`spiffe://aidversary.local/mission/${missionA}`);
    expect(verifyCapabilityToken(SECRET, token, missionB, new Set())).toBeNull();
    const revoked = new Set<string>([onA?.jti ?? ""]);
    expect(verifyCapabilityToken(SECRET, token, missionA, revoked)).toBeNull();
    expect(() =>
      narrowCapabilityToken(SECRET, token, { tool: "http.get", operation: "get", resource: "other", budget: 1, ttlSeconds: 10 }),
    ).toThrow(/narrower/);
  });

  it("issues a capability only for a SPIFFE identity of the same mission", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const jwk = publicKey.export({ format: "jwk" });
    const mission = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const sign = (sub: string, jti?: string) => {
      const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: "test" })).toString("base64url");
      const payload = Buffer.from(
        JSON.stringify({
          sub,
          aud: "aidversary-tool-broker",
          exp: Math.floor(Date.now() / 1000) + 600,
          iss: "spiffe://aidversary.local",
          ...(jti ? { jti } : {}),
        }),
      ).toString("base64url");
      const data = `${header}.${payload}`;
      const signature = createSign("sha256").update(data).end().sign({ key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
      return `${data}.${signature}`;
    };
    const svid = sign(`spiffe://aidversary.local/mission/${mission}`);
    expect(verifySpiffeJwt(svid, { keys: [{ ...jwk, kid: "test" }] }, { audience: "aidversary-tool-broker", trustDomain: "aidversary.local" })?.spiffeId).toContain(mission);
    const token = issueCapabilityFromSvid(SECRET, svid, { keys: [{ ...jwk, kid: "test" }] }, {
      missionId: mission,
      tool: "dns.resolve",
      operation: "resolve",
      resource: "aidversary-directory",
      tier: "observe",
      budget: 1,
    });
    expect(verifyCapabilityToken(SECRET, token, mission, new Set())?.spiffeId).toContain(mission);
    expect(() =>
      issueCapabilityFromSvid(SECRET, sign("spiffe://aidversary.local/mission/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1"), { keys: [{ ...jwk, kid: "test" }] }, {
        missionId: mission,
        tool: "dns.resolve",
        operation: "resolve",
        resource: "aidversary-directory",
        tier: "observe",
        budget: 1,
      }),
    ).toThrow(/does not match/);
  });

  it("rejects a cached SPIFFE JWT after mission kill revocation", () => {
    clearSpiffeRevocations();
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const jwk = publicKey.export({ format: "jwk" });
    const mission = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
    const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: "test" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        sub: `spiffe://aidversary.local/mission/${mission}`,
        aud: "aidversary-tool-broker",
        exp: Math.floor(Date.now() / 1000) + 600,
        iss: "spiffe://aidversary.local",
        jti: "jwt-svid-1",
      }),
    ).toString("base64url");
    const data = `${header}.${payload}`;
    const signature = createSign("sha256").update(data).end().sign({ key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
    const svid = `${data}.${signature}`;
    const opts = { audience: "aidversary-tool-broker", trustDomain: "aidversary.local" };
    expect(verifySpiffeJwt(svid, { keys: [{ ...jwk, kid: "test" }] }, opts)?.jti).toBe("jwt-svid-1");
    revokeMissionSpiffe(mission);
    expect(verifySpiffeJwt(svid, { keys: [{ ...jwk, kid: "test" }] }, opts)).toBeNull();
    expect(() =>
      issueCapabilityFromSvid(SECRET, svid, { keys: [{ ...jwk, kid: "test" }] }, {
        missionId: mission,
        tool: "dns.resolve",
        operation: "resolve",
        resource: "aidversary-directory",
        tier: "observe",
        budget: 1,
      }),
    ).toThrow(/does not match/);
    clearSpiffeRevocations();
    revokeSpiffeJwt("jwt-svid-1");
    expect(verifySpiffeJwt(svid, { keys: [{ ...jwk, kid: "test" }] }, opts)).toBeNull();
    clearSpiffeRevocations();
  });

  it("prefers a SPIFFE JWT-SVID for observe identity and falls back to HMAC", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const jwk = publicKey.export({ format: "jwk" });
    const mission = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
    const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: "test" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        sub: `spiffe://aidversary.local/mission/${mission}`,
        aud: "aidversary-tool-broker",
        exp: Math.floor(Date.now() / 1000) + 600,
        iss: "spiffe://aidversary.local",
        jti: "observe-svid-1",
      }),
    ).toString("base64url");
    const data = `${header}.${payload}`;
    const signature = createSign("sha256").update(data).end().sign({ key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
    const svid = `${data}.${signature}`;
    const jwks = { keys: [{ ...jwk, kid: "test", use: "jwt-svid" }] };
    const live: SpiffeLocalClient = {
      available: () => true,
      ensureMissionEntry: () => true,
      fetchJwtSvid: () => svid,
      loadJwks: () => jwks,
      deleteMissionEntry: () => undefined,
    };
    const preferred = issueObserveIdentity(SECRET, { missionId: mission, role: "red_operator", tier: "observe" }, {
      mode: "prefer-spiffe",
      spiffe: live,
    });
    expect(preferred.kind).toBe("spiffe-jwt-svid");
    expect(preferred.spiffePreferred).toBe(true);
    expect(verifyObserveToken(SECRET, preferred.token, { jwks })?.missionId).toBe(mission);

    const down: SpiffeLocalClient = {
      available: () => false,
      ensureMissionEntry: () => false,
      fetchJwtSvid: () => null,
      loadJwks: () => null,
      deleteMissionEntry: () => undefined,
    };
    const fallback = issueObserveIdentity(SECRET, { missionId: mission, role: "red_operator", tier: "observe" }, {
      mode: "prefer-spiffe",
      spiffe: down,
    });
    expect(fallback.kind).toBe("hmac-worker-token");
    expect(fallback.spiffePreferred).toBe(false);
    expect(verifyObserveToken(SECRET, fallback.token)?.missionId).toBe(mission);
    expect(() =>
      issueObserveIdentity(SECRET, { missionId: mission, role: "red_operator", tier: "observe" }, { mode: "spiffe", spiffe: down }),
    ).toThrow(/SPIRE is not available/);
  });
});
