import { afterEach, describe, expect, it, vi } from "vitest";
import { observeModelResolution } from "../src/model-policy";
import { runObserveLoop, type ObserveLoopDeps } from "../src/observe-loop";

const lab = { kind: "host", value: "juice-shop" };
const labUrl = "http://juice-shop:3000/";
const external = { kind: "url", value: "https://service.test", observe: { groundTruth: true, fixtureId: "juice-shop-root" } };

afterEach(() => vi.unstubAllGlobals());

describe("target-aware model policy", () => {
  it("allows lab substitution only for catalog hosts and ports", () => {
    expect(observeModelResolution([lab], labUrl, undefined, {})).toBe("substitute");
    const url = { kind: "url", value: labUrl };
    expect(observeModelResolution([url], labUrl, undefined, {})).toBe("substitute");
    expect(observeModelResolution([{ kind: "host", value: "directory" }], "ldap://aidversary-directory:389/", undefined, {}))
      .toBe("substitute");
    expect(observeModelResolution([{ ...lab, port: 1111 }], labUrl, undefined, {})).toBe("strict");
    expect(observeModelResolution([lab], "https://service.test", undefined, {})).toBe("strict");
    expect(observeModelResolution([lab, external], labUrl, undefined, {})).toBe("strict");
    expect(observeModelResolution([external], external.value, undefined, {})).toBe("strict");
    expect(observeModelResolution([lab], labUrl, undefined, { AIDVERSARY_LAB_TARGETS_DISABLE_DEFAULTS: "true" })).toBe("strict");
    expect(observeModelResolution([lab], labUrl, "strict", {})).toBe("strict");
    expect(observeModelResolution([external], external.value, "substitute", {})).toBe("substitute");
  });

  it("rejects a missing configured model for a non-lab target before invoking tools", async () => {
    const audit = vi.fn();
    const invokeTool = vi.fn();
    const get = vi.fn(async () => new Response(JSON.stringify({ models: [{ name: "stand-in:1" }] })));
    vi.stubGlobal("fetch", get);
    const prisma = {
      mission: { findUnique: async () => ({
        id: "request",
        orgId: "org",
        status: "running",
        compiledPolicy: { destinations: [external] },
        modelProfiles: { red: { providerId: "ollama", model: "configured:pin" }, validator: { providerId: "ollama", model: "stand-in:1" } },
      }) },
      org: { findUnique: async () => ({ settings: {} }) },
      auditEvent: { create: audit },
    } as unknown as ObserveLoopDeps["prisma"];
    const result = await runObserveLoop({
      prisma,
      missionId: "request",
      apiUrl: "http://api.test",
      serviceSecret: "",
      ollamaUrl: "http://ollama.test",
      invokeTool,
      isRevoked: async () => false,
    });
    expect(result).toEqual({ ok: false, reason: "model_unavailable" });
    expect(invokeTool).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("http://ollama.test/api/tags");
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "agent.error", payload: expect.objectContaining({ requestedModel: "configured:pin" }) }),
    }));
  });
});
