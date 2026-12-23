import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  clearSpiffeRevocations,
  issueCapabilityFromSvid,
  revokeMissionSpiffe,
  verifyCapabilityToken,
  verifySpiffeJwt,
  type SpiffeJwks,
} from "../src/index";

const live = process.env.SPIRE_LIVE === "1";
const secret = "worker-token-secret-test";
const serverSock = "/tmp/aidversary-spire/server/private/api.sock";
const agentSock = "/tmp/aidversary-spire/agent/public/api.sock";

function spire(bin: "spire-server" | "spire-agent", args: string[]): string {
  const result = spawnSync(bin, args, { encoding: "utf8" });
  return `${result.stdout ?? ""}${result.stderr ?? ""}`;
}

describe.skipIf(!live)("SPIRE capability issuance", () => {
  it("issues a capability from a JWT-SVID and revocation drops it", () => {
    const mission = randomUUID();
    const parent = spire("spire-server", ["agent", "list", "-socketPath", serverSock]).match(/spiffe:\/\/aidversary\.local\/spire\/agent\/\S+/)?.[0];
    expect(parent).toBeTruthy();
    const created = spire("spire-server", [
      "entry",
      "create",
      "-socketPath",
      serverSock,
      "-spiffeID",
      `spiffe://aidversary.local/mission/${mission}`,
      "-parentID",
      parent ?? "",
      "-selector",
      `unix:uid:${process.getuid()}`,
    ]);
    const entryId = created.match(/Entry ID\s*:\s*(\S+)/)?.[1];
    expect(entryId).toBeTruthy();
    let fetched = "";
    for (let attempt = 0; attempt < 20 && !fetched.includes("eyJ"); attempt += 1) {
      fetched = spire("spire-agent", [
        "api",
        "fetch",
        "jwt",
        "-socketPath",
        agentSock,
        "-audience",
        "aidversary-tool-broker",
        "-spiffeID",
        `spiffe://aidversary.local/mission/${mission}`,
      ]);
      if (!fetched.includes("eyJ")) execFileSync("sleep", ["1"]);
    }
    const svid = fetched.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/)?.[0] ?? "";
    expect(svid).not.toBe("");
    const bundle = JSON.parse(spire("spire-server", ["bundle", "show", "-socketPath", serverSock, "-format", "spiffe"])) as {
      keys: Array<{ use?: string; kid?: string; kty?: string; crv?: string; x?: string; y?: string }>;
    };
    const jwks: SpiffeJwks = { keys: bundle.keys.filter((key) => key.use === "jwt-svid") };
    const token = issueCapabilityFromSvid(secret, svid, jwks, {
      missionId: mission,
      tool: "dns.resolve",
      operation: "resolve",
      resource: "aidversary-directory",
      tier: "observe",
      budget: 1,
    });
    const claims = verifyCapabilityToken(secret, token, mission, new Set());
    expect(claims?.spiffeId).toBe(`spiffe://aidversary.local/mission/${mission}`);
    expect(verifyCapabilityToken(secret, token, "dddddddd-dddd-4ddd-8ddd-ddddddddddd1", new Set())).toBeNull();
    const deleted = spire("spire-server", ["entry", "delete", "-socketPath", serverSock, "-entryID", entryId ?? ""]);
    expect(deleted).not.toMatch(/Error|Unknown/);
    const shown = spire("spire-server", ["entry", "show", "-socketPath", serverSock, "-spiffeID", `spiffe://aidversary.local/mission/${mission}`]);
    expect(shown).not.toMatch(entryId ?? "missing-entry");
    expect(verifyCapabilityToken(secret, token, mission, new Set([claims?.jti ?? ""]))).toBeNull();
    // Cached JWT-SVID still verifies cryptographically after entry delete — kill revocation closes that gap.
    clearSpiffeRevocations();
    expect(
      verifySpiffeJwt(svid, jwks, { audience: "aidversary-tool-broker", trustDomain: "aidversary.local" })?.spiffeId,
    ).toContain(mission);
    revokeMissionSpiffe(mission);
    expect(verifySpiffeJwt(svid, jwks, { audience: "aidversary-tool-broker", trustDomain: "aidversary.local" })).toBeNull();
    clearSpiffeRevocations();
  });
});
