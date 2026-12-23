import { Inject, Injectable } from "@nestjs/common";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  Prisma,
  type ControlImpactRecord,
  type ExploitChain,
  type Finding,
  type Member,
  type Mission,
  type RetestResult,
  type RoleAssignment,
} from "@prisma/client";
import {
  SCHEMA_VERSION,
  assetRefSchema,
  auditEventSchema,
  controlImpactRecordSchema,
  exploitChainDraftSchema,
  exploitChainSchema,
  findingSchema,
  hashExploitChain,
  impactTierSchema,
  missionBudgetsSchema,
  missionStatusSchema,
  modelProfileRefSchema,
  modelProfilesSchema,
  retestResultSchema,
  scopeDocumentSchema,
  timeWindowSchema,
  type ScopeDocument,
} from "@aidversary/schema";
import {
  evaluateStart,
  loadGuardrailConfig,
  sandboxStartedAt,
  type GuardedPolicy,
  type GuardrailConfig,
  type StartGuard,
} from "@aidversary/guardrails";
import { listLabTargetPublicFields, loadLabTargets, loadProviderRoutes } from "@aidversary/lab-catalog";
import { assertNetworkPolicy, compileScope, inQuietHours } from "@aidversary/scope-dsl";
import { decryptSecret, encryptSecret, type AppConfig } from "@aidversary/shared";
import { createLocalSpiffeClient, revokeMissionSpiffe, toolAllowlists } from "@aidversary/tool-broker";
import { z, ZodError } from "zod";
import { projectAgentMap } from "./agent-map";
import { ApiError, zodDetails } from "./errors";
import { discoveryUrl as oidcDiscoveryUrl, internalIssuerBase } from "./oidc-urls";
import type { Actor } from "./guards";
import type { ServiceIdentity } from "./auth.service";
import { cursorWhere, encodeCursor, pageParams, pageResult, type PageQuery } from "./pagination";
import { PrismaService } from "./prisma.service";
import {
  ORG_WIDE_ROLES,
  assertAllowed,
  conflictingOperatorRole,
  isRole,
  missionVisibility,
} from "./rbac";
import { buildPacket, decideControl, FRAMEWORK, renderPdf } from "@aidversary/grc";
import { detectRate, fromSarif, loadDetectionRules, replayDetections, toOcsf, toSarif, type DetectionRule } from "@aidversary/detection";
import { LOCAL_EVAL_SUITE_IDS, runLocalEvalSuites, type EvalRunResult } from "@aidversary/eval";
import {
  completeWithOllamaFallback,
  configuredHostedProviders,
  credentialConfigured,
  fetchHostedModelIds,
  HOSTED_KEY_ENV,
  KEY_GATED_PROVIDERS,
  listOllamaModels,
  loadProviderCatalog,
  LOCKED_PROVIDER_HINT,
  missionFormProviderIds,
  providerKeyPresence,
  providerSpec,
  resolveLocalModelDirs,
  scanLocalModels,
  toInventoryModelsFromApi,
  toInventoryModelsFromOllama,
  type ProviderInventoryEntry,
} from "@aidversary/model-gateway";
import { loadVectorPacks, type VectorPack } from "@aidversary/vector";
import { ATTACHMENT_KINDS, templateById, templatesFor } from "./governance";
import { GrcService, type MappingView } from "./grc.service";
import { signServiceToken } from "./service-token";
import { APP_CONFIG } from "./tokens";


const createMissionBody = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(8000).optional(),
  impactTierMax: impactTierSchema,
  assets: z.array(assetRefSchema).min(1),
  exclusions: z.array(assetRefSchema).optional(),
  timeWindow: timeWindowSchema.optional(),
  budgets: missionBudgetsSchema.optional(),
  modelProfiles: modelProfilesSchema.optional(),
  approvers: z.array(z.string().uuid()).optional(),
  killSwitchArmed: z.boolean().optional(),
});

const patchMissionBody = createMissionBody.partial().extend({
  description: z.string().max(8000).nullable().optional(),
  assets: z.array(assetRefSchema).optional(),
});

const archiveBody = z.object({
  expectedUpdatedAt: z.string().datetime().optional(),
  expectedDraftName: z.string().min(1).max(128).optional(),
}).strict();
const archiveView = z.enum(["active", "archived", "all"]);
const ARCHIVABLE_STATUSES = ["draft", "killed", "completed", "failed"];

export type MissionListQuery = PageQuery & { archive?: string };
export type FindingListQuery = PageQuery & { framework?: string; control?: string };
export type OrgAuditQuery = PageQuery & { q?: string; action?: string; missionId?: string; actorType?: string; actorId?: string };

/** Optional mapping hints an agent may send alongside a finding upsert. */
const findingMappingHints = z
  .object({
    ruleId: z.string().max(128).optional(),
    packId: z.string().max(128).optional(),
    mappingKeys: z.array(z.string().max(160)).max(50).optional(),
  })
  .passthrough();

const memberBody = z.object({
  userId: z.string().uuid(),
  email: z.string().email().optional(),
  displayName: z.string().min(1).max(128).optional(),
});

const roleBody = z.object({
  userId: z.string().uuid(),
  role: z.string(),
  missionId: z.string().uuid().optional(),
});

const providerKeyBody = z.object({
  providerId: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  secret: z.string().min(1).max(4096),
});

const providerProbeBody = z.object({
  providerId: z.string().min(1).max(64),
  model: z.string().min(1).max(256),
  prompt: z.string().min(1).max(2000).optional(),
});

const detectionLinesBody = z.object({ lines: z.array(z.string().max(2000)).max(200) }).strict();

const startBody = z.object({ side: z.enum(["red", "blue"]).optional() }).strict();

/** Checks that can fail at authorize time; the rest (window start, budgets) wait for start. */
const AUTHORIZE_GUARDS: ReadonlySet<StartGuard> = new Set(["kill_switch_disarmed", "window_missing", "window_ended"]);
/** Defender work touches no target, so only the arming and window checks apply. */
const DEFENDER_GUARDS: ReadonlySet<StartGuard> = new Set(["kill_switch_disarmed", "window_missing", "window_not_started", "window_ended"]);

const TRANSITIONS: Record<string, string[]> = {
  draft: [],
  pending_authorization: [],
  authorized: ["running", "failed"],
  running: ["paused", "completed", "failed", "kill_requested"],
  paused: ["running", "failed", "kill_requested"],
  kill_requested: ["killed", "failed"],
  killed: [],
  completed: [],
  failed: [],
};

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ApiError("VALIDATION", "Request body is invalid", 400, zodDetails(error.issues));
    }
    throw error;
  }
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function missionView(row: Mission) {
  return {
    id: row.id,
    schemaVersion: row.schemaVersion,
    orgId: row.orgId,
    name: row.name,
    description: row.description,
    status: row.status,
    impactTierMax: row.impactTierMax,
    scope: row.scope,
    modelProfiles: row.modelProfiles,
    budgets: row.budgets,
    compiledPolicy: row.compiledPolicy,
    createdBy: row.createdBy,
    authorizedBy: row.authorizedBy,
    authorizedAt: iso(row.authorizedAt),
    windowStart: iso(row.windowStart),
    windowEnd: iso(row.windowEnd),
    killSwitchArmed: row.killSwitchArmed,
    archivedAt: iso(row.archivedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

type RosterRow = {
  id: string;
  missionId: string;
  missionName: string;
  missionStatus: string;
  role: string | null;
  source: string;
  lastSeenAt: string;
  status: string;
};

type OrchestratorSandbox = {
  id: string;
  name?: string;
  missionId: string;
  state?: string;
  network?: string;
  driver?: "docker";
  identity?: string;
  spiffePreferred?: boolean;
};

type CompiledPolicyView = {
  destinations?: Array<{ value?: string; host?: string }>;
  timeWindow?: { quietHours?: Array<{ start: string; end: string }> };
};

function memberView(member: Member) {
  return {
    id: member.id,
    userId: member.userId,
    email: member.email,
    displayName: member.displayName,
    createdAt: member.createdAt.toISOString(),
  };
}

function roleRef(row: RoleAssignment) {
  return { id: row.id, userId: row.userId, role: row.role, missionId: row.missionId };
}

function ollamaDetail(ollama: { ok: boolean; models: string[]; detail?: string }): string {
  if (!ollama.ok) return ollama.detail ?? "Ollama unreachable.";
  return ollama.models.length ? `${ollama.models.length} installed tag(s).` : "Ollama reachable but no tags installed.";
}

function textContent(contentText: string) {
  return {
    contentText,
    contentHash: createHash("sha256").update(contentText, "utf8").digest("hex"),
    byteLength: Buffer.byteLength(contentText, "utf8"),
  };
}

function assertTemplateKind(kind: string): asserts kind is "roe" | "dpa" {
  if (kind !== "roe" && kind !== "dpa") {
    throw new ApiError("NOT_FOUND", "Unknown template kind", 404, { kind });
  }
}

@Injectable()
export class ControlService {
  /** Loaded once at boot; an invalid guardrail layer stops the API instead of running unguarded. */
  private readonly guardrails: GuardrailConfig = loadGuardrailConfig(process.env);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(GrcService) private readonly grc: GrcService,
  ) {}

  async getOrg(actor: Actor, orgId: string) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "org.read");
    const org = await this.prisma.org.findUnique({ where: { id: orgId } });
    if (!org) throw new ApiError("NOT_FOUND", "Org not found", 404);
    const caller = { userId: actor.id, roles: actor.assignments };
    const base = { id: org.id, name: org.name, createdAt: org.createdAt.toISOString(), caller };
    if (!actor.assignments.some((assignment) => assignment.role === "platform_admin")) return base;
    const [members, roleAssignments] = await Promise.all([
      this.prisma.member.findMany({ where: { orgId }, orderBy: { createdAt: "asc" } }),
      this.prisma.roleAssignment.findMany({ where: { orgId }, orderBy: { createdAt: "asc" } }),
    ]);
    return {
      ...base,
      members: members.map(memberView),
      roleAssignments: roleAssignments.map((role) => ({
        id: role.id,
        userId: role.userId,
        role: role.role,
        missionId: role.missionId,
        createdAt: role.createdAt.toISOString(),
      })),
    };
  }

  async createMember(actor: Actor, orgId: string, body: unknown) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "member.create");
    const input = parse(memberBody, body);
    const existing = await this.prisma.member.findUnique({
      where: { orgId_userId: { orgId, userId: input.userId } },
    });
    const member = existing
      ? await this.prisma.member.update({
          where: { id: existing.id },
          data: { email: input.email ?? existing.email, displayName: input.displayName ?? existing.displayName },
        })
      : await this.prisma.member.create({
          data: {
            id: randomUUID(),
            orgId,
            userId: input.userId,
            email: input.email,
            displayName: input.displayName,
          },
        });
    if (!existing) {
      await this.audit({
        orgId,
        actorId: actor.id,
        action: "member.create",
        resourceType: "member",
        resourceId: member.id,
        payload: { userId: input.userId },
      });
    }
    return {
      created: !existing,
      member: memberView(member),
    };
  }

  async assignRole(actor: Actor, orgId: string, body: unknown) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "role.assign");
    const input = parse(roleBody, body);
    if (!isRole(input.role)) {
      throw new ApiError("VALIDATION", "Unknown role", 400, { role: input.role });
    }
    const orgWide = ORG_WIDE_ROLES.has(input.role);
    if (orgWide && input.missionId) {
      throw new ApiError("VALIDATION", "This role is org-wide and cannot be mission-scoped", 400);
    }
    if (!orgWide && !input.missionId) {
      throw new ApiError("VALIDATION", "This role requires a missionId", 400);
    }
    const member = await this.prisma.member.findUnique({
      where: { orgId_userId: { orgId, userId: input.userId } },
    });
    if (!member) throw new ApiError("NOT_FOUND", "User is not a member of this org", 404);
    if (input.missionId) {
      const mission = await this.prisma.mission.findUnique({ where: { id: input.missionId } });
      if (!mission || mission.orgId !== orgId) throw new ApiError("NOT_FOUND", "Mission not found", 404);
    }
    const other = conflictingOperatorRole(input.role);
    if (other && input.missionId) {
      const clash = await this.prisma.roleAssignment.findFirst({
        where: { orgId, userId: input.userId, role: other, missionId: input.missionId },
      });
      if (clash) {
        throw new ApiError("FORBIDDEN_SOD", "A user cannot be red and blue on the same mission", 403, {
          userId: input.userId,
          missionId: input.missionId,
        });
      }
    }
    const existing = await this.prisma.roleAssignment.findFirst({
      where: { orgId, userId: input.userId, role: input.role, missionId: input.missionId ?? null },
    });
    if (existing) {
      return roleRef(existing);
    }
    const created = await this.prisma.roleAssignment.create({
      data: {
        id: randomUUID(),
        orgId,
        userId: input.userId,
        role: input.role,
        missionId: input.missionId,
      },
    });
    await this.audit({
      orgId,
      actorId: actor.id,
      action: "role.assign",
      resourceType: "role_assignment",
      resourceId: created.id,
      missionId: input.missionId,
      payload: { userId: input.userId, role: input.role, missionId: input.missionId ?? null },
    });
    return roleRef(created);
  }

  async getProfiles(actor: Actor, orgId: string) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "profile.read");
    const rows = await this.prisma.orgModelProfile.findMany({ where: { orgId } });
    const profiles: Record<string, { providerId: string; model: string; params?: unknown }> = {};
    for (const row of rows) {
      profiles[row.name] = { providerId: row.providerId, model: row.model, ...(row.params ? { params: row.params } : {}) };
    }
    return profiles;
  }

  async putProfiles(actor: Actor, orgId: string, body: unknown) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "profile.write");
    const raw = parse(z.record(z.string(), z.unknown()), body);
    const grcRaw = raw.grc;
    const agentProfiles = { ...raw };
    delete agentProfiles.grc;
    const profiles = parse(modelProfilesSchema, agentProfiles);
    const grcProfile = grcRaw === undefined ? undefined : parse(modelProfileRefSchema, grcRaw);
    const stored = { ...profiles, ...(grcProfile ? { grc: grcProfile } : {}) };
    if (!Object.values(stored).some(Boolean)) return this.getProfiles(actor, orgId);
    await this.prisma.$transaction(async (tx) => {
      await tx.orgModelProfile.deleteMany({ where: { orgId } });
      for (const [name, profile] of Object.entries(stored)) {
        if (!profile) continue;
        await tx.orgModelProfile.create({
          data: {
            orgId,
            name,
            providerId: profile.providerId,
            model: profile.model,
            params: profile.params === undefined ? undefined : asJson(profile.params),
          },
        });
      }
    });
    await this.audit({
      orgId,
      actorId: actor.id,
      action: "model_profile.update",
      resourceType: "org",
      resourceId: orgId,
      payload: { names: Object.keys(stored) },
    });
    return stored;
  }

  async listProviderKeys(actor: Actor, orgId: string, query: PageQuery) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "provider_key.read");
    const page = pageParams(query);
    const rows = await this.prisma.providerKey.findMany({
      where: { orgId, ...(cursorWhere(page.cursor) as Prisma.ProviderKeyWhereInput) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: page.limit + 1,
    });
    const paged = pageResult(rows, page.limit);
    return {
      items: paged.items.map((row) => ({
        id: row.id,
        providerId: row.providerId,
        name: row.name,
        createdBy: row.createdBy,
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: paged.nextCursor,
    };
  }

  async createProviderKey(actor: Actor, orgId: string, body: unknown) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "provider_key.write");
    const input = parse(providerKeyBody, body);
    const id = randomUUID();
    const created = await this.prisma.providerKey.create({
      data: {
        id,
        orgId,
        providerId: input.providerId,
        name: input.name,
        ciphertext: encryptSecret(this.config.secretsKey, input.secret),
        createdBy: actor.id,
      },
    });
    await this.audit({
      orgId,
      actorId: actor.id,
      action: "provider_key.create",
      resourceType: "provider_key",
      resourceId: id,
      payload: { providerId: input.providerId, name: input.name },
    });
    return {
      id: created.id,
      providerId: created.providerId,
      name: created.name,
      createdAt: created.createdAt.toISOString(),
    };
  }

  async deleteProviderKey(actor: Actor, orgId: string, id: string) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "provider_key.write");
    const existing = await this.prisma.providerKey.findFirst({ where: { id, orgId } });
    if (!existing) throw new ApiError("NOT_FOUND", "Provider key not found", 404);
    await this.prisma.providerKey.delete({ where: { id } });
    await this.audit({
      orgId,
      actorId: actor.id,
      action: "provider_key.delete",
      resourceType: "provider_key",
      resourceId: id,
      payload: { providerId: existing.providerId, name: existing.name },
    });
  }

  async listAgents(actor: Actor, orgId: string, query: PageQuery) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "agent.roster");
    const visibility = missionVisibility(actor.assignments);
    const missions = await this.prisma.mission.findMany({
      where: {
        orgId,
        ...(visibility.all ? {} : { id: { in: visibility.ids } }),
      },
      select: { id: true, name: true, status: true },
    });
    return this.pageRoster(await this.rosterForMissions(missions), query);
  }

  async listMissionAgents(actor: Actor, missionId: string, query: PageQuery) {
    const mission = await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "agent.roster", { missionId });
    return this.pageRoster(await this.rosterForMissions([{ id: mission.id, name: mission.name, status: mission.status }]), query);
  }

  async listOrgControls(actor: Actor, orgId: string, query: PageQuery) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "control.read");
    const visibility = missionVisibility(actor.assignments);
    return this.pageControls(
      {
        mission: {
          orgId,
          ...(visibility.all ? {} : { id: { in: visibility.ids } }),
        },
      },
      query,
    );
  }

  async usage(actor: Actor, orgId: string, query: PageQuery) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "usage.read");
    pageParams(query);
    return { items: [], nextCursor: null };
  }

  async listMissions(actor: Actor, query: MissionListQuery) {
    assertAllowed(actor.assignments, "mission.list");
    const visibility = missionVisibility(actor.assignments);
    const page = pageParams(query);
    const archive = parse(archiveView, query.archive ?? "active");
    const rows = await this.prisma.mission.findMany({
      where: {
        orgId: actor.orgId,
        ...(archive === "all" ? {} : { archivedAt: archive === "active" ? null : { not: null } }),
        ...(visibility.all ? {} : { id: { in: visibility.ids } }),
        ...(cursorWhere(page.cursor) as Prisma.MissionWhereInput),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: page.limit + 1,
    });
    const paged = pageResult(rows, page.limit);
    return { items: paged.items.map(missionView), nextCursor: paged.nextCursor };
  }

  async createMission(actor: Actor, body: unknown) {
    assertAllowed(actor.assignments, "mission.create");
    const input = parse(createMissionBody, body);
    const stored = this.missionColumns(input);
    const id = randomUUID();
    const row = await this.prisma.mission.create({
      data: {
        id,
        schemaVersion: SCHEMA_VERSION,
        orgId: actor.orgId,
        name: input.name,
        description: input.description,
        status: "draft",
        impactTierMax: stored.impactTierMax,
        scope: asJson(stored.scope),
        modelProfiles: asJson(stored.modelProfiles),
        budgets: asJson(stored.budgets),
        createdBy: actor.id,
        windowStart: stored.windowStart,
        windowEnd: stored.windowEnd,
        killSwitchArmed: input.killSwitchArmed ?? true,
      },
    });
    await this.auditMission(actor, id, "mission.create", { name: input.name });
    return missionView(row);
  }

  async getMission(actor: Actor, id: string) {
    const mission = await this.requireMission(actor, id);
    assertAllowed(actor.assignments, "mission.read", { missionId: id });
    return missionView(mission);
  }

  async setMissionArchived(actor: Actor, id: string, archived: boolean, body?: unknown) {
    assertAllowed(actor.assignments, "mission.archive", { missionId: id });
    const { expectedUpdatedAt, expectedDraftName } = parse(archiveBody, body ?? {});
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.mission.findFirst({ where: { id, orgId: actor.orgId } });
      if (!current) throw new ApiError("NOT_FOUND", "Mission not found", 404);
      if (expectedDraftName !== undefined && (current.status !== "draft" || current.name !== expectedDraftName)) {
        throw new ApiError("CONFLICT_STATE", "Mission no longer matches the expected draft", 409);
      }
      if (Boolean(current.archivedAt) === archived) return missionView(current);
      if (archived && !ARCHIVABLE_STATUSES.includes(current.status)) {
        throw new ApiError("CONFLICT_STATE", "Only drafts and finished missions can be archived", 409, { status: current.status });
      }

      const archivedAt = archived ? new Date() : null;
      const moved = await tx.mission.updateMany({
        where: {
          id,
          orgId: actor.orgId,
          archivedAt: current.archivedAt,
          status: current.status,
          name: expectedDraftName,
          updatedAt: expectedUpdatedAt ? new Date(expectedUpdatedAt) : current.updatedAt,
        },
        data: { archivedAt },
      });
      const row = await tx.mission.findUniqueOrThrow({ where: { id } });
      if (moved.count === 0) {
        if (Boolean(row.archivedAt) === archived) return missionView(row);
        throw new ApiError("CONFLICT_STATE", "Mission changed; reload it and retry", 409);
      }
      await tx.auditEvent.create({
        data: {
          id: randomUUID(),
          orgId: actor.orgId,
          missionId: id,
          actorType: "user",
          actorId: actor.id,
          action: archived ? "mission.archive" : "mission.restore",
          resourceType: "mission",
          resourceId: id,
          payload: { status: current.status, archivedAt: iso(archivedAt), previousArchivedAt: iso(current.archivedAt) },
        },
      });
      return missionView(row);
    });
  }

  async updateMission(actor: Actor, id: string, body: unknown) {
    const existing = await this.requireMission(actor, id);
    assertAllowed(actor.assignments, "mission.update", { missionId: id });
    this.assertUnarchived(existing);
    if (existing.status !== "draft") {
      throw new ApiError("CONFLICT_STATE", "Missions can only be edited while draft", 409, { status: existing.status });
    }
    const patch = parse(patchMissionBody, body);
    const scope = existing.scope as ScopeDocument;
    const input = {
      name: patch.name ?? existing.name,
      description: patch.description === undefined ? existing.description ?? undefined : patch.description ?? undefined,
      impactTierMax: patch.impactTierMax ?? (existing.impactTierMax as ScopeDocument["impactTierMax"]),
      assets: patch.assets ?? scope.assets,
      exclusions: patch.exclusions ?? scope.exclusions,
      timeWindow: patch.timeWindow === undefined ? scope.timeWindow : patch.timeWindow,
      budgets: (patch.budgets ?? existing.budgets) as ScopeDocument["budgets"],
      modelProfiles: (patch.modelProfiles ?? existing.modelProfiles) as ScopeDocument["modelProfiles"],
      approvers: patch.approvers ?? scope.approvers,
      killSwitchArmed: patch.killSwitchArmed ?? existing.killSwitchArmed,
    };
    const stored = this.missionColumns(input);
    const row = await this.prisma.mission.update({
      where: { id, archivedAt: null, status: "draft" },
      data: {
        name: input.name,
        description: patch.description === null ? null : input.description,
        impactTierMax: stored.impactTierMax,
        scope: asJson(stored.scope),
        modelProfiles: asJson(stored.modelProfiles),
        budgets: asJson(stored.budgets),
        windowStart: stored.windowStart,
        windowEnd: stored.windowEnd,
        killSwitchArmed: input.killSwitchArmed,
      },
    });
    await this.auditMission(actor, id, "mission.update", { fields: Object.keys(patch) });
    return missionView(row);
  }

  async authorize(actor: Actor, id: string) {
    const existing = await this.requireMission(actor, id);
    assertAllowed(actor.assignments, "mission.authorize", { missionId: id });
    this.assertUnarchived(existing);
    if (existing.status !== "draft") {
      throw new ApiError("CONFLICT_STATE", "Only a draft mission can be authorized", 409, { status: existing.status });
    }
    const orgSettings = await this.orgSettings(actor.orgId);
    const compiled = compileScope(existing.scope, {
      providerRoutes: loadProviderRoutes({ orgProviderRoutes: orgSettings.providerRoutes }),
      labTargets: orgSettings.labTargets,
      guardrails: this.guardrails,
    });
    if (!compiled.ok) {
      await this.auditMission(actor, id, "mission.authorize", { result: "denied", errors: compiled.errors });
      throw new ApiError("SCOPE_INVALID", "Scope failed closed", 400, { errors: compiled.errors });
    }
    const violations = this.startViolations(existing, compiled.policy, null, AUTHORIZE_GUARDS);
    if (violations.length) {
      await this.auditMission(actor, id, "mission.authorize", { result: "denied", violations });
      throw new ApiError("GUARDRAIL_DENIED", `Guardrails block authorize: ${violations.map((v) => v.message).join("; ")}`, 409, {
        phase: "authorize",
        violations,
      });
    }
    const row = await this.prisma.mission.update({
      where: { id, archivedAt: null, status: "draft" },
      data: {
        status: "authorized",
        authorizedBy: actor.id,
        authorizedAt: new Date(),
        compiledPolicy: asJson(compiled.policy),
      },
    });
    await this.auditMission(actor, id, "mission.authorize", { result: "authorized" });
    return missionView(row);
  }

  async start(actor: Actor, id: string, body: unknown) {
    const existing = await this.requireMission(actor, id);
    const input = parse(startBody, body ?? {});
    assertAllowed(actor.assignments, "mission.start", { missionId: id, side: input.side });
    this.assertUnarchived(existing);
    const side = input.side ?? "red";
    if (inQuietHours(this.policyOf(existing).timeWindow)) {
      throw new ApiError("CONFLICT_STATE", "Quiet hours block start", 409, { status: existing.status });
    }
    if (side === "blue") return this.startDefender(actor, existing);
    if (!this.config.ORCHESTRATOR_URL) {
      throw new ApiError("CONFLICT_STATE", "No mission runner is configured", 409, { status: existing.status });
    }
    if (existing.status !== "authorized" && existing.status !== "paused") {
      throw new ApiError("CONFLICT_STATE", "Mission cannot be started from this state", 409, { status: existing.status });
    }
    await this.enforceGuards(existing, existing.status === "paused" ? "resume" : "start", { orgId: actor.orgId, actorId: actor.id, actorType: "user" });
    if (existing.status === "paused") {
      // Running must be visible before the runner thaws the sandbox: resume re-queues an interrupted pass,
      // and a pass that still sees "paused" exits without completing the mission.
      const row = await this.prisma.mission.update({ where: { id }, data: { status: "running" } });
      try {
        await this.callRunner(id, "resume");
      } catch (error) {
        await this.prisma.mission.update({ where: { id }, data: { status: "paused" } });
        throw error;
      }
      await this.auditMission(actor, id, "mission.start", { side, resumed: true });
      return missionView(row);
    }
    const policy = this.policyOf(existing);
    try {
      assertNetworkPolicy(policy);
    } catch (error) {
      throw new ApiError("SCOPE_INVALID", "Scope failed closed", 400, {
        errors: [error instanceof Error ? error.message : "network policy rejected"],
      });
    }
    await this.auditMission(actor, id, "mission.start", { side });
    await this.callRunner(id, "start");
    return missionView(await this.findMission(id));
  }

  private async startDefender(actor: Actor, existing: Mission) {
    if (!["authorized", "paused", "running", "completed"].includes(existing.status)) {
      throw new ApiError("CONFLICT_STATE", "Mission cannot be started from this state", 409, { status: existing.status });
    }
    await this.enforceGuards(existing, "start_blue", { orgId: actor.orgId, actorId: actor.id, actorType: "user" }, DEFENDER_GUARDS);
    const open = await this.prisma.finding.count({
      where: { missionId: existing.id, status: { in: ["validated", "remediating", "retesting", "regressed"] } },
    });
    if (open < 1) {
      throw new ApiError("CONFLICT_STATE", "Blue workers start only after a validated finding", 409, { status: existing.status });
    }
    const approvals = await this.prisma.remediateApproval.findMany({ where: { missionId: existing.id } });
    if (new Set(approvals.map((row) => row.userId)).size < 2) {
      throw new ApiError("FORBIDDEN_SOD", "Defender work requires two distinct approvals", 403);
    }
    if (this.config.ORCHESTRATOR_URL) {
      if (existing.status === "paused") {
        throw new ApiError("CONFLICT_STATE", "Resume the mission before starting blue workers", 409, { status: existing.status });
      }
      if (existing.status === "authorized" || existing.status === "completed") {
        await this.prisma.mission.update({ where: { id: existing.id }, data: { status: "running" } });
      }
      try {
        await this.callRunner(existing.id, "defend");
      } catch (error) {
        if (existing.status === "completed" || existing.status === "authorized") {
          await this.prisma.mission.update({ where: { id: existing.id }, data: { status: existing.status } });
        }
        throw error;
      }
    }
    await this.auditMission(actor, existing.id, "mission.start", { side: "blue" });
    return missionView(await this.findMission(existing.id));
  }

  async pause(actor: Actor, id: string) {
    const existing = await this.requireMission(actor, id);
    assertAllowed(actor.assignments, "mission.pause", { missionId: id });
    if (existing.status !== "running") {
      throw new ApiError("CONFLICT_STATE", "Only a running mission can be paused", 409, { status: existing.status });
    }
    if (this.config.ORCHESTRATOR_URL) await this.callRunner(id, "pause");
    const row = await this.prisma.mission.update({ where: { id }, data: { status: "paused" } });
    await this.auditMission(actor, id, "mission.pause");
    return missionView(row);
  }

  async kill(actor: Actor, id: string) {
    const existing = await this.requireMission(actor, id);
    assertAllowed(actor.assignments, "mission.kill", { missionId: id });
    const runner = Boolean(this.config.ORCHESTRATOR_URL);
    if (runner && existing.status === "kill_requested") {
      // Earlier kill reached the DB but not the runner (e.g. runner was down): retry teardown instead of wedging.
      await this.callRunner(existing.id, "kill");
    } else {
      await this.killMission(actor.orgId, existing.id, actor.id, "user", !runner);
      if (runner) await this.callRunner(existing.id, "kill");
    }
    return missionView(await this.findMission(existing.id));
  }

  async globalKill(actor: Actor, orgId: string) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "org.kill");
    const targets = await this.prisma.mission.findMany({
      where: { orgId, status: { in: ["running", "paused", "kill_requested"] } },
      orderBy: { createdAt: "asc" },
    });
    const killed: string[] = [];
    const failed: string[] = [];
    const runner = Boolean(this.config.ORCHESTRATOR_URL);
    for (const mission of targets) {
      try {
        if (mission.status !== "kill_requested") {
          await this.killMission(orgId, mission.id, actor.id, "user", !runner);
        }
        if (runner) await this.callRunner(mission.id, "kill");
        killed.push(mission.id);
      } catch {
        // One unreachable runner or racing kill must not leave the remaining missions running.
        failed.push(mission.id);
      }
    }
    await this.audit({
      orgId,
      actorId: actor.id,
      action: "kill_switch",
      resourceType: "org",
      resourceId: orgId,
      payload: { missionIds: killed, failedMissionIds: failed },
    });
    if (failed.length > 0) {
      throw new ApiError("RUNNER_UNAVAILABLE", "Kill requested but some missions could not be torn down", 503, { killed, failed });
    }
    return { killed };
  }

  async listAudit(actor: Actor, id: string, query: PageQuery) {
    await this.requireMission(actor, id);
    assertAllowed(actor.assignments, "audit.read", { missionId: id });
    return this.pageAudit({ orgId: actor.orgId, missionId: id }, query);
  }

  async listOrgAudit(actor: Actor, orgId: string, query: OrgAuditQuery) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "audit.read");
    const missionId = query.missionId?.trim() || undefined;
    if (missionId) await this.requireMission(actor, missionId);
    const q = query.q?.trim();
    const action = query.action?.trim();
    const actorType = query.actorType?.trim();
    const actorId = query.actorId?.trim();
    return this.pageAudit(
      {
        orgId,
        ...(missionId ? { missionId } : {}),
        ...(action ? { action: { contains: action, mode: "insensitive" } } : {}),
        ...(actorType ? { actorType } : {}),
        ...(actorId ? { actorId: { contains: actorId, mode: "insensitive" } } : {}),
        ...(q
          ? {
              OR: [
                { action: { contains: q, mode: "insensitive" } },
                { actorId: { contains: q, mode: "insensitive" } },
                { resourceType: { contains: q, mode: "insensitive" } },
                { resourceId: { contains: q, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      query,
    );
  }

  private async pageAudit(where: Prisma.AuditEventWhereInput, query: PageQuery) {
    const page = pageParams(query);
    const rows = await this.prisma.auditEvent.findMany({
      where: { ...where, ...(cursorWhere(page.cursor) as Prisma.AuditEventWhereInput) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: page.limit + 1,
    });
    const paged = pageResult(rows, page.limit);
    return {
      items: paged.items.map((event) => ({
        id: event.id,
        orgId: event.orgId,
        missionId: event.missionId,
        actorType: event.actorType,
        actorId: event.actorId,
        action: event.action,
        resourceType: event.resourceType,
        resourceId: event.resourceId,
        payload: event.payload,
        createdAt: event.createdAt.toISOString(),
      })),
      nextCursor: paged.nextCursor,
    };
  }

  async agentMap(actor: Actor, id: string) {
    const mission = await this.requireMission(actor, id);
    assertAllowed(actor.assignments, "agent_map.read", { missionId: id });
    const [events, findings, retests] = await Promise.all([
      this.prisma.auditEvent.findMany({
        where: { orgId: actor.orgId, missionId: id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      this.prisma.finding.findMany({
        where: { missionId: id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      this.prisma.retestResult.findMany({
        where: { missionId: id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    ]);
    return projectAgentMap({
      missionId: mission.id,
      missionName: mission.name,
      missionStatus: mission.status,
      missionCreatedAt: mission.createdAt,
      createdBy: mission.createdBy,
      events,
      findings,
      retests,
    });
  }

  async listFindings(actor: Actor, missionId: string, query: FindingListQuery) {
    await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "finding.list", { missionId });
    const page = pageParams(query);
    const rows = await this.prisma.finding.findMany({
      where: {
        missionId,
        ...this.grc.findingFilter(query.framework, query.control),
        ...(cursorWhere(page.cursor) as Prisma.FindingWhereInput),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: page.limit + 1,
    });
    const paged = pageResult(rows, page.limit);
    const mappings = await this.grc.mappingsFor(paged.items.map((row) => row.id));
    return { items: paged.items.map((row) => this.findingView(row, mappings.get(row.id))), nextCursor: paged.nextCursor };
  }

  async getFinding(actor: Actor, id: string) {
    const finding = await this.requireOrgFinding(actor, id);
    assertAllowed(actor.assignments, "finding.read", { missionId: finding.missionId });
    return this.findingView(finding, (await this.grc.mappingsFor([id])).get(id));
  }

  async rejectFinding(actor: Actor, id: string) {
    const finding = await this.requireOrgFinding(actor, id);
    assertAllowed(actor.assignments, "finding.reject", { missionId: finding.missionId });
    if (finding.status !== "candidate") {
      throw new ApiError("CONFLICT_STATE", "Only a candidate finding can be rejected", 409, { status: finding.status });
    }
    const row = await this.prisma.finding.update({ where: { id }, data: { status: "rejected" } });
    await this.grc.syncFinding(row, actor.orgId);
    await this.audit({
      orgId: actor.orgId,
      actorId: actor.id,
      action: "finding.reject",
      resourceType: "finding",
      resourceId: id,
      missionId: finding.missionId,
      payload: {},
    });
    return this.findingView(row);
  }

  async getChain(actor: Actor, id: string) {
    const chain = await this.prisma.exploitChain.findUnique({ where: { id } });
    if (!chain) throw new ApiError("NOT_FOUND", "Exploit chain not found", 404);
    await this.requireMission(actor, chain.missionId);
    assertAllowed(actor.assignments, "chain.read", { missionId: chain.missionId });
    return this.chainView(chain);
  }

  async getRetest(actor: Actor, id: string) {
    const retest = await this.prisma.retestResult.findUnique({ where: { id } });
    if (!retest) throw new ApiError("NOT_FOUND", "Retest not found", 404);
    await this.requireMission(actor, retest.missionId);
    assertAllowed(actor.assignments, "retest.read", { missionId: retest.missionId });
    return this.retestView(retest);
  }

  async listChains(actor: Actor, missionId: string, query: PageQuery) {
    await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "chain.read", { missionId });
    const page = pageParams(query);
    const rows = await this.prisma.exploitChain.findMany({
      where: { missionId, ...(cursorWhere(page.cursor) as Prisma.ExploitChainWhereInput) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: page.limit + 1,
    });
    const paged = pageResult(rows, page.limit);
    return { items: paged.items.map((row) => this.chainListView(row)), nextCursor: paged.nextCursor };
  }

  async listRetests(actor: Actor, missionId: string, query: PageQuery) {
    await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "retest.read", { missionId });
    const page = pageParams(query);
    const rows = await this.prisma.retestResult.findMany({
      where: { missionId, ...(cursorWhere(page.cursor) as Prisma.RetestResultWhereInput) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: page.limit + 1,
    });
    const paged = pageResult(rows, page.limit);
    return { items: paged.items.map((row) => this.retestView(row)), nextCursor: paged.nextCursor };
  }

  async listSandboxes(actor: Actor, orgId: string, query: PageQuery) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "sandbox.list");
    const visibility = missionVisibility(actor.assignments);
    pageParams(query);
    const live = await this.fetchOrchestratorSandboxes();
    if (live) {
      const missionIds = [...new Set(live.map((row) => row.missionId))];
      const missions = missionIds.length
        ? await this.prisma.mission.findMany({
            where: {
              orgId,
              id: { in: missionIds },
              ...(visibility.all ? {} : { id: { in: visibility.ids } }),
            },
          })
        : [];
      const byId = new Map(missions.map((mission) => [mission.id, mission]));
      const items = live
        .filter((row) => byId.has(row.missionId))
        .map((row) => {
          const mission = byId.get(row.missionId)!;
          return {
            id: row.name || `aidversary-worker-${row.missionId}`,
            containerId: row.id,
            missionId: row.missionId,
            missionName: mission.name,
            missionStatus: mission.status,
            driver: row.driver ?? ("docker" as const),
            network: row.network ?? `aidversary-sbx-${row.missionId}`,
            state: row.state ?? "unknown",
            identity: row.identity ?? "hmac-worker-token",
            spiffePreferred: Boolean(row.spiffePreferred),
            source: "orchestrator" as const,
          };
        });
      return { items, nextCursor: null, source: "orchestrator" as const };
    }
    const missions = await this.prisma.mission.findMany({
      where: {
        orgId,
        status: { in: ["running", "paused"] },
        ...(visibility.all ? {} : { id: { in: visibility.ids } }),
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    const items = missions.map((mission) => ({
      id: `aidversary-worker-${mission.id}`,
      containerId: null as string | null,
      missionId: mission.id,
      missionName: mission.name,
      missionStatus: mission.status,
      driver: "docker" as const,
      network: `aidversary-sbx-${mission.id}`,
      state: "derived" as const,
      identity: "hmac-worker-token",
      spiffePreferred: false,
      source: "mission-derived" as const,
    }));
    return { items, nextCursor: null, source: "mission-derived" as const };
  }

  /** Installed Ollama tags for mission form chips (same inventory as gateway status). */
  async listOllamaInventory(actor: Actor) {
    assertAllowed(actor.assignments, "ops.read");
    const ollama = await this.ollamaInventory();
    return {
      ok: ollama.ok,
      models: ollama.models,
      url: ollama.url,
      detail: ollamaDetail(ollama),
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Multi-provider model inventory for New Mission chips.
   * Hosted providers without env/org keys are locked (no secret values ever returned).
   */
  async listProviderInventory(actor: Actor) {
    assertAllowed(actor.assignments, "ops.read");
    const orgId = actor.orgId;
    const orgKeys = await this.prisma.providerKey.findMany({
      where: { orgId },
      select: { providerId: true },
    });
    const orgProviderIds = orgKeys.map((row) => row.providerId);
    const ollama = await this.ollamaInventory();
    const localDirs = resolveLocalModelDirs({
      ...process.env,
      AIDVERSARY_LOCAL_MODEL_DIRS:
        this.config.AIDVERSARY_LOCAL_MODEL_DIRS ??
        process.env.AIDVERSARY_LOCAL_MODEL_DIRS ??
        this.config.LOCAL_MODELS_DIRS ??
        process.env.LOCAL_MODELS_DIRS,
      LOCAL_MODELS_DIRS: this.config.LOCAL_MODELS_DIRS ?? process.env.LOCAL_MODELS_DIRS,
      HOME: process.env.HOME,
    });
    // Org override (optional JSON string array on org.settings.localModelDirs) — modular for cloud.
    const orgLocalDirs = await this.orgLocalModelDirs(orgId);
    const scanDirs = orgLocalDirs.length > 0 ? orgLocalDirs : localDirs;
    const localModels = scanLocalModels(scanDirs);
    const providers: ProviderInventoryEntry[] = [];

    for (const id of missionFormProviderIds(loadProviderCatalog())) {
      if (id === "ollama") {
        providers.push({
          id,
          available: true,
          keySource: null,
          models: toInventoryModelsFromOllama(ollama.ok ? ollama.models : []),
          detail: ollamaDetail(ollama),
        });
        continue;
      }
      if (id === "local") {
        providers.push({
          id,
          available: true,
          keySource: null,
          models: localModels.map((model) => ({
            id: model.id,
            family: model.family,
            source: model.source,
            label: model.label,
            // Paths stay server-side only — omit from API payload.
          })),
          detail: localModels.length
            ? `${localModels.length} local GGUF/HF model(s) under ${scanDirs.filter((dir) => localModels.some((model) => model.path?.startsWith(dir))).join(", ") || scanDirs[0]}.`
            : scanDirs.length
              ? `No local models found under configured roots (${scanDirs.slice(0, 2).join(" · ")}).`
              : "No local model roots configured (set AIDVERSARY_LOCAL_MODEL_DIRS or org.settings.localModelDirs).",
        });
        continue;
      }

      const presence = providerKeyPresence(id, process.env, orgProviderIds);
      if (id === "claude-code") {
        const spec = providerSpec("claude-code");
        const available = Boolean(spec && credentialConfigured("claude-code", process.env, {}, loadProviderCatalog()));
        providers.push({
          id,
          available,
          lockedReason: available ? undefined : "Claude Code CLI is not available on this host.",
          keySource: available ? "env" : null,
          models: [],
          detail: available
            ? "Claude Code CLI is available. Pick any model name the local CLI accepts."
            : "Install and sign in to the Claude Code CLI, or set AIDVERSARY_CLAUDE_CODE_BIN.",
        });
        continue;
      }
      if (KEY_GATED_PROVIDERS.has(id) && !presence.configured) {
        providers.push({
          id,
          available: false,
          lockedReason: LOCKED_PROVIDER_HINT,
          keySource: null,
          models: [],
          detail: presence.envName ? `Missing ${presence.envName} (env or org provider-keys).` : LOCKED_PROVIDER_HINT,
        });
        continue;
      }

      const apiKey = await this.resolveProviderApiKey(orgId, id);
      let models = toInventoryModelsFromApi([]);
      let detail = presence.configured ? "Key present; inventory empty." : undefined;
      if (apiKey) {
        const compatible = (this.config.OPENAI_COMPATIBLE_BASE ?? process.env.OPENAI_COMPATIBLE_BASE)?.trim();
        const listed = await fetchHostedModelIds(id, apiKey, {
          compatibleBase: compatible || undefined,
        });
        models = toInventoryModelsFromApi(listed.models);
        detail = listed.detail
          ? listed.detail
          : models.length
            ? `${models.length} model(s) from provider list API.`
            : "Key present; list API returned no models.";
      }
      providers.push({
        id,
        available: true,
        keySource: presence.source,
        models,
        detail,
      });
    }

    return {
      providers,
      localDirs: scanDirs.filter((dir) => existsSync(dir)),
      localDirsSource: orgLocalDirs.length > 0 ? "org.settings.localModelDirs" : "env",
      ollama: {
        ok: ollama.ok,
        url: ollama.url,
        models: ollama.models,
      },
      hostedKeysConfigured: configuredHostedProviders(process.env),
      orgProvidersWithKeys: [...new Set(orgProviderIds)],
      checkedAt: new Date().toISOString(),
    };
  }

  private async orgSettings(orgId: string): Promise<Record<string, unknown>> {
    const org = await this.prisma.org.findUnique({ where: { id: orgId }, select: { settings: true } });
    const settings = org?.settings;
    return settings && typeof settings === "object" && !Array.isArray(settings) ? (settings as Record<string, unknown>) : {};
  }

  /** Org-configured local model roots (cloud-friendly). Empty → fall back to env/lab defaults. */
  private async orgLocalModelDirs(orgId: string): Promise<string[]> {
    const raw = (await this.orgSettings(orgId)).localModelDirs;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim());
  }

  /** Decrypt org key or read env for upstream list calls. Never log/return the value. */
  private async resolveProviderApiKey(orgId: string, providerId: string): Promise<string | null> {
    const aliases =
      providerId === "google" || providerId === "gemini"
        ? ["google", "gemini"]
        : [providerId];
    for (const id of aliases) {
      const envName = HOSTED_KEY_ENV[id];
      const fromEnv = envName ? process.env[envName]?.trim() : undefined;
      if (fromEnv) return fromEnv;
    }
    const row = await this.prisma.providerKey.findFirst({
      where: { orgId, providerId: { in: aliases } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    if (!row) return null;
    try {
      return decryptSecret(this.config.secretsKey, row.ciphertext);
    } catch {
      return null;
    }
  }

  /** Operator connection test. Returns completion text only; never a secret. */
  async probeProvider(actor: Actor, body: unknown) {
    assertAllowed(actor.assignments, "ops.read");
    const input = parse(providerProbeBody, body);
    const org = await this.prisma.org.findUnique({ where: { id: actor.orgId }, select: { airGap: true } });
    const secret = await this.resolveProviderApiKey(actor.orgId, input.providerId);
    const secrets = secret ? { [input.providerId]: secret } : {};
    const ollama = this.config.OLLAMA_URL ?? process.env.OLLAMA_URL ?? "";
    try {
      const result = await completeWithOllamaFallback(
        {
          missionId: "provider-probe",
          profileName: "red",
          profile: { providerId: input.providerId, model: input.model },
          airGap: Boolean(org?.airGap),
          prompt: input.prompt?.trim() || "Reply with the single word ok.",
          maxModelUsd: 1,
          spentUsd: 0,
        },
        {
          compatibleBase: ollama ? `${ollama.replace(/\/$/, "").replace(/\/v1$/, "")}/v1` : undefined,
          secrets,
          applySecrets: true,
          fetch: async (url, init) => {
            const response = await fetch(url, init);
            return { status: response.status, text: await response.text() };
          },
        },
      );
      return {
        ok: result.mode === "live",
        mode: result.mode,
        providerId: result.meter.providerId,
        model: result.meter.model,
        text: result.text.slice(0, 500),
      };
    } catch (error) {
      const code = error instanceof Error ? error.message : "probe failed";
      return { ok: false, mode: "error", providerId: input.providerId, model: input.model, detail: code };
    }
  }

  async opsStatus(actor: Actor, surface: string) {
    assertAllowed(actor.assignments, "ops.read");
    const probes: Record<string, () => unknown> = {
      gateway: () => this.gatewayStatus(),
      proxy: () => this.proxyStatus(),
      broker: () => this.brokerStatus(),
      orchestrator: () => this.orchestratorStatus(),
      eval: () => this.evalStatus(),
      compose: () => this.composeStatus(),
      openshell: () => this.openshellStatus(),
      spiffe: () => this.spiffeStatus(),
      roe: () => this.governanceAttachmentStatus("roe"),
      dpa: () => this.governanceAttachmentStatus("dpa"),
      vector: () => this.vectorStatus(),
    };
    const probe = Object.hasOwn(probes, surface) ? probes[surface] : undefined;
    if (!probe) throw new ApiError("NOT_FOUND", "Unknown ops surface", 404, { surface });
    return probe();
  }

  private async orgVectorPacks(orgId: string): Promise<VectorPack[]> {
    const settings = await this.orgSettings(orgId);
    return loadVectorPacks({ orgPacks: settings.vectorPacks });
  }

  private async vectorStatus() {
    const packs = loadVectorPacks();
    const bindings = await this.prisma.missionAttachment.count({ where: { kind: "pack" } });
    return {
      surface: "vector",
      available: true,
      local: true,
      status: "ready",
      packCount: packs.length,
      bindings,
      detail: `${packs.length} second-vector lab pack(s); ${bindings} mission binding(s). GET /v1/packs · POST /v1/missions/:id/packs.`,
      checkedAt: new Date().toISOString(),
      note: "Software/lab packs only — no AD domain controller required.",
    };
  }

  private async governanceAttachmentStatus(kind: "roe" | "dpa") {
    const templates = templatesFor(kind);
    const stored = await this.prisma.missionAttachment.count({ where: { kind } });
    return {
      surface: kind,
      available: true,
      local: true,
      status: "ready",
      detail: `${templates.length} built-in template(s); ${stored} stored attachment(s). Upload via POST /missions/:id/attachments or org store.`,
      checkedAt: new Date().toISOString(),
      templates: templates.length,
      attachments: stored,
    };
  }

  async listLabTargets(actor: Actor) {
    assertAllowed(actor.assignments, "lab.read");
    const orgSettings = await this.orgSettings(actor.orgId);
    const targets = loadLabTargets({ orgLabTargets: orgSettings.labTargets });
    return {
      items: listLabTargetPublicFields(targets),
      note: "Loaded from lab-catalog defaults + AIDVERSARY_LAB_TARGETS_* + org.settings.labTargets. Override for cloud BYO targets.",
      source: orgSettings.labTargets ? "org+catalog" : "catalog",
    };
  }

  async listProofs(actor: Actor, orgId: string, query: PageQuery) {
    this.sameOrg(actor, orgId);
    assertAllowed(actor.assignments, "proof.list");
    const visibility = missionVisibility(actor.assignments);
    pageParams(query);
    const chains = await this.prisma.exploitChain.findMany({
      where: {
        mission: {
          orgId,
          ...(visibility.all ? {} : { id: { in: visibility.ids } }),
        },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, missionId: true, findingId: true, contentHash: true, proof: true, title: true, createdAt: true },
    });
    const items = chains.map((chain) => {
      const proof = (chain.proof ?? {}) as Record<string, unknown>;
      return {
        id: chain.id,
        missionId: chain.missionId,
        findingId: chain.findingId,
        kind: "exploit-chain",
        title: chain.title,
        contentHash: chain.contentHash,
        proofRef: typeof proof.objectKey === "string" ? proof.objectKey : typeof proof.uri === "string" ? proof.uri : null,
        sampleKind: typeof proof.kind === "string" ? proof.kind : "tokenized",
        createdAt: chain.createdAt.toISOString(),
      };
    });
    return { items, nextCursor: null };
  }

  async writeCompensatingNote(actor: Actor, missionId: string, body: unknown) {
    await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "control.compensate", { missionId });
    const input = parse(
      z
        .object({
          findingId: z.string().uuid(),
          note: z.string().min(1).max(500),
          owner: z.string().max(120).optional(),
        })
        .strict(),
      body ?? {},
    );
    const finding = await this.prisma.finding.findFirst({ where: { id: input.findingId, missionId } });
    if (!finding) throw new ApiError("NOT_FOUND", "Finding not found", 404);
    if (finding.status !== "validated") {
      throw new ApiError("CONFLICT_STATE", "Compensating notes apply to validated findings", 409, { status: finding.status });
    }
    const decision = decideControl({
      findingStatus: finding.status,
      compensatingNote: input.note,
      owner: input.owner,
    });
    if (!decision || decision.status !== "compensating") {
      throw new ApiError("VALIDATION", "Compensating note did not produce a compensating control", 400);
    }
    const existing = await this.prisma.controlImpactRecord.findFirst({
      where: { missionId, findingId: finding.id, status: "compensating" },
      orderBy: { updatedAt: "desc" },
    });
    const data = {
      missionId,
      findingId: finding.id,
      exploitChainId: finding.exploitChainId,
      framework: FRAMEWORK,
      controlIds: decision.controlIds,
      status: "compensating" as const,
      evidenceHashes: [] as string[],
      retestResultId: null as string | null,
      notes: decision.notes ?? input.note,
    };
    const row = existing
      ? await this.prisma.controlImpactRecord.update({ where: { id: existing.id }, data })
      : await this.prisma.controlImpactRecord.create({ data: { id: randomUUID(), ...data } });
    await this.audit({
      orgId: actor.orgId,
      actorId: actor.id,
      action: "control.compensate",
      resourceType: "control",
      resourceId: row.id,
      missionId,
      payload: { findingId: finding.id, controlIds: decision.controlIds },
    });
    return this.controlView(row);
  }

  async listDetectionRules(actor: Actor) {
    assertAllowed(actor.assignments, "detection.read");
    return { items: loadDetectionRules().map((rule) => ({ ...rule })) };
  }

  async replayDetection(actor: Actor, body: unknown) {
    assertAllowed(actor.assignments, "detection.replay");
    const input = parse(detectionLinesBody, body ?? {});
    const ctx = await this.grc.context(actor.orgId);
    const rules = ctx.rules as DetectionRule[];
    const controlsFor = this.grc.controlsForRule(ctx);
    const results = replayDetections(input.lines, rules);
    return {
      items: results,
      detectRate: detectRate(results),
      ocsf: results.map((row) => toOcsf(row, controlsFor)).filter(Boolean),
      sarif: toSarif(results, rules, controlsFor),
    };
  }

  async exportDetection(actor: Actor, format: "ocsf" | "sarif", body: unknown) {
    assertAllowed(actor.assignments, "detection.read");
    const input = parse(detectionLinesBody, body ?? {});
    const ctx = await this.grc.context(actor.orgId);
    const rules = ctx.rules as DetectionRule[];
    const controlsFor = this.grc.controlsForRule(ctx);
    const results = replayDetections(input.lines, rules);
    if (format === "sarif") return toSarif(results, rules, controlsFor);
    return { items: results.map((row) => toOcsf(row, controlsFor)).filter(Boolean), detectRate: detectRate(results) };
  }

  async ingestSarif(actor: Actor, body: unknown) {
    assertAllowed(actor.assignments, "detection.ingest");
    const input = parse(
      z
        .object({
          sarif: z.unknown().optional(),
          missionId: z.string().uuid().optional(),
        })
        .passthrough(),
      body ?? {},
    );
    const payload = input.sarif !== undefined ? input.sarif : body;
    try {
      const ctx = await this.grc.context(actor.orgId);
      const ingested = this.grc.annotateIngest(fromSarif(payload, ctx.rules as DetectionRule[]), ctx);
      const missionId = input.missionId;
      const findings = missionId ? await this.materializeSarifFindings(actor, missionId, ingested) : [];
      await this.audit({
        orgId: actor.orgId,
        actorId: actor.id,
        action: "detection.ingest.sarif",
        resourceType: "detection",
        missionId,
        payload: {
          toolName: ingested.toolName,
          resultCount: ingested.resultCount,
          labMatched: ingested.labMatched,
          findingIds: findings.map((row) => row.id),
        },
      });
      return {
        ...ingested,
        missionId: missionId ?? null,
        findings,
        queue: findings.map((row) => ({ findingId: row.id, status: row.status, title: row.title, severity: row.severity })),
      };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError("VALIDATION", error instanceof Error ? error.message : "Invalid SARIF", 400);
    }
  }

  private sarifSeverity(level: string, lab: DetectionRule | undefined): string {
    if (lab?.severity) return lab.severity;
    const normalized = level.trim().toLowerCase();
    if (normalized === "error") return "high";
    if (normalized === "warning") return "medium";
    if (normalized === "note") return "low";
    return "info";
  }

  private async materializeSarifFindings(
    actor: Actor,
    missionId: string,
    ingested: {
      toolName: string | null;
      items: Array<{
        ruleId: string;
        level: string;
        message: string;
        findingId: string | null;
        technique: string | null;
        cweIds: string[];
        labRuleId: string | null;
      }>;
    },
  ) {
    const mission = await this.requireMission(actor, missionId);
    const rules = (await this.grc.context(actor.orgId)).rules as DetectionRule[];
    const assets = Array.isArray((mission.scope as { assets?: unknown }).assets)
      ? ((mission.scope as { assets: unknown[] }).assets as Prisma.InputJsonValue)
      : [];
    const created: Array<{ id: string; status: string; title: string; severity: string }> = [];
    for (const item of ingested.items) {
      const lab = item.labRuleId ? rules.find((rule) => rule.id === item.labRuleId) : undefined;
      const title = (item.message || item.ruleId).slice(0, 200);
      const summary = `SARIF ingest from ${ingested.toolName ?? "scanner"} · rule ${item.ruleId}${
        item.findingId ? ` · ${item.findingId}` : ""
      }. Review candidate metadata only.`;
      const existing = await this.prisma.finding.findFirst({
        where: { missionId: mission.id, title, summary },
      });
      const row =
        existing ??
        (await this.prisma.finding.create({
          data: {
            id: randomUUID(),
            missionId: mission.id,
            status: "candidate",
            title,
            summary,
            severity: this.sarifSeverity(item.level, lab),
            assetRefs: assets,
            cweIds: item.cweIds,
            attackTechniques: item.technique ? [item.technique] : lab?.technique ? [lab.technique] : [],
          },
        }));
      if (!existing) {
        await this.grc.syncFinding(row, mission.orgId, {
          subject: { ruleId: item.labRuleId ?? undefined },
          actorId: actor.id,
        });
      }
      created.push({ id: row.id, status: row.status, title: row.title, severity: row.severity });
    }
    return created;
  }

  async listGovernanceTemplates(actor: Actor, kind: string) {
    assertAllowed(actor.assignments, "governance.read");
    assertTemplateKind(kind);
    return {
      items: templatesFor(kind).map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        title: entry.title,
        filename: entry.filename,
        summary: entry.summary,
      })),
    };
  }

  async getGovernanceTemplate(actor: Actor, kind: string, id: string) {
    assertAllowed(actor.assignments, "governance.read");
    assertTemplateKind(kind);
    const template = templateById(id);
    if (!template || template.kind !== kind) {
      throw new ApiError("NOT_FOUND", "Template not found", 404, { id });
    }
    return template;
  }

  async listAttachments(actor: Actor, opts: { orgId?: string; missionId?: string; kind?: string }) {
    assertAllowed(actor.assignments, "governance.read");
    const missionId = opts.missionId;
    const orgId = await this.attachmentOrg(actor, opts.orgId, missionId);
    if (opts.kind && !(ATTACHMENT_KINDS as readonly string[]).includes(opts.kind)) {
      throw new ApiError("VALIDATION", "Invalid attachment kind", 400, { kind: opts.kind });
    }
    const rows = await this.prisma.missionAttachment.findMany({
      where: {
        orgId,
        ...(missionId ? { missionId } : {}),
        ...(opts.kind ? { kind: opts.kind } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return {
      items: rows.map((row) => this.attachmentView(row)),
      nextCursor: null,
    };
  }

  async createAttachment(actor: Actor, opts: { missionId?: string | null; orgId?: string }, body: unknown) {
    assertAllowed(actor.assignments, "governance.write");
    const input = parse(
      z
        .object({
          kind: z.enum(ATTACHMENT_KINDS),
          title: z.string().min(1).max(200),
          filename: z.string().min(1).max(200).optional(),
          contentType: z.string().min(1).max(120).optional(),
          contentText: z.string().min(1).max(100_000).optional(),
          templateId: z.string().min(1).max(120).optional(),
        })
        .strict()
        .refine((value) => Boolean(value.contentText || value.templateId), {
          message: "contentText or templateId is required",
        }),
      body ?? {},
    );
    const missionId = opts.missionId ?? null;
    const orgId = await this.attachmentOrg(actor, opts.orgId, missionId);
    let contentText = input.contentText ?? "";
    let title = input.title;
    let filename = input.filename ?? `${input.kind}.md`;
    if (input.templateId) {
      const template = templateById(input.templateId);
      if (!template || template.kind !== input.kind) {
        throw new ApiError("NOT_FOUND", "Template not found for kind", 404, { templateId: input.templateId });
      }
      if (!contentText) contentText = template.contentText;
      if (!input.filename) filename = template.filename;
    }
    const row = await this.prisma.missionAttachment.create({
      data: {
        id: randomUUID(),
        orgId,
        missionId,
        kind: input.kind,
        title,
        filename,
        contentType: input.contentType ?? "text/markdown",
        ...textContent(contentText),
        createdBy: actor.id,
      },
    });
    await this.audit({
      orgId,
      actorId: actor.id,
      action: "governance.attachment.create",
      resourceType: "attachment",
      resourceId: row.id,
      missionId: missionId ?? undefined,
      payload: { kind: row.kind, contentHash: row.contentHash, byteLength: row.byteLength },
    });
    return this.attachmentView(row, true);
  }

  async getAttachment(actor: Actor, id: string) {
    assertAllowed(actor.assignments, "governance.read");
    const row = await this.prisma.missionAttachment.findUnique({ where: { id } });
    if (!row) throw new ApiError("NOT_FOUND", "Attachment not found", 404);
    this.sameOrg(actor, row.orgId);
    if (row.missionId) await this.requireMission(actor, row.missionId);
    return this.attachmentView(row, true);
  }

  private async attachmentOrg(actor: Actor, orgId: string | undefined, missionId: string | null | undefined): Promise<string> {
    if (missionId) return (await this.requireMission(actor, missionId)).orgId;
    const resolved = orgId ?? actor.orgId;
    this.sameOrg(actor, resolved);
    return resolved;
  }

  private attachmentView(
    row: {
      id: string;
      orgId: string;
      missionId: string | null;
      kind: string;
      title: string;
      filename: string;
      contentType: string;
      contentText: string;
      contentHash: string;
      byteLength: number;
      createdBy: string;
      createdAt: Date;
    },
    includeContent = false,
  ) {
    return {
      id: row.id,
      orgId: row.orgId,
      missionId: row.missionId,
      kind: row.kind,
      title: row.title,
      filename: row.filename,
      contentType: row.contentType,
      contentHash: row.contentHash,
      byteLength: row.byteLength,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      ...(includeContent ? { contentText: row.contentText } : {}),
    };
  }

  async listControls(actor: Actor, missionId: string, query: PageQuery) {
    await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "control.read", { missionId });
    return this.pageControls({ missionId }, query);
  }

  async exportGrc(actor: Actor, missionId: string, body: unknown) {
    const mission = await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "grc.export", { missionId });
    const input = parse(z.object({ owner: z.string().max(120).optional(), compensatingNote: z.string().max(500).optional() }).strict(), body ?? {});
    const findings = await this.prisma.finding.findMany({
      where: { missionId },
      include: { retests: { orderBy: { createdAt: "desc" } }, chains: true },
    });
    const stored: Array<{
      controlIds: string[];
      status: "failing" | "compensating" | "passing";
      evidenceHashes: string[];
      chainHash?: string;
      retestResultId?: string;
      notes?: string;
      findingId: string;
    }> = [];
    for (const finding of findings) {
      const retest = finding.retests[0];
      const chain = finding.chains[0];
      const decision = decideControl({
        findingStatus: finding.status,
        retestOutcome: retest?.outcome,
        retestResultId: retest?.id,
        compensatingNote: input.compensatingNote,
        owner: input.owner,
      });
      if (!decision) continue;
      const data = {
        missionId,
        findingId: finding.id,
        exploitChainId: chain?.id ?? null,
        framework: FRAMEWORK,
        controlIds: decision.controlIds,
        status: decision.status,
        evidenceHashes: chain ? [chain.contentHash] : [],
        retestResultId: decision.retestResultId ?? null,
        notes: decision.notes ?? null,
      };
      const existing = await this.prisma.controlImpactRecord.findFirst({ where: { missionId, findingId: finding.id, framework: FRAMEWORK } });
      const row = existing
        ? await this.prisma.controlImpactRecord.update({ where: { id: existing.id }, data })
        : await this.prisma.controlImpactRecord.create({ data: { id: randomUUID(), ...data } });
      stored.push({
        controlIds: row.controlIds,
        status: row.status as "failing" | "compensating" | "passing",
        evidenceHashes: row.evidenceHashes,
        chainHash: chain?.contentHash,
        retestResultId: row.retestResultId ?? undefined,
        notes: row.notes ?? undefined,
        findingId: finding.id,
      });
    }
    const scope = mission.scope as { assets?: Array<{ value?: string }> };
    const packet = buildPacket({
      schemaVersion: SCHEMA_VERSION,
      missionId,
      generatedAt: new Date().toISOString(),
      scopeAttestation: `scope assets: ${(scope.assets ?? []).map((asset) => asset.value ?? "").join(",")}`,
      stored,
    });
    const pdf = await renderPdf(packet);
    return { ...packet, pdfBase64: Buffer.from(pdf).toString("base64") };
  }

  async approveRemediate(actor: Actor, missionId: string) {
    const mission = await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "remediate.approve", { missionId });
    if (!["authorized", "running", "paused", "completed"].includes(mission.status)) {
      throw new ApiError("CONFLICT_STATE", "Remediation can only be approved on an active mission", 409, {
        status: mission.status,
      });
    }
    await this.prisma.remediateApproval.upsert({
      where: { missionId_userId: { missionId, userId: actor.id } },
      update: {},
      create: { id: randomUUID(), orgId: actor.orgId, missionId, userId: actor.id },
    });
    const approvals = await this.prisma.remediateApproval.findMany({ where: { missionId } });
    const approverIds = [...new Set(approvals.map((approval) => approval.userId))];
    await this.auditMission(actor, missionId, "remediate.approve", { approverIds, required: 2 });
    if (approverIds.length < 2) {
      throw new ApiError("FORBIDDEN_SOD", "Remediation requires two distinct engagement leads", 403, {
        required: 2,
        received: approverIds.length,
        approverIds,
      });
    }
    return { approved: true, approverIds };
  }

  async listPacks(actor: Actor) {
    assertAllowed(actor.assignments, "pack.read");
    return { items: await this.orgVectorPacks(actor.orgId), note: "Lab/software second-vector packs only." };
  }

  async getPack(actor: Actor, packId: string) {
    assertAllowed(actor.assignments, "pack.read");
    const pack = (await this.orgVectorPacks(actor.orgId)).find((entry) => entry.id === packId) ?? null;
    if (!pack) throw new ApiError("NOT_FOUND", "Vector pack not found", 404, { packId });
    return pack;
  }

  async listMissionPacks(actor: Actor, missionId: string) {
    const mission = await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "pack.read", { missionId });
    const rows = await this.prisma.missionAttachment.findMany({
      where: { missionId: mission.id, kind: "pack" },
      orderBy: { createdAt: "desc" },
    });
    const packs = await this.orgVectorPacks(mission.orgId);
    return {
      items: rows.map((row) => {
        const pack = packs.find((entry) => entry.id === row.title) ?? null;
        return {
          bindingId: row.id,
          packId: row.title,
          pack,
          contentHash: row.contentHash,
          createdAt: row.createdAt.toISOString(),
          createdBy: row.createdBy,
        };
      }),
    };
  }

  async bindMissionPack(actor: Actor, missionId: string, body: unknown) {
    const mission = await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "pack.write", { missionId });
    const input = parse(z.object({ packId: z.string().min(1).max(120) }).strict(), body ?? {});
    const pack = (await this.orgVectorPacks(mission.orgId)).find((entry) => entry.id === input.packId);
    if (!pack) throw new ApiError("NOT_FOUND", "Unknown vector pack", 404, { packId: input.packId });
    const existing = await this.prisma.missionAttachment.findFirst({
      where: { missionId: mission.id, kind: "pack", title: pack.id },
    });
    if (existing) {
      return { bindingId: existing.id, pack, alreadyBound: true };
    }
    const contentText = `# Pack binding: ${pack.name}\n\n${pack.summary}\n\nmarker: ${pack.detectionMarker ?? "none"}\nlabTarget: ${pack.labTargetId ?? "none"}\n`;
    const row = await this.prisma.missionAttachment.create({
      data: {
        id: randomUUID(),
        orgId: mission.orgId,
        missionId: mission.id,
        kind: "pack",
        title: pack.id,
        filename: `${pack.id}.md`,
        contentType: "text/markdown",
        ...textContent(contentText),
        createdBy: actor.id,
      },
    });
    await this.auditMission(actor, mission.id, "pack.bind", { packId: pack.id, bindingId: row.id });
    return { bindingId: row.id, pack, alreadyBound: false };
  }

  async unbindMissionPack(actor: Actor, missionId: string, packId: string) {
    const mission = await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "pack.write", { missionId });
    const row = await this.prisma.missionAttachment.findFirst({
      where: { missionId: mission.id, kind: "pack", title: packId },
    });
    if (!row) throw new ApiError("NOT_FOUND", "Pack binding not found", 404, { packId });
    await this.prisma.missionAttachment.delete({ where: { id: row.id } });
    await this.auditMission(actor, mission.id, "pack.unbind", { packId, bindingId: row.id });
    return { removed: true, packId };
  }

  /** Local remediation draft (PR-style markdown). No forge push/hooks. */
  async createRemediationDraft(actor: Actor, missionId: string, body: unknown) {
    const mission = await this.requireMission(actor, missionId);
    assertAllowed(actor.assignments, "remediate.draft", { missionId });
    const input = parse(
      z
        .object({
          findingIds: z.array(z.string().uuid()).max(50).optional(),
          title: z.string().min(1).max(200).optional(),
        })
        .strict(),
      body ?? {},
    );
    const findings = await this.prisma.finding.findMany({
      where: {
        missionId: mission.id,
        ...(input.findingIds?.length ? { id: { in: input.findingIds } } : { status: { not: "rejected" } }),
      },
      orderBy: { createdAt: "asc" },
      take: 50,
    });
    if (findings.length === 0) {
      throw new ApiError("VALIDATION", "No findings available for a remediation draft", 400);
    }
    const title = input.title ?? `Remediation draft — ${mission.name}`;
    const lines = [
      `# ${title}`,
      "",
      `Mission: \`${mission.id}\``,
      `Generated: ${new Date().toISOString()}`,
      `Author: \`${actor.id}\``,
      "",
      "> Local draft only. Not pushed to any forge; no webhook or PR was opened.",
      "",
      "## Summary",
      "",
      `Proposed remediation notes for ${findings.length} finding(s). Apply fixes out-of-band, then retest.`,
      "",
      "## Findings",
      "",
    ];
    for (const finding of findings) {
      const cwes = Array.isArray(finding.cweIds) ? (finding.cweIds as string[]).join(", ") : "";
      const techniques = Array.isArray(finding.attackTechniques) ? (finding.attackTechniques as string[]).join(", ") : "";
      lines.push(`### ${finding.title}`);
      lines.push("");
      lines.push(`- Id: \`${finding.id}\``);
      lines.push(`- Status: ${finding.status}`);
      lines.push(`- Severity: ${finding.severity}`);
      if (cwes) lines.push(`- CWE: ${cwes}`);
      if (techniques) lines.push(`- Techniques: ${techniques}`);
      lines.push(`- Summary: ${finding.summary}`);
      lines.push("");
      lines.push("#### Suggested change");
      lines.push("");
      lines.push("```diff");
      lines.push(`--- a/lab/${finding.id}.md`);
      lines.push(`+++ b/lab/${finding.id}.md`);
      lines.push("@@");
      lines.push(`- TODO: unprotected path for ${finding.title}`);
      lines.push(`+ TODO: harden control for ${finding.title} (${finding.severity})`);
      lines.push("```");
      lines.push("");
    }
    lines.push("## Verification");
    lines.push("");
    lines.push("1. Apply the change in the customer repo (manual).");
    lines.push("2. Bind a blocked retest before closing each finding.");
    lines.push("3. Dual engagement-lead approval still required for remediate.approve.");
    lines.push("");
    const { contentText, contentHash, byteLength } = textContent(lines.join("\n"));
    const row = await this.prisma.missionAttachment.create({
      data: {
        id: randomUUID(),
        orgId: mission.orgId,
        missionId: mission.id,
        kind: "remediation-draft",
        title,
        filename: `remediation-draft-${mission.id.slice(0, 8)}.md`,
        contentType: "text/markdown",
        contentText,
        contentHash,
        byteLength,
        createdBy: actor.id,
      },
    });
    await this.audit({
      orgId: mission.orgId,
      actorId: actor.id,
      action: "remediate.draft",
      resourceType: "attachment",
      resourceId: row.id,
      missionId: mission.id,
      payload: { findingCount: findings.length, contentHash, forge: false },
    });
    return {
      id: row.id,
      missionId: mission.id,
      title,
      contentHash,
      findingIds: findings.map((finding) => finding.id),
      forge: false,
      contentText,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async oidcStatus(actor: Actor) {
    assertAllowed(actor.assignments, "identity.read");
    const issuer = this.config.OIDC_ISSUER.replace(/\/$/, "");
    const discoveryUrl = oidcDiscoveryUrl(this.config);
    const jwksUrl = this.config.OIDC_JWKS_URI ?? `${internalIssuerBase(this.config)}/jwks`;
    const discovery = await this.probeUrl(discoveryUrl, true);
    const document = discovery.body ?? null;
    const jwks = await this.probeUrl(jwksUrl);
    const userinfo = typeof document?.userinfo_endpoint === "string" ? document.userinfo_endpoint : `${issuer}/userinfo`;
    const endSession =
      typeof document?.end_session_endpoint === "string" ? document.end_session_endpoint : `${issuer}/end-session`;
    // Compose often sets OIDC_ISSUER to the browser loopback while JWKS is host.docker.internal — JWKS is enough for API auth.
    const available = jwks.ok;
    return {
      surface: "oidc",
      available,
      local: true,
      status: jwks.ok ? (discovery.ok ? "ready" : "jwks-ready") : "degraded",
      issuer,
      clientId: this.config.OIDC_CLIENT_ID,
      audience: this.config.OIDC_AUDIENCE,
      discovery: { url: discoveryUrl, ok: discovery.ok, status: discovery.status, detail: discovery.detail },
      jwks: { url: jwksUrl, ok: jwks.ok, status: jwks.status, detail: jwks.detail },
      endpoints: {
        authorization: document?.authorization_endpoint ?? `${issuer}/authorize`,
        token: document?.token_endpoint ?? `${issuer}/token`,
        userinfo,
        endSession,
        jwks: document?.jwks_uri ?? jwksUrl,
      },
      claimsSupported: Array.isArray(document?.claims_supported) ? document.claims_supported : ["sub", "org_id", "name", "iss", "aud"],
      detail: jwks.ok
        ? discovery.ok
          ? "Local/customer IdP discovery reachable. Console uses authorization code + PKCE against this issuer."
          : "JWKS reachable (API auth ok). Discovery URL is browser loopback and may be unreachable from the API container."
        : "OIDC JWKS unreachable — check OIDC_JWKS_URI / dev-issuer.",
      checkedAt: new Date().toISOString(),
      note: "External IdP cloud wiring stays out of band; local deepen is discovery + userinfo + end-session + lab token grant.",
    };
  }

  async internalEvent(service: ServiceIdentity, missionId: string, body: unknown) {
    this.sameMission(service, missionId);
    const mission = await this.findMission(missionId);
    const input = parse(z.object({ status: missionStatusSchema, reason: z.string().max(500).optional() }), body);
    const allowed = TRANSITIONS[mission.status] ?? [];
    if (!allowed.includes(input.status)) {
      throw new ApiError("CONFLICT_STATE", "Status transition is not allowed", 409, {
        from: mission.status,
        to: input.status,
      });
    }
    if (input.status === "running") {
      await this.enforceGuards(mission, mission.status === "paused" ? "runner.resume" : "runner.running", {
        orgId: mission.orgId,
        actorId: service.sub,
        actorType: "system",
      });
    }
    const row = await this.prisma.mission.update({ where: { id: missionId }, data: { status: input.status } });
    await this.audit({
      orgId: mission.orgId,
      actorType: "system",
      actorId: service.sub,
      action: "mission.status",
      resourceType: "mission",
      resourceId: missionId,
      missionId,
      payload: { from: mission.status, to: input.status, reason: input.reason ?? null },
    });
    return missionView(row);
  }

  async internalFinding(service: ServiceIdentity, body: unknown) {
    const draft = this.withTimestamps(body);
    const finding = parse(findingSchema, draft);
    const hints = parse(findingMappingHints, body ?? {});
    this.sameMission(service, finding.missionId);
    const mission = await this.findMission(finding.missionId);
    if (finding.exploitChainId) {
      const chain = await this.prisma.exploitChain.findUnique({ where: { id: finding.exploitChainId } });
      if (!chain || chain.missionId !== finding.missionId) {
        throw new ApiError("CONFLICT_STATE", "Exploit chain is not part of this mission", 409);
      }
    }
    if (finding.status === "closed") {
      await this.assertBlockedRetest(finding.id, finding.missionId, finding.closedRetestId);
    }
    const data = {
      missionId: finding.missionId,
      status: finding.status,
      title: finding.title,
      summary: finding.summary,
      severity: finding.severity,
      assetRefs: asJson(finding.assetRefs),
      cweIds: finding.cweIds,
      attackTechniques: finding.attackTechniques,
      exploitChainId: finding.exploitChainId,
      createdByAgentId: finding.createdByAgentId,
      validatedByAgentId: finding.validatedByAgentId,
      closedRetestId: finding.closedRetestId,
    };
    const existing = await this.prisma.finding.findUnique({ where: { id: finding.id } });
    if (existing && existing.missionId !== finding.missionId) {
      throw new ApiError("CONFLICT_STATE", "Finding belongs to another mission", 409);
    }
    const row = existing
      ? await this.prisma.finding.update({ where: { id: finding.id }, data })
      : await this.prisma.finding.create({ data: { id: finding.id, ...data } });
    await this.grc.syncFinding(row, mission.orgId, {
      subject: { ruleId: hints.ruleId, packId: hints.packId, keys: hints.mappingKeys },
      actorId: service.sub,
    });
    return this.findingView(row, (await this.grc.mappingsFor([row.id])).get(row.id));
  }

  async internalChain(service: ServiceIdentity, body: unknown) {
    const draft = parse(exploitChainDraftSchema, body);
    const chain = parse(exploitChainSchema, { ...draft, contentHash: hashExploitChain(draft) });
    this.sameMission(service, chain.missionId);
    await this.findMission(chain.missionId);
    if (chain.findingId) {
      const finding = await this.prisma.finding.findUnique({ where: { id: chain.findingId } });
      if (!finding || finding.missionId !== chain.missionId) {
        throw new ApiError("CONFLICT_STATE", "Finding is not part of this mission", 409);
      }
    }
    const data = {
      missionId: chain.missionId,
      findingId: chain.findingId,
      schemaVersion: chain.schemaVersion,
      title: chain.title,
      preconditions: chain.preconditions,
      steps: asJson(chain.steps),
      sink: asJson(chain.sink),
      impactSummary: chain.impactSummary,
      proof: asJson(chain.proof),
      contentHash: chain.contentHash,
    };
    const existing = await this.prisma.exploitChain.findUnique({ where: { id: chain.id } });
    const row = existing
      ? await this.prisma.exploitChain.update({ where: { id: chain.id }, data })
      : await this.prisma.exploitChain.create({ data: { id: chain.id, ...data, createdAt: new Date(chain.createdAt) } });
    return this.chainView(row);
  }

  async internalRetest(service: ServiceIdentity, body: unknown) {
    const retest = parse(retestResultSchema, this.withTimestamps(body, ["createdAt"]));
    this.sameMission(service, retest.missionId);
    await this.findMission(retest.missionId);
    const data = {
      missionId: retest.missionId,
      exploitChainId: retest.exploitChainId,
      findingId: retest.findingId,
      outcome: retest.outcome,
      replayedStepCount: retest.replayedStepCount,
      blockedAtOrdinal: retest.blockedAtOrdinal,
      errorMessage: retest.errorMessage,
      proof: asJson(retest.proof),
      ranByAgentId: retest.ranByAgentId,
    };
    const existing = await this.prisma.retestResult.findUnique({ where: { id: retest.id } });
    const row = existing
      ? await this.prisma.retestResult.update({ where: { id: retest.id }, data })
      : await this.prisma.retestResult.create({ data: { id: retest.id, ...data } });
    return this.retestView(row);
  }

  async internalAudit(service: ServiceIdentity, body: unknown) {
    const event = parse(
      auditEventSchema.omit({ id: true, createdAt: true }),
      body,
    );
    if (!event.missionId || event.missionId !== service.missionId) {
      throw new ApiError("FORBIDDEN", "Service token mission does not match the audit event", 403);
    }
    const mission = await this.prisma.mission.findUnique({ where: { id: event.missionId } });
    if (!mission || mission.orgId !== event.orgId) throw new ApiError("NOT_FOUND", "Mission not found", 404);
    const row = await this.prisma.auditEvent.create({
      data: {
        id: randomUUID(),
        orgId: event.orgId,
        missionId: event.missionId,
        actorType: event.actorType,
        actorId: event.actorId,
        action: event.action,
        resourceType: event.resourceType,
        resourceId: event.resourceId,
        payload: asJson(event.payload),
      },
    });
    return { id: row.id, createdAt: row.createdAt.toISOString() };
  }

  async internalControl(service: ServiceIdentity, body: unknown) {
    const record = parse(controlImpactRecordSchema, this.withTimestamps(body, ["updatedAt"]));
    this.sameMission(service, record.missionId);
    if (record.status === "passing") {
      await this.assertBlockedRetest(record.findingId, record.missionId, record.retestResultId);
    }
    const data = {
      missionId: record.missionId,
      findingId: record.findingId,
      exploitChainId: record.exploitChainId,
      framework: record.framework,
      controlIds: record.controlIds,
      status: record.status,
      evidenceHashes: record.evidenceHashes,
      retestResultId: record.retestResultId,
      notes: record.notes,
    };
    const existing = await this.prisma.controlImpactRecord.findUnique({ where: { id: record.id } });
    const row = existing
      ? await this.prisma.controlImpactRecord.update({ where: { id: record.id }, data })
      : await this.prisma.controlImpactRecord.create({ data: { id: record.id, ...data } });
    return this.controlView(row);
  }

  async internalKillAck(service: ServiceIdentity, body: unknown) {
    const input = parse(z.object({ missionId: z.string().uuid() }), body);
    this.sameMission(service, input.missionId);
    const mission = await this.findMission(input.missionId);
    if (mission.status === "killed") return missionView(mission);
    if (mission.status !== "kill_requested") {
      throw new ApiError("CONFLICT_STATE", "Kill acknowledgement is not expected", 409, { status: mission.status });
    }
    const row = await this.prisma.mission.update({ where: { id: mission.id }, data: { status: "killed" } });
    await this.audit({
      orgId: mission.orgId,
      actorType: "system",
      actorId: service.sub,
      action: "kill_switch",
      resourceType: "mission",
      resourceId: mission.id,
      missionId: mission.id,
      payload: { ack: true },
    });
    return missionView(row);
  }

  private missionColumns(input: {
    impactTierMax: ScopeDocument["impactTierMax"];
    assets: ScopeDocument["assets"];
    exclusions?: ScopeDocument["exclusions"];
    timeWindow?: ScopeDocument["timeWindow"];
    budgets?: unknown;
    modelProfiles?: unknown;
    approvers?: string[];
  }) {
    const budgets = missionBudgetsSchema.parse(input.budgets ?? {});
    const modelProfiles = input.modelProfiles ?? {};
    const scope = parse(scopeDocumentSchema, {
      assets: input.assets,
      exclusions: input.exclusions ?? [],
      timeWindow: input.timeWindow,
      impactTierMax: input.impactTierMax,
      budgets,
      modelProfiles,
      approvers: input.approvers ?? [],
    });
    return {
      impactTierMax: input.impactTierMax,
      budgets,
      modelProfiles,
      scope,
      windowStart: input.timeWindow?.start ? new Date(input.timeWindow.start) : null,
      windowEnd: input.timeWindow?.end ? new Date(input.timeWindow.end) : null,
    };
  }

  private startViolations(mission: Mission, policy: unknown, startedAt: Date | null, only?: ReadonlySet<StartGuard>) {
    const violations = evaluateStart({
      killSwitchArmed: mission.killSwitchArmed,
      windowStart: mission.windowStart,
      windowEnd: mission.windowEnd,
      policy: (policy && typeof policy === "object" && !Array.isArray(policy) ? policy : null) as GuardedPolicy | null,
      startedAt,
      now: new Date(),
      config: this.guardrails,
    });
    return only ? violations.filter((violation) => only.has(violation.guard)) : violations;
  }

  /** Fail closed with a `guardrail.deny` audit row when the mission may not (re)start now. */
  private async enforceGuards(
    mission: Mission,
    phase: string,
    actor: { orgId: string; actorId: string; actorType: "user" | "system" },
    only?: ReadonlySet<StartGuard>,
  ) {
    const resuming = mission.status === "paused";
    const startedAt = resuming ? await this.sandboxStartedAt(mission) : null;
    const violations = this.startViolations(mission, mission.compiledPolicy, startedAt, only);
    if (!violations.length) return;
    await this.audit({
      orgId: actor.orgId,
      actorId: actor.actorId,
      actorType: actor.actorType,
      action: "guardrail.deny",
      resourceType: "mission",
      resourceId: mission.id,
      missionId: mission.id,
      payload: { phase, violations },
    });
    throw new ApiError("GUARDRAIL_DENIED", `Guardrails block ${phase}: ${violations.map((v) => v.message).join("; ")}`, 409, {
      phase,
      violations,
    });
  }

  private async sandboxStartedAt(mission: Mission): Promise<Date> {
    const events = await this.prisma.auditEvent.findMany({
      where: { missionId: mission.id, action: "mission.status" },
      select: { createdAt: true, payload: true },
    });
    return sandboxStartedAt(events, mission.authorizedAt ?? mission.createdAt);
  }

  private policyOf(mission: Mission): CompiledPolicyView {
    const policy = mission.compiledPolicy;
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) return {};
    return policy as CompiledPolicyView;
  }

  private async callRunner(missionId: string, action: "start" | "kill" | "pause" | "resume" | "defend") {
    const url = this.config.ORCHESTRATOR_URL;
    if (!url) throw new ApiError("CONFLICT_STATE", "No mission runner is configured", 409);
    const token = await signServiceToken(this.config, missionId);
    let response: Response;
    try {
      response = await fetch(`${url}/missions/${missionId}/${action}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: "{}",
      });
    } catch {
      throw new ApiError("RUNNER_UNAVAILABLE", "Mission runner is unreachable", 503, { action });
    }
    if (!response.ok) {
      const detail = await response.text();
      throw new ApiError("CONFLICT_STATE", "Mission runner refused the request", 409, { detail: detail.slice(0, 300) });
    }
  }

  private async fetchOrchestratorSandboxes(): Promise<OrchestratorSandbox[] | null> {
    const url = this.config.ORCHESTRATOR_URL;
    if (!url) return null;
    try {
      const token = await signServiceToken(this.config, "00000000-0000-4000-8000-000000000000");
      const response = await fetch(`${url}/sandboxes`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { items?: OrchestratorSandbox[] };
      return Array.isArray(body.items) ? body.items : null;
    } catch {
      return null;
    }
  }

  /** With `readJson`, a 2xx JSON object body is returned as `body` (null when unparseable). */
  private async probeUrl(
    url: string,
    readJson = false,
  ): Promise<{ ok: boolean; status?: number; detail?: string; body?: Record<string, unknown> | null }> {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (!readJson || !response.ok) return { ok: response.ok, status: response.status };
      const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      return { ok: response.ok, status: response.status, body };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : "unreachable" };
    }
  }

  private async ollamaInventory(): Promise<{
    url: string;
    ok: boolean;
    status?: number;
    detail?: string;
    models: string[];
  }> {
    const ollama = this.config.OLLAMA_URL ?? process.env.OLLAMA_URL ?? providerSpec("ollama")?.baseUrl?.replace(/\/v1$/, "") ?? "";
    const probe = await this.probeUrl(`${ollama.replace(/\/$/, "")}/api/tags`);
    const models = probe.ok ? await listOllamaModels(ollama) : [];
    return { url: ollama, ok: probe.ok, status: probe.status, detail: probe.detail, models };
  }

  private async gatewayStatus() {
    const ollama = await this.ollamaInventory();
    const hosted = configuredHostedProviders(process.env);
    const keyEnvNames = [...new Set(Object.values(HOSTED_KEY_ENV))];
    return {
      surface: "gateway",
      available: true,
      local: true,
      status: ollama.ok ? "ready" : "degraded",
      adapters: [...new Set(Object.keys(loadProviderCatalog()).filter((id) => id !== "google"))],
      ollama: {
        url: ollama.url,
        ok: ollama.ok,
        status: ollama.status,
        detail: ollama.detail,
        models: ollama.models,
      },
      hostedKeysConfigured: hosted,
      hostedKeyEnvNames: keyEnvNames,
      detail: ollama.ok
        ? hosted.length > 0
          ? `Ollama reachable; hosted env keys present for: ${hosted.join(", ")} (values never echoed).`
          : "Ollama reachable; hosted adapters stay stubbed until a matching key, org secret, or Claude Code CLI is present."
        : "Ollama unreachable; hosted path still stub without keys.",
      checkedAt: new Date().toISOString(),
    };
  }

  private async proxyStatus() {
    const proxy = this.config.PROXY_URL ?? process.env.PROXY_URL ?? "http://127.0.0.1:8081";
    const probe = await this.probeUrl(`${proxy.replace(/\/$/, "")}/healthz`);
    return {
      surface: "proxy",
      available: true,
      local: true,
      status: probe.ok ? "ready" : "down",
      url: proxy,
      httpStatus: probe.status,
      detail: probe.ok ? "Credential proxy healthz ok." : probe.detail ?? "Credential proxy unreachable.",
      checkedAt: new Date().toISOString(),
    };
  }

  private brokerStatus() {
    return {
      surface: "broker",
      available: true,
      local: true,
      status: "ready",
      allowlists: toolAllowlists(),
      observeIdentityModes: ["hmac", "prefer-spiffe", "spiffe"],
      detail: "Allowlists by role and impact tier from @aidversary/tool-broker.",
      checkedAt: new Date().toISOString(),
    };
  }

  private async orchestratorStatus() {
    const url = this.config.ORCHESTRATOR_URL;
    if (!url) {
      return {
        surface: "orchestrator",
        available: false,
        local: true,
        status: "unconfigured",
        detail: "ORCHESTRATOR_URL is not set.",
        checkedAt: new Date().toISOString(),
      };
    }
    const probe = await this.probeUrl(`${url.replace(/\/$/, "")}/healthz`, true);
    return {
      surface: "orchestrator",
      available: true,
      local: true,
      status: probe.ok ? "ready" : "down",
      url,
      health: probe.body ?? null,
      detail: probe.ok ? "Orchestrator healthz ok." : probe.detail ?? "Orchestrator unreachable.",
      checkedAt: new Date().toISOString(),
    };
  }

  private lastEval: EvalRunResult | null = null;

  private async evalStatus() {
    if (!this.lastEval) this.lastEval = await runLocalEvalSuites();
    return this.evalView(this.lastEval);
  }

  async runEval(actor: Actor) {
    assertAllowed(actor.assignments, "ops.read");
    this.lastEval = await runLocalEvalSuites();
    await this.audit({
      orgId: actor.orgId,
      actorId: actor.id,
      action: "eval.run",
      resourceType: "eval",
      payload: { ok: this.lastEval.ok, suites: this.lastEval.suites.map((suite) => ({ id: suite.id, ok: suite.ok })) },
    });
    return this.evalView(this.lastEval);
  }

  private evalView(run: EvalRunResult) {
    return {
      surface: "eval",
      available: true,
      local: true,
      status: run.ok ? "ready" : "failed",
      suites: LOCAL_EVAL_SUITE_IDS,
      results: run.suites,
      metrics: run.metrics,
      ranAt: run.ranAt,
      detail: run.ok
        ? "Local eval suites ran in-process. Hosted CI is optional and not required."
        : "One or more local eval suites failed.",
      checkedAt: new Date().toISOString(),
    };
  }

  private composeStatus() {
    try {
      const out = execFileSync("docker", ["ps", "--format", "{{.Names}}\t{{.Status}}"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const catalogNames = loadLabTargets().flatMap((target) => [target.host, target.id, ...target.aliases]);
      const configured = (process.env.AIDVERSARY_COMPOSE_NAME_PATTERN ?? "").trim();
      const tokens = configured
        ? configured.split(/[|,]/).map((item) => item.trim()).filter(Boolean)
        : ["aidversary", ...catalogNames];
      const escaped = [...new Set(tokens.map((token) => token.toLowerCase()))]
        .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .filter(Boolean);
      const pattern = escaped.length ? new RegExp(escaped.join("|"), "i") : /aidversary/i;
      const rows = out
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => pattern.test(line))
        .map((line) => {
          const [name, ...rest] = line.split("\t");
          return { name, status: rest.join("\t") };
        });
      return {
        surface: "compose",
        available: true,
        local: true,
        status: rows.length ? "ready" : "empty",
        containers: rows.slice(0, 40),
        detail: rows.length
          ? "Local Docker inventory for compose/lab containers (catalog + AIDVERSARY_COMPOSE_NAME_PATTERN)."
          : "No matching compose/lab containers visible.",
        checkedAt: new Date().toISOString(),
      };
    } catch (error) {
      return {
        surface: "compose",
        available: true,
        local: true,
        status: "down",
        containers: [],
        detail: error instanceof Error ? error.message : "docker ps failed",
        checkedAt: new Date().toISOString(),
      };
    }
  }

  private async openshellStatus() {
    const gateway = this.config.OPENSHELL_GATEWAY_URL ?? process.env.OPENSHELL_GATEWAY_URL ?? "http://127.0.0.1:17670";
    const probe = await this.probeUrl(`${gateway.replace(/\/$/, "")}/`);
    const binary = existsSync(`${process.env.HOME ?? ""}/.local/bin/openshell`);
    return {
      surface: "openshell",
      available: true,
      local: true,
      status: binary || probe.ok ? "ready" : "absent",
      gateway: { url: gateway, ok: probe.ok, status: probe.status, detail: probe.detail },
      cliPresent: binary,
      detail: "Optional host path; compose runner stays Docker.",
      checkedAt: new Date().toISOString(),
    };
  }

  private spiffeStatus() {
    const client = createLocalSpiffeClient();
    const available = client.available();
    let workloads: string[] = [];
    if (available) {
      try {
        const raw = execFileSync(
          process.env.SPIRE_SERVER_BIN ?? "spire-server",
          ["entry", "show", "-socketPath", `${process.env.SPIRE_DATA_ROOT ?? "/tmp/aidversary-spire"}/server/private/api.sock`],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        );
        workloads = [...raw.matchAll(/SPIFFE ID\s*:\s*(\S+)/g)].map((match) => match[1]).slice(0, 40);
      } catch {
        workloads = [];
      }
    }
    return {
      surface: "spiffe",
      available: true,
      local: true,
      status: available ? "ready" : "down",
      trustDomain: "aidversary.local",
      sockets: available,
      workloads,
      detail: available
        ? "SPIRE sockets up; observe can prefer JWT-SVID when OBSERVE_IDENTITY=prefer-spiffe."
        : "SPIRE sockets missing; observe stays HMAC.",
      checkedAt: new Date().toISOString(),
    };
  }

  private async killMission(orgId: string, id: string, actorId: string, actorType: "user" | "system", settle = true) {
    revokeMissionSpiffe(id);
    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.mission.updateMany({
        where: { id, orgId, status: { in: ["running", "paused"] } },
        data: { status: "kill_requested" },
      });
      if (moved.count === 0) {
        const current = await tx.mission.findFirst({ where: { id, orgId } });
        if (!current) throw new ApiError("NOT_FOUND", "Mission not found", 404);
        if (current.status === "kill_requested") {
          throw new ApiError("KILL_IN_PROGRESS", "Kill is already in progress", 409, { status: current.status });
        }
        throw new ApiError("CONFLICT_STATE", "Mission cannot be killed from this state", 409, { status: current.status });
      }
      await tx.auditEvent.create({
        data: {
          id: randomUUID(),
          orgId,
          missionId: id,
          actorType,
          actorId,
          action: "kill_switch",
          resourceType: "mission",
          resourceId: id,
          payload: { spiffeRevoked: true },
        },
      });
      if (!settle) {
        const pending = await tx.mission.findUnique({ where: { id } });
        if (!pending) throw new ApiError("NOT_FOUND", "Mission not found", 404);
        return pending;
      }
      return tx.mission.update({ where: { id }, data: { status: "killed" } });
    });
  }

  private async pageControls(where: Prisma.ControlImpactRecordWhereInput, query: PageQuery) {
    const page = pageParams(query);
    const cursor = page.cursor;
    const rows = await this.prisma.controlImpactRecord.findMany({
      where: {
        ...where,
        ...(cursor
          ? {
              OR: [
                { updatedAt: { lt: new Date(cursor.createdAt) } },
                { AND: [{ updatedAt: new Date(cursor.createdAt) }, { id: { lt: cursor.id } }] },
              ],
            }
          : {}),
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: page.limit + 1,
    });
    const hasMore = rows.length > page.limit;
    const items = hasMore ? rows.slice(0, page.limit) : rows;
    const last = items[items.length - 1];
    return {
      items: items.map((row) => this.controlView(row)),
      nextCursor: hasMore && last ? encodeCursor(last.updatedAt, last.id) : null,
    };
  }

  private pageRoster(items: RosterRow[], query: PageQuery) {
    const page = pageParams(query);
    let start = 0;
    if (page.cursor) {
      const index = items.findIndex((item) => item.id === page.cursor?.id && item.lastSeenAt === page.cursor.createdAt);
      start = index >= 0 ? index + 1 : 0;
    }
    const slice = items.slice(start, start + page.limit + 1);
    const hasMore = slice.length > page.limit;
    const pageItems = hasMore ? slice.slice(0, page.limit) : slice;
    const last = pageItems[pageItems.length - 1];
    return {
      items: pageItems,
      nextCursor: hasMore && last ? encodeCursor(new Date(last.lastSeenAt), last.id) : null,
    };
  }

  private async rosterForMissions(missions: Array<{ id: string; name: string; status: string }>) {
    if (missions.length === 0) return [] as RosterRow[];
    const missionIds = missions.map((mission) => mission.id);
    const byMission = new Map(missions.map((mission) => [mission.id, mission]));
    const [findings, retests, events] = await Promise.all([
      this.prisma.finding.findMany({
        where: { missionId: { in: missionIds } },
        select: { missionId: true, createdByAgentId: true, validatedByAgentId: true, updatedAt: true, status: true },
      }),
      this.prisma.retestResult.findMany({
        where: { missionId: { in: missionIds } },
        select: { missionId: true, ranByAgentId: true, createdAt: true, outcome: true },
      }),
      this.prisma.auditEvent.findMany({
        where: { missionId: { in: missionIds }, actorType: "agent" },
        select: { missionId: true, actorId: true, action: true, createdAt: true, payload: true },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    const rows = new Map<string, RosterRow>();
    const upsert = (input: {
      id: string;
      missionId: string;
      role: string | null;
      source: string;
      at: Date;
      status: string;
    }) => {
      if (!input.id) return;
      const mission = byMission.get(input.missionId);
      if (!mission) return;
      const key = `${input.missionId}:${input.id}`;
      const existing = rows.get(key);
      const at = input.at.toISOString();
      if (!existing || existing.lastSeenAt < at) {
        rows.set(key, {
          id: input.id,
          missionId: mission.id,
          missionName: mission.name,
          missionStatus: mission.status,
          role: input.role ?? existing?.role ?? null,
          source: input.source,
          lastSeenAt: at,
          status: input.status,
        });
      }
    };
    for (const finding of findings) {
      if (finding.createdByAgentId) {
        upsert({
          id: finding.createdByAgentId,
          missionId: finding.missionId,
          role: "red",
          source: "finding.createdBy",
          at: finding.updatedAt,
          status: finding.status,
        });
      }
      if (finding.validatedByAgentId) {
        upsert({
          id: finding.validatedByAgentId,
          missionId: finding.missionId,
          role: "validator",
          source: "finding.validatedBy",
          at: finding.updatedAt,
          status: finding.status,
        });
      }
    }
    for (const retest of retests) {
      upsert({
        id: retest.ranByAgentId,
        missionId: retest.missionId,
        role: "retest",
        source: "retest",
        at: retest.createdAt,
        status: retest.outcome,
      });
    }
    for (const event of events) {
      const payload = event.payload && typeof event.payload === "object" ? (event.payload as Record<string, unknown>) : {};
      const role = typeof payload.profile === "string" ? payload.profile : typeof payload.role === "string" ? payload.role : null;
      upsert({
        id: event.actorId,
        missionId: event.missionId ?? "",
        role,
        source: `audit.${event.action}`,
        at: event.createdAt,
        status: event.action,
      });
    }
    return [...rows.values()].sort((a, b) => (a.lastSeenAt < b.lastSeenAt ? 1 : a.lastSeenAt > b.lastSeenAt ? -1 : a.id.localeCompare(b.id)));
  }

  private async assertBlockedRetest(findingId: string, missionId: string, retestId: string | undefined) {
    if (!retestId) throw new ApiError("CONFLICT_STATE", "A blocked retest is required", 409);
    const retest = await this.prisma.retestResult.findUnique({ where: { id: retestId } });
    if (!retest || retest.outcome !== "blocked" || retest.findingId !== findingId || retest.missionId !== missionId) {
      throw new ApiError("CONFLICT_STATE", "A blocked retest for this finding is required", 409);
    }
    const newerOpen = await this.prisma.retestResult.findFirst({
      where: { findingId, outcome: "still_reachable", createdAt: { gt: retest.createdAt } },
    });
    if (newerOpen) {
      throw new ApiError("CONFLICT_STATE", "A newer retest still reaches the sink", 409);
    }
  }

  private withTimestamps(body: unknown, fields: Array<"createdAt" | "updatedAt"> = ["createdAt", "updatedAt"]) {
    const record = typeof body === "object" && body ? { ...(body as Record<string, unknown>) } : {};
    const now = new Date().toISOString();
    for (const field of fields) {
      if (record[field] === undefined) record[field] = now;
    }
    return record;
  }

  private sameOrg(actor: Actor, orgId: string) {
    if (actor.orgId !== orgId) throw new ApiError("FORBIDDEN", "Org context does not match the path", 403);
  }

  private sameMission(service: ServiceIdentity, missionId: string) {
    if (service.missionId !== missionId) {
      throw new ApiError("FORBIDDEN", "Service token mission does not match the path", 403);
    }
  }

  private async findMission(id: string) {
    const mission = await this.prisma.mission.findUnique({ where: { id } });
    if (!mission) throw new ApiError("NOT_FOUND", "Mission not found", 404);
    return mission;
  }

  private async requireMission(actor: Actor, id: string) {
    const mission = await this.prisma.mission.findUnique({ where: { id } });
    if (!mission || mission.orgId !== actor.orgId) throw new ApiError("NOT_FOUND", "Mission not found", 404);
    return mission;
  }

  private assertUnarchived(mission: Pick<Mission, "archivedAt">) {
    if (mission.archivedAt) {
      throw new ApiError("CONFLICT_STATE", "Restore the mission before changing its lifecycle", 409);
    }
  }

  private async requireOrgFinding(actor: Actor, id: string) {
    const finding = await this.prisma.finding.findUnique({ where: { id } });
    if (!finding) throw new ApiError("NOT_FOUND", "Finding not found", 404);
    await this.requireMission(actor, finding.missionId);
    return finding;
  }

  private auditMission(actor: Actor, missionId: string, action: string, payload: Record<string, unknown> = {}) {
    return this.audit({ orgId: actor.orgId, actorId: actor.id, action, resourceType: "mission", resourceId: missionId, missionId, payload });
  }

  private async audit(input: {
    orgId: string;
    actorId: string;
    actorType?: "user" | "agent" | "system";
    action: string;
    resourceType: string;
    resourceId?: string;
    missionId?: string;
    payload: Record<string, unknown>;
  }) {
    await this.prisma.auditEvent.create({
      data: {
        id: randomUUID(),
        orgId: input.orgId,
        missionId: input.missionId,
        actorType: input.actorType ?? "user",
        actorId: input.actorId,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        payload: asJson(input.payload),
      },
    });
  }

  private findingView(row: Finding, mappings: MappingView[] = []) {
    return {
      id: row.id,
      missionId: row.missionId,
      status: row.status,
      title: row.title,
      summary: row.summary,
      severity: row.severity,
      assetRefs: row.assetRefs,
      cweIds: row.cweIds,
      attackTechniques: row.attackTechniques,
      exploitChainId: row.exploitChainId,
      createdByAgentId: row.createdByAgentId,
      validatedByAgentId: row.validatedByAgentId,
      closedRetestId: row.closedRetestId,
      mappings,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private chainView(row: ExploitChain) {
    return {
      id: row.id,
      missionId: row.missionId,
      findingId: row.findingId,
      schemaVersion: row.schemaVersion,
      title: row.title,
      preconditions: row.preconditions,
      steps: row.steps,
      sink: row.sink,
      impactSummary: row.impactSummary,
      proof: row.proof,
      contentHash: row.contentHash,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /** List view keeps sink kind + hashes only — no step payloads in hub tables. */
  private chainListView(row: ExploitChain) {
    const sink = (row.sink ?? {}) as Record<string, unknown>;
    return {
      id: row.id,
      missionId: row.missionId,
      findingId: row.findingId,
      title: row.title,
      sinkKind: typeof sink.kind === "string" ? sink.kind : null,
      contentHash: row.contentHash,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private retestView(row: RetestResult) {
    return {
      id: row.id,
      missionId: row.missionId,
      exploitChainId: row.exploitChainId,
      findingId: row.findingId,
      outcome: row.outcome,
      replayedStepCount: row.replayedStepCount,
      blockedAtOrdinal: row.blockedAtOrdinal,
      errorMessage: row.errorMessage,
      proof: row.proof,
      ranByAgentId: row.ranByAgentId,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private controlView(row: ControlImpactRecord) {
    return {
      id: row.id,
      missionId: row.missionId,
      findingId: row.findingId,
      exploitChainId: row.exploitChainId,
      framework: row.framework,
      controlIds: row.controlIds,
      status: row.status,
      evidenceHashes: row.evidenceHashes,
      retestResultId: row.retestResultId,
      notes: row.notes,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
