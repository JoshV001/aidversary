import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Prisma, type Finding, type FindingControlMapping } from "@prisma/client";
import { loadDetectionRules } from "@aidversary/detection";
import {
  computeCoverage,
  coverageCsv,
  coverageSummaries,
  findingsToOcsf,
  findingsToSarif,
  frameworkSummary,
  loadFrameworkRegistry,
  loadMappingTable,
  mappingsCsv,
  MAPPING_DISCLAIMER,
  maxDepthFromEnv,
  resolveMappings,
  toolInfo,
  validateMappingTable,
  type ExportFinding,
  type FrameworkRegistry,
  type MappingContext,
  type MappingSubject,
} from "@aidversary/grc";
import { loadVectorPacks } from "@aidversary/vector";
import { z, ZodError } from "zod";
import { ApiError, zodDetails } from "./errors";
import type { Actor } from "./guards";
import { PrismaService } from "./prisma.service";
import { assertAllowed } from "./rbac";

export type MappingView = { framework: string; controlId: string; source: string; basis: string[]; note: string | null };

const manualBody = z
  .object({
    framework: z.string().min(1).max(64),
    controlId: z.string().min(1).max(128),
    note: z.string().max(500).optional(),
  })
  .strict();

const EXPORT_FORMATS = ["csv", "json", "sarif", "ocsf"] as const;
export type GrcExportFormat = (typeof EXPORT_FORMATS)[number];

export type GrcExport = { contentType: string; filename: string; body: string | Record<string, unknown> | unknown[] };

/** Findings in these states get auto mappings; a rejected claim broke nothing. */
const MAPPABLE_STATUSES = new Set(["candidate", "validated", "closed"]);

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) throw new ApiError("VALIDATION", "Request body is invalid", 400, zodDetails(error.issues));
    throw error;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "all";
}

@Injectable()
export class GrcService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Registry + crosswalk + rules + packs for an org: packaged defaults ← env ← org.settings. */
  async context(orgId: string): Promise<MappingContext> {
    const org = await this.prisma.org.findUnique({ where: { id: orgId }, select: { settings: true } });
    return this.contextFor(asRecord(org?.settings));
  }

  contextFor(orgSettings: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): MappingContext {
    try {
      return {
        registry: loadFrameworkRegistry({ env, orgSettings }),
        table: loadMappingTable({ env, orgSettings }),
        rules: loadDetectionRules({ env, orgRules: orgSettings.detectionRules }),
        packs: loadVectorPacks({ env, orgPacks: orgSettings.vectorPacks }),
        maxDepth: maxDepthFromEnv(env),
      };
    } catch (error) {
      throw new ApiError("CONFLICT_STATE", `GRC configuration is invalid: ${error instanceof Error ? error.message : String(error)}`, 409);
    }
  }

  private subjectFor(finding: Pick<Finding, "title" | "cweIds" | "attackTechniques">, extra: MappingSubject = {}): MappingSubject {
    return {
      ...extra,
      fixtureId: extra.fixtureId ?? finding.title,
      cweIds: [...(finding.cweIds ?? []), ...(extra.cweIds ?? [])],
      attackTechniques: [...(finding.attackTechniques ?? []), ...(extra.attackTechniques ?? [])],
    };
  }

  /**
   * Reconcile auto mappings for one finding: add newly resolved controls, drop auto rows that no longer
   * resolve. Manual rows and reviewer suppressions are never touched.
   */
  async syncFinding(
    finding: Finding,
    orgId: string,
    options: { ctx?: MappingContext; subject?: MappingSubject; actorId?: string } = {},
  ): Promise<{ added: number; removed: number }> {
    const ctx = options.ctx ?? (await this.context(orgId));
    const resolved = MAPPABLE_STATUSES.has(finding.status) ? resolveMappings(this.subjectFor(finding, options.subject), ctx) : [];
    const existing = await this.prisma.findingControlMapping.findMany({ where: { findingId: finding.id } });
    const key = (framework: string, controlId: string) => `${framework}\u0000${controlId}`;
    const existingByKey = new Map(existing.map((row) => [key(row.framework, row.controlId), row]));
    const wanted = new Set(resolved.map((row) => key(row.framework, row.controlId)));
    const stale = existing.filter((row) => row.source === "auto" && row.state === "active" && !wanted.has(key(row.framework, row.controlId)));
    const fresh = resolved.filter((row) => !existingByKey.has(key(row.framework, row.controlId)));
    const refresh = resolved.filter((row) => {
      const current = existingByKey.get(key(row.framework, row.controlId));
      return current?.source === "auto" && current.basis.join(">") !== row.basis.join(">");
    });
    if (stale.length) await this.prisma.findingControlMapping.deleteMany({ where: { id: { in: stale.map((row) => row.id) } } });
    if (fresh.length) {
      await this.prisma.findingControlMapping.createMany({
        data: fresh.map((row) => ({
          id: randomUUID(),
          orgId,
          missionId: finding.missionId,
          findingId: finding.id,
          framework: row.framework,
          controlId: row.controlId,
          source: "auto",
          basis: row.basis,
          createdBy: options.actorId ?? "system:grc-resolver",
        })),
        skipDuplicates: true,
      });
    }
    for (const row of refresh) {
      await this.prisma.findingControlMapping.update({
        where: { findingId_framework_controlId: { findingId: finding.id, framework: row.framework, controlId: row.controlId } },
        data: { basis: row.basis },
      });
    }
    return { added: fresh.length, removed: stale.length };
  }

  async mappingsFor(findingIds: string[]): Promise<Map<string, MappingView[]>> {
    const out = new Map<string, MappingView[]>(findingIds.map((id) => [id, []]));
    if (findingIds.length === 0) return out;
    const rows = await this.prisma.findingControlMapping.findMany({
      where: { findingId: { in: findingIds }, state: "active" },
      orderBy: [{ framework: "asc" }, { controlId: "asc" }],
    });
    for (const row of rows) out.get(row.findingId)?.push(this.view(row));
    return out;
  }

  private view(row: FindingControlMapping): MappingView {
    return { framework: row.framework, controlId: row.controlId, source: row.source, basis: row.basis, note: row.note };
  }

  /** Prisma filter for findings carrying an active mapping in `framework` (and optionally `controlId`). */
  findingFilter(framework?: string, controlId?: string): Prisma.FindingWhereInput {
    const fw = framework?.trim();
    const control = controlId?.trim();
    if (!fw && !control) return {};
    return { mappings: { some: { state: "active", ...(fw ? { framework: fw } : {}), ...(control ? { controlId: control } : {}) } } };
  }

  async listFrameworks(actor: Actor) {
    assertAllowed(actor.assignments, "grc.read");
    const ctx = await this.context(actor.orgId);
    return {
      items: ctx.registry.frameworks.map(frameworkSummary),
      mappingVersion: ctx.table.version,
      mappingKeys: ctx.table.entries.size,
      problems: validateMappingTable(ctx.table, ctx.registry),
      disclaimer: MAPPING_DISCLAIMER,
    };
  }

  async getFramework(actor: Actor, id: string) {
    assertAllowed(actor.assignments, "grc.read");
    const framework = (await this.context(actor.orgId)).registry.get(id);
    if (!framework) throw new ApiError("NOT_FOUND", "Framework not registered", 404, { framework: id });
    return framework;
  }

  private async requireFinding(actor: Actor, id: string) {
    const finding = await this.prisma.finding.findUnique({ where: { id }, include: { mission: { select: { orgId: true } } } });
    if (!finding || finding.mission.orgId !== actor.orgId) throw new ApiError("NOT_FOUND", "Finding not found", 404);
    return finding;
  }

  async listFindingMappings(actor: Actor, findingId: string) {
    const finding = await this.requireFinding(actor, findingId);
    assertAllowed(actor.assignments, "finding.read", { missionId: finding.missionId });
    const rows = await this.prisma.findingControlMapping.findMany({
      where: { findingId },
      orderBy: [{ framework: "asc" }, { controlId: "asc" }],
    });
    return { items: rows.map((row) => ({ ...this.view(row), state: row.state, createdBy: row.createdBy, createdAt: row.createdAt.toISOString() })) };
  }

  async addMapping(actor: Actor, findingId: string, body: unknown) {
    const finding = await this.requireFinding(actor, findingId);
    assertAllowed(actor.assignments, "grc.map", { missionId: finding.missionId });
    const input = parse(manualBody, body ?? {});
    const { registry } = await this.context(actor.orgId);
    if (!registry.get(input.framework)) throw new ApiError("VALIDATION", "Framework not registered", 400, { framework: input.framework });
    if (!registry.accepts(input.framework, input.controlId)) {
      throw new ApiError("VALIDATION", "Control is not in the framework catalog", 400, { framework: input.framework, controlId: input.controlId });
    }
    const where = { findingId_framework_controlId: { findingId, framework: input.framework, controlId: input.controlId } };
    const existing = await this.prisma.findingControlMapping.findUnique({ where });
    const row = existing
      ? await this.prisma.findingControlMapping.update({
          where,
          data: { state: "active", note: input.note ?? existing.note, ...(existing.source === "auto" && existing.state === "active" ? {} : { source: "manual", createdBy: actor.id }) },
        })
      : await this.prisma.findingControlMapping.create({
          data: {
            id: randomUUID(),
            orgId: actor.orgId,
            missionId: finding.missionId,
            findingId,
            framework: input.framework,
            controlId: input.controlId,
            source: "manual",
            basis: ["manual"],
            note: input.note,
            createdBy: actor.id,
          },
        });
    await this.audit(actor, finding.missionId, "finding.mapping.add", findingId, {
      framework: row.framework,
      controlId: row.controlId,
      source: row.source,
      restored: existing?.state === "suppressed",
      note: input.note ?? null,
    });
    return this.view(row);
  }

  async removeMapping(actor: Actor, findingId: string, framework: string, controlId: string) {
    const finding = await this.requireFinding(actor, findingId);
    assertAllowed(actor.assignments, "grc.map", { missionId: finding.missionId });
    const where = { findingId_framework_controlId: { findingId, framework, controlId } };
    const existing = await this.prisma.findingControlMapping.findUnique({ where });
    if (!existing || existing.state !== "active") throw new ApiError("NOT_FOUND", "Mapping not found", 404, { framework, controlId });
    if (existing.source === "manual") await this.prisma.findingControlMapping.delete({ where });
    else await this.prisma.findingControlMapping.update({ where, data: { state: "suppressed" } });
    await this.audit(actor, finding.missionId, "finding.mapping.remove", findingId, {
      framework,
      controlId,
      source: existing.source,
      suppressed: existing.source !== "manual",
    });
    return { framework, controlId, removed: true, suppressed: existing.source !== "manual" };
  }

  /** Re-resolve every finding in a mission (after catalog/crosswalk changes, or to backfill). */
  async remapMission(actor: Actor, missionId: string) {
    const mission = await this.prisma.mission.findUnique({ where: { id: missionId } });
    if (!mission || mission.orgId !== actor.orgId) throw new ApiError("NOT_FOUND", "Mission not found", 404);
    assertAllowed(actor.assignments, "grc.map", { missionId });
    const ctx = await this.context(actor.orgId);
    const findings = await this.prisma.finding.findMany({ where: { missionId } });
    let added = 0;
    let removed = 0;
    for (const finding of findings) {
      const result = await this.syncFinding(finding, actor.orgId, { ctx });
      added += result.added;
      removed += result.removed;
    }
    await this.audit(actor, missionId, "grc.remap", missionId, { findings: findings.length, added, removed, mappingVersion: ctx.table.version }, "mission");
    return { missionId, findings: findings.length, added, removed, mappingVersion: ctx.table.version };
  }

  private async scopedFindings(actor: Actor, missionId: string | undefined, action: "finding.list" | "grc.export") {
    if (missionId) {
      const mission = await this.prisma.mission.findUnique({ where: { id: missionId } });
      if (!mission || mission.orgId !== actor.orgId) throw new ApiError("NOT_FOUND", "Mission not found", 404);
      assertAllowed(actor.assignments, action, { missionId });
    } else {
      assertAllowed(actor.assignments, action === "grc.export" ? "grc.export" : "grc.report");
    }
    const findings = await this.prisma.finding.findMany({
      where: missionId ? { missionId } : { mission: { orgId: actor.orgId } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const mappings = await this.mappingsFor(findings.map((row) => row.id));
    return findings.map((row): ExportFinding => ({
      id: row.id,
      missionId: row.missionId,
      title: row.title,
      summary: row.summary,
      status: row.status,
      severity: row.severity,
      cweIds: row.cweIds,
      attackTechniques: row.attackTechniques,
      createdAt: row.createdAt.toISOString(),
      mappings: (mappings.get(row.id) ?? []).map(({ framework, controlId, source, basis }) => ({ framework, controlId, source, basis })),
    }));
  }

  private requireRegistered(registry: FrameworkRegistry, framework: string) {
    const entry = registry.get(framework);
    if (!entry) throw new ApiError("NOT_FOUND", "Framework not registered", 404, { framework });
    return entry;
  }

  async coverage(actor: Actor, query: { framework?: string; missionId?: string }) {
    const findings = await this.scopedFindings(actor, query.missionId, "finding.list");
    const { registry } = await this.context(actor.orgId);
    if (!query.framework) {
      return { items: coverageSummaries(registry, findings, query.missionId ?? null), disclaimer: MAPPING_DISCLAIMER };
    }
    return computeCoverage({ framework: this.requireRegistered(registry, query.framework), findings, missionId: query.missionId ?? null });
  }

  async export(actor: Actor, query: { format?: string; framework?: string; missionId?: string; view?: string }): Promise<GrcExport> {
    const format = (query.format ?? "json") as GrcExportFormat;
    if (!EXPORT_FORMATS.includes(format)) throw new ApiError("VALIDATION", "format must be csv, json, sarif, or ocsf", 400, { format });
    const findings = await this.scopedFindings(actor, query.missionId, "grc.export");
    const { registry } = await this.context(actor.orgId);
    const framework = query.framework ? this.requireRegistered(registry, query.framework) : null;
    const scoped = framework
      ? findings.map((finding) => ({ ...finding, mappings: finding.mappings.filter((row) => row.framework === framework.id) }))
      : findings;
    const base = `grc-${slug(framework?.id ?? "all")}-${query.missionId ? query.missionId.slice(0, 8) : "org"}`;
    await this.audit(actor, query.missionId ?? null, "grc.export.mappings", query.missionId ?? null, {
      format,
      framework: framework?.id ?? null,
      view: query.view ?? null,
      findings: findings.length,
    }, query.missionId ? "mission" : "org");
    if (format === "csv") {
      if (query.view === "mappings" || !framework) {
        return { contentType: "text/csv; charset=utf-8", filename: `${base}-mappings.csv`, body: mappingsCsv(scoped, framework?.id) };
      }
      return {
        contentType: "text/csv; charset=utf-8",
        filename: `${base}-coverage.csv`,
        body: coverageCsv(computeCoverage({ framework, findings, missionId: query.missionId ?? null })),
      };
    }
    if (format === "sarif") {
      return { contentType: "application/sarif+json", filename: `${base}.sarif`, body: findingsToSarif(scoped, registry, toolInfo()) };
    }
    if (format === "ocsf") {
      return { contentType: "application/json", filename: `${base}.ocsf.json`, body: findingsToOcsf(scoped, registry, toolInfo()) };
    }
    return {
      contentType: "application/json",
      filename: `${base}.json`,
      body: {
        generatedAt: new Date().toISOString(),
        scope: { missionId: query.missionId ?? null, framework: framework?.id ?? null },
        disclaimer: MAPPING_DISCLAIMER,
        ...(framework ? { coverage: computeCoverage({ framework, findings, missionId: query.missionId ?? null }) } : {}),
        findings: scoped,
      },
    };
  }

  /** Framework controls for a detection rule id (used to annotate detection SARIF/OCSF exports). */
  controlsForRule(ctx: MappingContext): (ruleId: string) => Array<{ framework: string; controlId: string }> {
    const cache = new Map<string, Array<{ framework: string; controlId: string }>>();
    return (ruleId: string) => {
      if (!cache.has(ruleId)) {
        cache.set(ruleId, resolveMappings({ ruleId }, ctx).filter((row) => row.basis[0] !== "any").map(({ framework, controlId }) => ({ framework, controlId })));
      }
      return cache.get(ruleId)!;
    };
  }

  /** Attach resolved framework controls to SARIF ingest items (lab rule, CWE tags, ATT&CK technique). */
  annotateIngest<T extends { items: Array<{ labRuleId: string | null; cweIds: string[]; technique: string | null }> }>(ingested: T, ctx: MappingContext) {
    return {
      ...ingested,
      items: ingested.items.map((item) => ({
        ...item,
        controls: resolveMappings(
          { ruleId: item.labRuleId, cweIds: item.cweIds, attackTechniques: item.technique ? [item.technique] : [] },
          ctx,
        )
          .filter((row) => row.basis[0] !== "any")
          .map(({ framework, controlId }) => ({ framework, controlId })),
      })),
    };
  }

  private async audit(
    actor: Actor,
    missionId: string | null,
    action: string,
    resourceId: string | null,
    payload: Record<string, unknown>,
    resourceType = "finding",
  ) {
    await this.prisma.auditEvent.create({
      data: {
        id: randomUUID(),
        orgId: actor.orgId,
        missionId,
        actorType: "user",
        actorId: actor.id,
        action,
        resourceType,
        resourceId,
        payload: payload as Prisma.InputJsonValue,
      },
    });
  }
}
