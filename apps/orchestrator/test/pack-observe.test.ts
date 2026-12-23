import { describe, expect, it } from "vitest";
import { loadLabTargets } from "@aidversary/lab-catalog";
import { getVectorPack } from "@aidversary/vector";
import { resolveBoundPackJobs } from "../src/pack-observe";

const catalog = loadLabTargets({ env: {} });
const juice = { kind: "host", value: "juice-shop" };
const directory = { kind: "host", value: "directory" };

describe("bound pack observe jobs", () => {
  it("keeps the mission host when no pack is bound", () => {
    const plan = resolveBoundPackJobs([juice], [], catalog);
    expect(plan.jobs).toEqual([{ packId: null, destinations: [juice], fixtureId: null }]);
    expect(plan.skipped).toEqual([]);
  });

  it("turns each in-scope bound pack into its own observe job", () => {
    const web = getVectorPack("juice-shop-root")!;
    const dir = getVectorPack("directory-bind")!;
    const plan = resolveBoundPackJobs([juice, directory], [web, dir], catalog);
    expect(plan.jobs.map((job) => [job.packId, job.fixtureId])).toEqual([
      ["juice-shop-root", "juice-shop-root"],
      ["directory-bind", "directory-bind"],
    ]);
    expect(plan.jobs[1]?.destinations[0]).toEqual(directory);
  });

  it("skips a bound pack whose lab target is outside mission destinations", () => {
    const dir = getVectorPack("directory-bind")!;
    const plan = resolveBoundPackJobs([juice], [dir], catalog);
    expect(plan.skipped).toEqual([{ packId: "directory-bind", reason: "out_of_scope" }]);
    expect(plan.jobs[0]?.packId).toBeNull();
  });
});
