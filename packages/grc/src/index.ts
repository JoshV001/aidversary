import { PDFDocument, StandardFonts } from "pdf-lib";

export * from "./registry";
export * from "./mapping";
export * from "./coverage";
export * from "./export";

export const FRAMEWORK = "nist-csf-2.0";
export const CATALOG_VERSION = "2.0";
export const EXPORT_DISCLAIMER = "This packet is review evidence for the mission. It does not certify the organization.";

export type CatalogEntry = { id: string; statement: string; citation: string };

export const nistCsfCatalog: CatalogEntry[] = [
  { id: "GV.OC-01", statement: "The mission records why the lab asset is in scope.", citation: "NIST CSF 2.0 GV.OC-01" },
  { id: "ID.AM-01", statement: "Assets in the mission scope are identified.", citation: "NIST CSF 2.0 ID.AM-01" },
  { id: "PR.AA-01", statement: "Access to the lab asset stays inside the mission allowlist.", citation: "NIST CSF 2.0 PR.AA-01" },
  { id: "PR.PS-01", statement: "The lab asset configuration is the one the mission authorized.", citation: "NIST CSF 2.0 PR.PS-01" },
  { id: "DE.CM-01", statement: "The mission window is the period under review.", citation: "NIST CSF 2.0 DE.CM-01" },
  { id: "RS.MA-01", statement: "A validated finding has a recorded response.", citation: "NIST CSF 2.0 RS.MA-01" },
  { id: "RC.RP-01", statement: "A blocked retest is the recovery check for a closed finding.", citation: "NIST CSF 2.0 RC.RP-01" },
];

export const soc2OptionalCatalog: CatalogEntry[] = [
  { id: "CC6.1", statement: "Logical access to the lab is limited to the mission.", citation: "SOC 2 CC6.1" },
  { id: "CC7.1", statement: "The mission records detection of a change during the window.", citation: "SOC 2 CC7.1" },
];

export type ControlDecision = {
  status: "failing" | "compensating" | "passing";
  controlIds: string[];
  retestResultId?: string;
  notes?: string;
};

export function decideControl(input: {
  findingStatus: string;
  retestOutcome?: string | null;
  retestResultId?: string | null;
  compensatingNote?: string;
  owner?: string;
}): ControlDecision | null {
  const notes = [input.owner ? `owner=${input.owner}` : "", input.compensatingNote ?? ""].filter(Boolean).join(" ");
  if (input.findingStatus === "closed" && input.retestOutcome === "blocked" && input.retestResultId) {
    return { status: "passing", controlIds: ["RC.RP-01"], retestResultId: input.retestResultId, notes: notes || undefined };
  }
  if (input.findingStatus === "validated" && input.compensatingNote) {
    return { status: "compensating", controlIds: ["PR.AA-01"], notes };
  }
  if (input.findingStatus === "validated") {
    return { status: "failing", controlIds: ["PR.AA-01"], notes: notes || undefined };
  }
  return null;
}

export type ExportControl = {
  controlIds: string[];
  status: "failing" | "compensating" | "passing" | "untested";
  statement?: string;
  evidenceHashes: string[];
  chainHash?: string;
  retestResultId?: string;
  notes?: string;
  findingId?: string;
};

export type ExportPacket = {
  schemaVersion: string;
  framework: typeof FRAMEWORK;
  catalogVersion: typeof CATALOG_VERSION;
  missionId: string;
  generatedAt: string;
  scopeAttestation: string;
  disclaimer: typeof EXPORT_DISCLAIMER;
  controls: ExportControl[];
  coverageGaps: string[];
  breaks: Array<{ findingId: string; controlIds: string[] }>;
};

export function buildPacket(input: {
  schemaVersion: string;
  missionId: string;
  generatedAt: string;
  scopeAttestation: string;
  stored: ExportControl[];
}): ExportPacket {
  const exercised = new Set(input.stored.flatMap((row) => row.controlIds));
  const gaps = nistCsfCatalog.filter((entry) => !exercised.has(entry.id));
  const controls: ExportControl[] = [
    ...input.stored,
    ...gaps.map((entry) => ({
      controlIds: [entry.id],
      status: "untested" as const,
      statement: entry.statement,
      evidenceHashes: [],
    })),
  ];
  return {
    schemaVersion: input.schemaVersion,
    framework: FRAMEWORK,
    catalogVersion: CATALOG_VERSION,
    missionId: input.missionId,
    generatedAt: input.generatedAt,
    scopeAttestation: input.scopeAttestation,
    disclaimer: EXPORT_DISCLAIMER,
    controls,
    coverageGaps: gaps.map((entry) => entry.id),
    breaks: input.stored
      .filter((row) => row.findingId && row.status !== "passing")
      .map((row) => ({ findingId: row.findingId as string, controlIds: row.controlIds })),
  };
}

export async function renderPdf(packet: ExportPacket): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const chainHash = packet.controls.find((row) => row.chainHash)?.chainHash;
  doc.setTitle(`catalog ${packet.catalogVersion}`);
  if (chainHash) doc.setSubject(chainHash);
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const lines = [
    `framework ${packet.framework}`,
    `catalog ${packet.catalogVersion}`,
    `mission ${packet.missionId}`,
    `generated ${packet.generatedAt}`,
    packet.scopeAttestation,
    packet.disclaimer,
    ...packet.controls.map((row) => `${row.controlIds.join(",")} ${row.status} ${row.chainHash ?? ""} ${row.retestResultId ?? ""}`.trim()),
    `gaps ${packet.coverageGaps.join(" ")}`,
  ];
  let y = 760;
  for (const line of lines) {
    page.drawText(line.slice(0, 110), { x: 40, y, size: 10, font });
    y -= 16;
    if (y < 40) break;
  }
  return doc.save({ useObjectStreams: false });
}

export function readPdfInfo(pdf: Uint8Array, key: "Subject" | "Title"): string {
  const match = Buffer.from(pdf).toString("latin1").match(new RegExp(`/${key} <FEFF([0-9A-Fa-f]+)>`));
  const hex = match?.[1] ?? "";
  let out = "";
  for (let i = 0; i < hex.length; i += 4) out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16));
  return out;
}
