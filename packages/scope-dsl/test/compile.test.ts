import { describe, expect, it } from "vitest";
import { assertNetworkPolicy, assertOpenShellPolicy, compileOpenShellPolicy, compileScope, inQuietHours } from "../src/index";

const LEAD_A = "22222222-2222-4222-8222-222222222222";
const LEAD_B = "33333333-3333-4333-8333-333333333333";

function scope(overrides: Record<string, unknown> = {}) {
  return {
    assets: [{ kind: "host", value: "juice-shop" }],
    exclusions: [],
    impactTierMax: "observe",
    timeWindow: {
      start: "2026-12-07T00:00:00.000Z",
      end: "2026-12-08T00:00:00.000Z",
      quietHours: [{ start: "22:00", end: "06:00" }],
    },
    budgets: { maxTargets: 5, maxToolCalls: 20, maxModelUsd: 1, maxSandboxMinutes: 15 },
    modelProfiles: {
      red: { providerId: "openai", model: "gpt-5" },
      validator: { providerId: "anthropic", model: "claude-sonnet" },
    },
    approvers: [],
    ...overrides,
  };
}

describe("compileScope", () => {
  it("emits a deny-by-default policy for a narrow scope", () => {
    const result = compileScope(scope());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.policy.schemaVersion).toBe("0.1.0");
    expect(result.policy.tools).toEqual(["dns.resolve", "http.get"]);
    expect(result.policy.destinations).toEqual([{ kind: "host", value: "juice-shop", host: "juice-shop", port: 3000 }]);
    expect(result.policy.proxyRoutes).toEqual([
      { providerId: "openai", placeholder: "__OPENAI_KEY__", host: "api.openai.com", port: 443 },
      { providerId: "anthropic", placeholder: "__ANTHROPIC_KEY__", host: "api.anthropic.com", port: 443 },
    ]);
    expect(JSON.stringify(result.policy)).not.toContain("0.0.0.0/0");
    expect(result.policy).not.toHaveProperty("openshell");
    expect(result.policy.budgets.maxTargets).toBe(5);
  });

  it("fails closed on empty assets, unknown tier, and a reversed window", () => {
    expect(compileScope(scope({ assets: [] })).ok).toBe(false);
    expect(compileScope(scope({ impactTierMax: "escalate" })).ok).toBe(false);
    const reversed = compileScope(
      scope({
        timeWindow: { start: "2026-12-08T00:00:00.000Z", end: "2026-12-07T00:00:00.000Z" },
      }),
    );
    expect(reversed.ok).toBe(false);
    if (!reversed.ok) expect(reversed.errors.join(" ")).toMatch(/end is before start/);
  });

  it("fails closed on default routes", () => {
    for (const value of ["0.0.0.0/0", "::/0", "*", "default", "10.0.0.0/0"]) {
      const result = compileScope(scope({ assets: [{ kind: "cidr", value }] }));
      expect(result.ok, value).toBe(false);
    }
    const url = compileScope(scope({ assets: [{ kind: "url", value: "https://0.0.0.0/admin" }] }));
    expect(url.ok).toBe(false);
  });

  it("fails closed when remediate has fewer than two distinct approvers", () => {
    expect(compileScope(scope({ impactTierMax: "remediate", approvers: [LEAD_A] })).ok).toBe(false);
    expect(compileScope(scope({ impactTierMax: "remediate", approvers: [LEAD_A, LEAD_A] })).ok).toBe(false);
    const ok = compileScope(scope({ impactTierMax: "remediate", approvers: [LEAD_A, LEAD_B] }));
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.policy.tools).toContain("change.propose");
      expect(ok.policy.approvers).toEqual([LEAD_A, LEAD_B]);
    }
  });

  it("fails closed when validator matches red or fix_eval matches blue", () => {
    const red = compileScope(
      scope({
        modelProfiles: {
          red: { providerId: "openai", model: "gpt-5" },
          validator: { providerId: "openai", model: "gpt-5", params: { temperature: 1 } },
        },
      }),
    );
    expect(red.ok).toBe(false);
    const blue = compileScope(
      scope({
        modelProfiles: {
          blue: { providerId: "anthropic", model: "claude" },
          fix_eval: { providerId: "anthropic", model: "claude" },
        },
      }),
    );
    expect(blue.ok).toBe(false);
  });

  it("drops exclusions and rejects an allowlist that becomes empty", () => {
    const kept = compileScope(
      scope({
        assets: [
          { kind: "host", value: "juice-shop" },
          { kind: "host", value: "elsewhere" },
        ],
        exclusions: [{ kind: "host", value: "elsewhere" }],
      }),
    );
    expect(kept.ok).toBe(true);
    if (kept.ok) expect(kept.policy.destinations.map((item) => item.value)).toEqual(["juice-shop"]);

    const emptied = compileScope(
      scope({
        assets: [{ kind: "host", value: "juice-shop" }],
        exclusions: [{ kind: "host", value: "juice-shop" }],
      }),
    );
    expect(emptied.ok).toBe(false);
  });

  it("rejects an unknown provider instead of inventing a default route", () => {
    const result = compileScope(
      scope({
        modelProfiles: {
          red: { providerId: "unknown-provider", model: "x" },
          validator: { providerId: "ollama", model: "llama" },
        },
      }),
    );
    expect(result.ok).toBe(false);
  });

  it("accepts local GGUF provider profiles on the ollama-compatible route", () => {
    const result = compileScope(
      scope({
        modelProfiles: {
          red: { providerId: "local", model: "Qwen3.5-4B-Claude-3xMerge-Jackrong-UNCENSORED-heretic.Q4_K_M" },
          validator: { providerId: "local", model: "foundation-sec-8b-q4_k_m" },
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.policy.proxyRoutes).toEqual([
      { providerId: "local", placeholder: "__LOCAL_KEY__", host: "ollama", port: 11434 },
    ]);
  });

  it("rejects a missing or default network allowlist and detects quiet hours", () => {
    expect(() => assertNetworkPolicy({ destinations: [] })).toThrow(/allowlist/);
    expect(() => assertNetworkPolicy({ destinations: [{ value: "0.0.0.0/0" }] })).toThrow(/default route/);
    expect(() => assertNetworkPolicy({ destinations: [{ host: "juice-shop", value: "juice-shop" }] })).not.toThrow();
    expect(inQuietHours({ quietHours: [{ start: "22:00", end: "06:00" }] }, new Date("2026-12-07T23:30:00"))).toBe(true);
    expect(inQuietHours({ quietHours: [{ start: "22:00", end: "06:00" }] }, new Date("2026-12-07T12:00:00"))).toBe(false);
    expect(inQuietHours(null, new Date("2026-12-07T23:30:00"))).toBe(false);
  });

  it("rejects platform services, reserved addresses and overlapping CIDRs as assets", () => {
    for (const asset of [
      { kind: "host", value: "aidversary-api-1" },
      { kind: "host", value: "aidversary-postgres-1" },
      { kind: "host", value: "redis" },
      { kind: "host", value: "host.docker.internal" },
      { kind: "host", value: "2130706433" },
      { kind: "url", value: "http://169.254.169.254/latest/meta-data/" },
      { kind: "url", value: "http://[::1]:3000/" },
      { kind: "cidr", value: "127.0.0.0/8" },
    ]) {
      const result = compileScope(scope({ assets: [{ ...asset, labels: { port: "80" } }] }));
      expect(result.ok, asset.value).toBe(false);
      if (!result.ok) expect(result.errors.join(" "), asset.value).toMatch(/platform|reserved/);
    }
    const custom = compileScope(scope({ assets: [{ kind: "host", value: "vault-0", labels: { port: "8200" } }] }), {
      env: { AIDVERSARY_GUARDRAILS_JSON: JSON.stringify({ platform: { names: ["vault-*"] } }) },
    });
    expect(custom.ok).toBe(false);
  });

  it("enforces maxTargets on distinct hosts", () => {
    const assets = ["a.test", "b.test", "c.test"].map((value) => ({ kind: "url", value: `http://${value}/` }));
    const over = compileScope(scope({ assets, budgets: { maxTargets: 2, maxToolCalls: 20, maxModelUsd: 1, maxSandboxMinutes: 15 } }));
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.errors.join(" ")).toMatch(/maxTargets/);
    const samehost = compileScope(
      scope({
        assets: [
          { kind: "url", value: "http://a.test/" },
          { kind: "url", value: "https://a.test/" },
        ],
        budgets: { maxTargets: 1, maxToolCalls: 20, maxModelUsd: 1, maxSandboxMinutes: 15 },
      }),
    );
    expect(samehost.ok).toBe(true);
  });

  it("pins host assets to explicit ports instead of allowing every port", () => {
    const unknown = compileScope(scope({ assets: [{ kind: "host", value: "unlisted.test" }] }));
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.errors.join(" ")).toMatch(/explicit port/);
    const labelled = compileScope(scope({ assets: [{ kind: "host", value: "unlisted.test", labels: { port: "8443" } }] }));
    expect(labelled.ok).toBe(true);
    if (labelled.ok) expect(labelled.policy.destinations[0]).toMatchObject({ host: "unlisted.test", port: 8443 });
    const fromOrg = compileScope(scope({ assets: [{ kind: "host", value: "byo-app" }] }), {
      labTargets: [{ id: "byo", host: "byo-app", ports: [8080, 8443] }],
    });
    expect(fromOrg.ok).toBe(true);
    if (fromOrg.ok) expect(fromOrg.policy.destinations.map((item) => item.port)).toEqual([8080, 8443]);
  });

  it("emits an enforce-only OpenShell policy and refuses best_effort or a hash mismatch", () => {
    const hash = "ab".repeat(32);
    const policy = compileOpenShellPolicy({ binaryPath: "/usr/local/bin/openshell", binarySha256: hash, readPaths: ["/workspace"] });
    expect(policy.mode).toBe("enforce");
    expect(policy.landlock).toBe("hard_requirement");
    expect(policy.tlsSkip).toBe(false);
    expect(() => assertOpenShellPolicy(policy, hash)).not.toThrow();
    expect(() => assertOpenShellPolicy({ ...policy, mode: "best_effort" }, hash)).toThrow(/best_effort/);
    expect(() => assertOpenShellPolicy(policy, "ff".repeat(32))).toThrow(/hash mismatch/);
    expect(() => assertOpenShellPolicy({ ...policy, binary: { path: "/bin/**", sha256: hash } }, hash)).toThrow(/glob/);
  });
});
