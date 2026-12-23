import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { AuthService } from "../src/auth.service";
import { createApp } from "../src/create-app";
import { PrismaService } from "../src/prisma.service";
import { assertTestDatabase } from "../../../test-support/db-guard.mjs";

describe("GRC framework mappings (isolated Postgres)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const orgId = randomUUID();
  const lead = randomUUID();
  const auditor = randomUUID();
  const red = randomUUID();
  const missionId = randomUUID();
  const now = () => new Date().toISOString();

  beforeAll(async () => {
    assertTestDatabase();
    app = await createApp({
      DATABASE_URL: process.env.DATABASE_URL!,
      SECRETS_KEY: Buffer.alloc(32).toString("base64"),
      secretsKey: Buffer.alloc(32),
      OIDC_ISSUER: "http://127.0.0.1",
      OIDC_AUDIENCE: "grc-tests",
      OIDC_CLIENT_ID: "grc-tests",
      SERVICE_JWT_SECRET: "grc-integration-test-fixture",
      SERVICE_JWT_ISSUER: "grc-tests",
      SERVICE_JWT_AUDIENCE: "grc-tests",
      PORT: 0,
      CONSOLE_ORIGIN: "http://127.0.0.1",
      SEED_DEV: "false",
    });
    const auth = app.get(AuthService);
    vi.spyOn(auth, "verifyHuman").mockImplementation(async (token) => ({ sub: token, org_id: orgId }));
    vi.spyOn(auth, "verifyService").mockImplementation(async () => ({ sub: "grc-test-agent", missionId }));
    await app.listen(0, "127.0.0.1");
    prisma = app.get(PrismaService);

    await prisma.org.create({ data: { id: orgId, name: "GRC tests" } });
    await prisma.member.createMany({ data: [lead, auditor, red].map((userId) => ({ id: randomUUID(), orgId, userId })) });
    await prisma.mission.create({
      data: {
        id: missionId, orgId, status: "running", schemaVersion: "0.1.0", name: "GRC mission", impactTierMax: "observe",
        scope: { assets: [{ kind: "host", value: "fixture" }] }, modelProfiles: {}, budgets: {}, createdBy: lead,
      },
    });
    await prisma.roleAssignment.createMany({
      data: [
        { id: randomUUID(), orgId, userId: lead, role: "engagement_lead" },
        { id: randomUUID(), orgId, userId: auditor, role: "auditor" },
        { id: randomUUID(), orgId, userId: red, role: "red_operator", missionId },
      ],
    });
  });

  afterAll(async () => app?.close());

  function as(userId: string) {
    const http = request(app.getHttpServer());
    const auth = (req: request.Test) => req.set("Authorization", `Bearer ${userId}`);
    return {
      get: (path: string) => auth(http.get(path)),
      post: (path: string) => auth(http.post(path)),
      put: (path: string) => auth(http.put(path)),
      delete: (path: string) => auth(http.delete(path)),
    };
  }

  async function postFinding(body: Record<string, unknown>) {
    let exploitChainId: string | undefined;
    if (body.status === "validated") {
      exploitChainId = randomUUID();
      await prisma.exploitChain.upsert({
        where: { id: exploitChainId },
        update: {},
        create: {
          id: exploitChainId, missionId, schemaVersion: "0.1.0", title: String(body.title), preconditions: [], steps: [],
          sink: {}, impactSummary: "fixture", proof: {}, contentHash: "0".repeat(64),
        },
      });
    }
    return request(app.getHttpServer())
      .post("/v1/internal/findings")
      .set("Authorization", "Bearer service")
      .send({ missionId, summary: "Fixture", assetRefs: [], cweIds: [], attackTechniques: [], createdAt: now(), updatedAt: now(), ...(exploitChainId ? { exploitChainId } : {}), ...body })
      .expect(201);
  }

  const key = (row: { framework: string; controlId: string }) => `${row.framework}|${row.controlId}`;

  it("lists the pluggable framework registry", async () => {
    const res = await as(red).get("/v1/grc/frameworks").expect(200);
    const ids = res.body.items.map((row: { id: string }) => row.id);
    expect(ids).toEqual(expect.arrayContaining(["nist-csf-2.0", "nist-800-53-r5", "mitre-attack", "mitre-atlas", "owasp-top10-2021", "cwe", "iso-27001-2022", "pci-dss-4.0", "soc2-tsc", "cis-controls-v8"]));
    expect(res.body.problems).toEqual([]);
    const iso = await as(red).get("/v1/grc/frameworks/iso-27001-2022").expect(200);
    expect(iso.body.controls).toHaveLength(93);
    await as(red).get("/v1/grc/frameworks/unknown").expect(404);
  });

  it("persists auto mappings from the detection rule and propagates through CWE", async () => {
    const id = randomUUID();
    const res = await postFinding({ id, status: "validated", title: "dvwa-http", severity: "critical", ruleId: "rule-dvwa-http" });
    const keys = res.body.mappings.map(key);
    expect(keys).toEqual(expect.arrayContaining(["cwe|CWE-1188", "owasp-top10-2021|A05:2021", "mitre-attack|T1190", "iso-27001-2022|A.8.9", "nist-csf-2.0|ID.RA-01"]));
    const a05 = res.body.mappings.find((row: { controlId: string }) => row.controlId === "A05:2021");
    expect(a05).toMatchObject({ source: "auto", basis: ["rule:rule-dvwa-http", "cwe:CWE-1188"] });
    const stored = await prisma.findingControlMapping.count({ where: { findingId: id } });
    expect(stored).toBe(res.body.mappings.length);

    await postFinding({ id, status: "validated", title: "dvwa-http", severity: "critical", ruleId: "rule-dvwa-http" });
    expect(await prisma.findingControlMapping.count({ where: { findingId: id } })).toBe(stored);

    const detail = await as(red).get(`/v1/findings/${id}`).expect(200);
    expect(detail.body.mappings.map(key)).toContain("owasp-top10-2021|A05:2021");
  });

  it("filters mission findings by framework and control", async () => {
    const other = randomUUID();
    await postFinding({ id: other, status: "validated", title: "custom", severity: "low", cweIds: ["CWE-89"] });
    const a03 = await as(red).get(`/v1/missions/${missionId}/findings?framework=owasp-top10-2021&control=A03:2021`).expect(200);
    expect(a03.body.items.map((row: { id: string }) => row.id)).toEqual([other]);
    const atlas = await as(red).get(`/v1/missions/${missionId}/findings?framework=mitre-atlas`).expect(200);
    expect(atlas.body.items).toEqual([]);
    const all = await as(red).get(`/v1/missions/${missionId}/findings?framework=owasp-top10-2021`).expect(200);
    expect(all.body.items.length).toBe(2);
  });

  it("adds and removes manual mappings with audit events and RBAC; suppressions survive re-resolution", async () => {
    const id = randomUUID();
    await postFinding({ id, status: "validated", title: "juice-shop-score-board", severity: "low" });
    const path = `/v1/findings/${id}/mappings`;

    await as(red).post(path).send({ framework: "pci-dss-4.0", controlId: "11.4" }).expect(403);
    await as(lead).post(path).send({ framework: "pci-dss-4.0", controlId: "99.9" }).expect(400);
    await as(lead).post(path).send({ framework: "nope", controlId: "1" }).expect(400);
    const added = await as(lead).post(path).send({ framework: "pci-dss-4.0", controlId: "11.4", note: "Pen test scope" }).expect(201);
    expect(added.body).toMatchObject({ source: "manual", note: "Pen test scope" });
    await as(auditor).post(path).send({ framework: "cwe", controlId: "CWE-99999" }).expect(201);

    await as(lead).delete(`${path}/owasp-top10-2021/${encodeURIComponent("A01:2021")}`).expect(200);
    await postFinding({ id, status: "validated", title: "juice-shop-score-board", severity: "low" });
    const list = await as(lead).get(path).expect(200);
    const a01 = list.body.items.find((row: { controlId: string }) => row.controlId === "A01:2021");
    expect(a01).toMatchObject({ state: "suppressed", source: "auto" });
    const detail = await as(lead).get(`/v1/findings/${id}`).expect(200);
    expect(detail.body.mappings.map(key)).not.toContain("owasp-top10-2021|A01:2021");
    expect(detail.body.mappings.map(key)).toContain("pci-dss-4.0|11.4");

    const removed = await as(lead).delete(`${path}/pci-dss-4.0/11.4`).expect(200);
    expect(removed.body).toMatchObject({ removed: true, suppressed: false });
    await as(lead).delete(`${path}/pci-dss-4.0/11.4`).expect(404);
    const restored = await as(lead).post(path).send({ framework: "owasp-top10-2021", controlId: "A01:2021" }).expect(201);
    expect(restored.body.source).toBe("manual");

    const audits = await prisma.auditEvent.findMany({ where: { resourceId: id, action: { startsWith: "finding.mapping." } }, orderBy: { createdAt: "asc" } });
    expect(audits.map((row) => row.action)).toEqual([
      "finding.mapping.add",
      "finding.mapping.add",
      "finding.mapping.remove",
      "finding.mapping.remove",
      "finding.mapping.add",
    ]);
    expect(audits[0]).toMatchObject({ actorId: lead, missionId, payload: expect.objectContaining({ framework: "pci-dss-4.0", controlId: "11.4" }) });
    expect(audits[4]?.payload).toMatchObject({ restored: true });
  });

  it("clears auto mappings when a candidate is rejected", async () => {
    const id = randomUUID();
    const res = await postFinding({ id, status: "candidate", title: "juice-shop-root", severity: "medium" });
    expect(res.body.mappings.length).toBeGreaterThan(0);
    await as(lead).post(`/v1/findings/${id}/reject`).send({}).expect(200);
    expect(await prisma.findingControlMapping.count({ where: { findingId: id } })).toBe(0);
  });

  it("reports per-framework coverage for a mission and the org", async () => {
    const res = await as(red).get(`/v1/grc/coverage?framework=owasp-top10-2021&missionId=${missionId}`).expect(200);
    const byId = Object.fromEntries(res.body.controls.map((row: { id: string; status: string }) => [row.id, row]));
    expect(byId["A05:2021"]).toMatchObject({ status: "failing", maxSeverity: "critical" });
    expect(byId["A10:2021"]).toMatchObject({ status: "untested", findingCount: 0 });
    expect(res.body.totals.controls).toBe(10);
    expect(res.body.disclaimer).toMatch(/do not certify/);
    await as(red).get("/v1/grc/coverage?framework=owasp-top10-2021").expect(403);
    const org = await as(auditor).get("/v1/grc/coverage").expect(200);
    expect(org.body.items.find((row: { framework: { id: string } }) => row.framework.id === "cwe").totals.exercised).toBeGreaterThan(0);
  });

  it("exports CSV, JSON, SARIF and OCSF with framework properties", async () => {
    const csv = await as(auditor).get(`/v1/grc/export?format=csv&framework=owasp-top10-2021&missionId=${missionId}`).expect(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.headers["content-disposition"]).toMatch(/grc-owasp-top10-2021-.*-coverage\.csv/);
    expect(csv.text.split("\n")[0]).toContain("control_id");
    expect(csv.text).toContain("A05:2021");
    const rows = await as(auditor).get(`/v1/grc/export?format=csv&view=mappings&missionId=${missionId}`).expect(200);
    expect(rows.text).toContain("rule:rule-dvwa-http > cwe:CWE-1188");

    const json = await as(lead).get(`/v1/grc/export?format=json&framework=cwe&missionId=${missionId}`).expect(200);
    const body = JSON.parse(json.text);
    expect(body.coverage.framework.id).toBe("cwe");
    expect(body.findings.every((row: { mappings: Array<{ framework: string }> }) => row.mappings.every((m) => m.framework === "cwe"))).toBe(true);

    const sarif = JSON.parse((await as(lead).get(`/v1/grc/export?format=sarif&missionId=${missionId}`).expect(200)).text);
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].taxonomies.map((row: { name: string }) => row.name)).toContain("owasp-top10-2021");
    expect(sarif.runs[0].results.some((row: { taxa: Array<{ id: string }> }) => row.taxa.some((taxon) => taxon.id === "A05:2021"))).toBe(true);

    const ocsf = JSON.parse((await as(lead).get(`/v1/grc/export?format=ocsf&missionId=${missionId}`).expect(200)).text);
    expect(ocsf.some((row: { compliance: { requirements: string[] } }) => row.compliance.requirements.includes("owasp-top10-2021:A05:2021"))).toBe(true);

    await as(red).get(`/v1/grc/export?format=csv&missionId=${missionId}`).expect(403);
    await as(lead).get(`/v1/grc/export?format=xml&missionId=${missionId}`).expect(400);
    const audit = await prisma.auditEvent.findFirst({ where: { action: "grc.export.mappings", missionId } });
    expect(audit?.payload).toMatchObject({ format: "csv" });
  });

  it("applies org.settings overlays and remaps a mission", async () => {
    await prisma.org.update({
      where: { id: orgId },
      data: {
        settings: {
          grcFrameworks: [{ id: "acme-policy", name: "ACME Policy", controls: [{ id: "ACME-7", title: "No insecure defaults" }] }],
          grcMappings: [{ key: "cwe:CWE-1188", targets: { "acme-policy": ["ACME-7"] } }],
          grcDisabledFrameworks: ["hipaa-security-rule"],
        },
      },
    });
    await as(red).post(`/v1/missions/${missionId}/grc/remap`).send({}).expect(403);
    const remap = await as(lead).post(`/v1/missions/${missionId}/grc/remap`).send({}).expect(200);
    expect(remap.body.added).toBeGreaterThan(0);
    expect(remap.body.removed).toBeGreaterThan(0);
    const filtered = await as(lead).get(`/v1/missions/${missionId}/findings?framework=acme-policy&control=ACME-7`).expect(200);
    expect(filtered.body.items.map((row: { title: string }) => row.title)).toContain("dvwa-http");
    expect(await prisma.findingControlMapping.count({ where: { missionId, framework: "hipaa-security-rule", source: "auto" } })).toBe(0);
    const frameworks = await as(lead).get("/v1/grc/frameworks").expect(200);
    expect(frameworks.body.items.map((row: { id: string }) => row.id)).toContain("acme-policy");
    expect(await prisma.auditEvent.count({ where: { action: "grc.remap", missionId } })).toBe(1);
  });

  it("annotates detection SARIF/OCSF exports and SARIF ingest with controls", async () => {
    const sarif = await as(auditor).post("/v1/detection/export/sarif").send({ lines: ["GET dvwa-http /"] }).expect(200);
    const rule = sarif.body.runs[0].tool.driver.rules[0];
    expect(rule.properties.grc).toEqual(expect.arrayContaining([{ framework: "cwe", controlId: "CWE-1188" }]));
    expect(rule.properties.grc.some((row: { controlId: string }) => row.controlId === "ID.RA-01")).toBe(false);
    const ocsf = await as(auditor).post("/v1/detection/export/ocsf").send({ lines: ["GET dvwa-http /"] }).expect(200);
    expect(ocsf.body.items[0].compliance.requirements).toContain("cwe:CWE-1188");
    const ingest = await as(auditor).post("/v1/detection/ingest/sarif").send({
      version: "2.1.0",
      runs: [{ tool: { driver: { name: "codeql" } }, results: [{ ruleId: "js/sql-injection", message: { text: "sqli" }, properties: { tags: ["external/cwe/cwe-089"] } }] }],
    }).expect(200);
    expect(ingest.body.items[0].cweIds).toEqual(["CWE-89"]);
    expect(ingest.body.items[0].controls).toEqual(expect.arrayContaining([{ framework: "owasp-top10-2021", controlId: "A03:2021" }]));
  });
});
