import { describe, expect, it } from "vitest";
import { buildPacket, CATALOG_VERSION, decideControl, EXPORT_DISCLAIMER, readPdfInfo, renderPdf } from "../src/index";

const chainHash = "ab".repeat(32);

describe("grc catalog", () => {
  it("marks a closed blocked retest passing and a validated finding failing", async () => {
    const passing = decideControl({ findingStatus: "closed", retestOutcome: "blocked", retestResultId: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1", owner: "lab-owner" });
    expect(passing).toMatchObject({ status: "passing", controlIds: ["RC.RP-01"], retestResultId: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1" });
    expect(passing?.notes).toContain("owner=lab-owner");
    const failing = decideControl({ findingStatus: "validated" });
    expect(failing?.status).toBe("failing");
    expect(failing?.retestResultId).toBeUndefined();
    expect(decideControl({ findingStatus: "validated", compensatingNote: "Operator accepted a lab-only limit." })?.status).toBe("compensating");
    expect(decideControl({ findingStatus: "candidate", retestOutcome: "still_reachable" })).toBeNull();
    const packet = buildPacket({
      schemaVersion: "0.1.0",
      missionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      generatedAt: "2026-12-07T03:00:00.000Z",
      scopeAttestation: "scope assets: juice-shop",
      stored: [
        {
          controlIds: passing?.controlIds ?? [],
          status: "passing",
          evidenceHashes: [chainHash],
          chainHash,
          retestResultId: passing?.retestResultId,
          findingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
          notes: passing?.notes,
        },
      ],
    });
    expect(packet.catalogVersion).toBe(CATALOG_VERSION);
    expect(packet.framework).toBe("nist-csf-2.0");
    expect(packet.controls.find((row) => row.status === "passing")?.chainHash).toBe(chainHash);
    expect(packet.coverageGaps).not.toContain("RC.RP-01");
    expect(packet.coverageGaps.length).toBeGreaterThan(0);
    expect(packet.disclaimer).toBe(EXPORT_DISCLAIMER);
    expect(JSON.stringify(packet)).not.toMatch(/certified|SOC 2 compliant/i);
    const pdf = Buffer.from(await renderPdf(packet));
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(readPdfInfo(pdf, "Subject")).toBe(chainHash);
    expect(readPdfInfo(pdf, "Title")).toContain(CATALOG_VERSION);
  });
});
