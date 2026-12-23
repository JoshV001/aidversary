import { describe, expect, it } from "vitest";
import {
  loadLabTargets,
  loadProviderRoutes,
  observeHintsFromLabels,
  resolveObserveTarget,
} from "../src/index";

describe("lab-catalog", () => {
  it("loads packaged defaults and resolves juice-shop from catalog", () => {
    const targets = loadLabTargets({ env: {}, includeDefaults: true });
    expect(targets.some((t) => t.id === "juice-shop")).toBe(true);
    const observed = resolveObserveTarget([{ kind: "host", value: "juice-shop" }], { targets, env: {} });
    expect(observed).toMatchObject({
      source: "catalog",
      fixtureId: "juice-shop-root",
      probe: "http",
      groundTruth: true,
      url: "http://juice-shop:3000/",
    });
  });

  it("allows env JSON overlays and disabling defaults", () => {
    const targets = loadLabTargets({
      env: {
        AIDVERSARY_LAB_TARGETS_DISABLE_DEFAULTS: "true",
        AIDVERSARY_LAB_TARGETS_JSON: JSON.stringify([
          {
            id: "custom-web",
            host: "custom-web",
            ports: [8088],
            probe: "http",
            url: "http://custom-web:8088/",
            fixtureId: "custom-web-root",
            groundTruth: true,
          },
        ]),
      },
    });
    expect(targets).toHaveLength(1);
    expect(targets[0]?.id).toBe("custom-web");
    const observed = resolveObserveTarget([{ kind: "host", value: "custom-web" }], {
      targets,
      env: {},
    });
    expect(observed.source).toBe("catalog");
    expect(observed.fixtureId).toBe("custom-web-root");
    expect(observed.url).toBe("http://custom-web:8088/");
  });

  it("resolves unknown hosts generically unless validate-unknown is set", () => {
    const targets = loadLabTargets({ env: { AIDVERSARY_LAB_TARGETS_DISABLE_DEFAULTS: "true" } });
    const plain = resolveObserveTarget([{ kind: "host", value: "elsewhere" }], { targets, env: {} });
    expect(plain).toMatchObject({
      source: "generic",
      groundTruth: false,
      fixtureId: "elsewhere",
      url: "http://elsewhere/",
    });
    const validated = resolveObserveTarget([{ kind: "host", value: "elsewhere" }], {
      targets,
      env: { AIDVERSARY_OBSERVE_VALIDATE_UNKNOWN: "true" },
    });
    expect(validated.groundTruth).toBe(true);
  });

  it("honors per-asset observe labels", () => {
    const hints = observeHintsFromLabels({
      probe: "dns",
      fixtureId: "from-label",
      groundTruth: "true",
      url: "ldap://labeled:389/",
    });
    const observed = resolveObserveTarget(
      [{ kind: "host", value: "labeled", observe: hints }],
      { targets: [], env: {} },
    );
    expect(observed).toMatchObject({
      source: "asset",
      probe: "dns",
      fixtureId: "from-label",
      groundTruth: true,
      url: "ldap://labeled:389/",
    });
  });

  it("loads provider routes with local/ollama defaults and env overlays", () => {
    const routes = loadProviderRoutes({
      env: {
        AIDVERSARY_PROVIDER_ROUTES_JSON: JSON.stringify({
          "custom-llm": { host: "llm.internal", port: 8080 },
        }),
      },
    });
    expect(routes.local).toEqual({ host: "ollama", port: 11434 });
    expect(routes["custom-llm"]).toEqual({ host: "llm.internal", port: 8080 });
  });
});
