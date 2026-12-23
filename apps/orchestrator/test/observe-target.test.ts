import { describe, expect, it } from "vitest";
import { resolveSeverity } from "@aidversary/detection";
import { observeSeverityConfig, observeTarget } from "../src/observe-loop";

describe("observeTarget (catalog-backed)", () => {
  it("resolves packaged juice-shop defaults without host hardcoding in observe-loop", () => {
    const target = observeTarget([{ kind: "host", value: "juice-shop" }], { env: {} });
    expect(target).toMatchObject({
      url: "http://juice-shop:3000/",
      host: "juice-shop",
      groundTruth: true,
      fixtureId: "juice-shop-root",
      probe: "http",
      source: "catalog",
    });
  });

  it("resolves custom targets from env JSON overlays", () => {
    const target = observeTarget([{ kind: "host", value: "custom-web" }], {
      env: {
        AIDVERSARY_LAB_TARGETS_DISABLE_DEFAULTS: "true",
        AIDVERSARY_LAB_TARGETS_JSON: JSON.stringify([
          {
            id: "custom-web",
            host: "custom-web",
            ports: [8088],
            probe: "http",
            url: "http://custom-web:8088/healthz",
            fixtureId: "custom-web-root",
            groundTruth: true,
          },
        ]),
      },
    });
    expect(target).toMatchObject({
      source: "catalog",
      fixtureId: "custom-web-root",
      url: "http://custom-web:8088/healthz",
      groundTruth: true,
    });
  });

  it("uses per-destination observe hints for unknown hosts", () => {
    const target = observeTarget(
      [
        {
          kind: "host",
          value: "brand-new-target",
          observe: {
            url: "http://brand-new-target:9090/",
            probe: "http",
            fixtureId: "brand-new-root",
            groundTruth: true,
          },
        },
      ],
      { env: { AIDVERSARY_LAB_TARGETS_DISABLE_DEFAULTS: "true" } },
    );
    expect(target).toMatchObject({
      source: "asset",
      fixtureId: "brand-new-root",
      url: "http://brand-new-target:9090/",
      groundTruth: true,
    });
  });
});

describe("observeSeverityConfig", () => {
  it("loads packaged rules/packs and layers org settings", () => {
    const base = observeSeverityConfig(undefined, {});
    expect(base.packs.find((pack) => pack.id === "dvwa-http")?.severity).toBe("critical");
    expect(resolveSeverity({ status: "validated", fixtureId: "dvwa-http" }, base).severity).toBe("critical");

    const org = observeSeverityConfig(
      {
        detectionRules: [{ id: "rule-byo", marker: "byo", findingId: "byo", severity: "high" }],
        vectorPacks: [{ id: "byo-pack", name: "BYO", kind: "web", severity: "medium" }],
        severityOverrides: { "directory-bind": "critical" },
      },
      {},
    );
    expect(resolveSeverity({ status: "validated", fixtureId: "byo" }, org).severity).toBe("high");
    expect(resolveSeverity({ status: "validated", packId: "byo-pack" }, org)).toMatchObject({ severity: "medium", source: "pack" });
    expect(resolveSeverity({ status: "validated", fixtureId: "directory-bind" }, org).severity).toBe("critical");
  });
});
