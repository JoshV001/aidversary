import { describe, expect, it } from "vitest";
import { assertBindablePack, getVectorPack, listVectorPacks, loadVectorPacks, packIsActive, packsByIds } from "../src/index";

describe("second-vector packs", () => {
  it("lists lab packs including directory-bind and extras", () => {
    const packs = listVectorPacks();
    expect(packs.some((pack) => pack.id === "directory-bind")).toBe(true);
    expect(packs.map((pack) => pack.id)).toEqual(
      expect.arrayContaining([
        "juice-shop-root",
        "juice-shop-score-board",
        "directory-group-search",
        "identity-root-dse",
        "identity-anonymous-search",
      ]),
    );
    expect(packs.every((pack) => pack.labOnly && pack.phase === "P6")).toBe(true);
  });

  it("carries pack severity from data and accepts org/env overrides", () => {
    expect(getVectorPack("dvwa-http")?.severity).toBe("critical");
    expect(getVectorPack("juice-shop-root")?.severity).toBe("high");
    expect(getVectorPack("directory-bind")?.severity).toBe("medium");
    const byo = loadVectorPacks({
      env: { AIDVERSARY_VECTOR_PACKS_DISABLE_DEFAULTS: "true" },
      orgPacks: [
        { id: "byo", name: "BYO", kind: "web", severity: "High" },
        { id: "byo-unrated", name: "BYO unrated", kind: "web" },
      ],
    });
    expect(byo.map((pack) => [pack.id, pack.severity])).toEqual([["byo", "high"], ["byo-unrated", null]]);
    expect(() => loadVectorPacks({ env: {}, orgPacks: [{ id: "x", name: "x", kind: "web", severity: "scary" }] })).toThrow(/invalid severity/);
  });

  it("resolves and refuses unknown pack ids", () => {
    expect(getVectorPack("directory-bind")?.detectionMarker).toBe("directory-bind");
    expect(getVectorPack("juice-shop-score-board")?.kind).toBe("web");
    expect(getVectorPack("directory-group-search")?.labTargetId).toBe("directory");
    expect(getVectorPack("missing")).toBeNull();
    expect(() => assertBindablePack("missing")).toThrow(/Unknown vector pack/);
    expect(assertBindablePack("juice-shop-root").kind).toBe("web");
  });

  it("keeps defaultOff packs inactive until they are bound", () => {
    const off = getVectorPack("identity-anonymous-search");
    const on = getVectorPack("directory-bind");
    expect(off?.defaultOff).toBe(true);
    expect(on?.defaultOff).toBe(false);
    expect(packIsActive(off!, [])).toBe(false);
    expect(packIsActive(off!, ["identity-anonymous-search"])).toBe(true);
    expect(packsByIds(["directory-bind", "missing", "directory-bind"]).map((pack) => pack.id)).toEqual(["directory-bind"]);
  });
});
