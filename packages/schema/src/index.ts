import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { hashExploitChain } from "./canonical";

export const SCHEMA_VERSION = "0.1.0" as const;

export const impactTierSchema = z.enum(["observe", "prove", "remediate"]);
export const missionStatusSchema = z.enum([
  "draft",
  "pending_authorization",
  "authorized",
  "running",
  "paused",
  "kill_requested",
  "killed",
  "completed",
  "failed",
]);
export const findingStatusSchema = z.enum([
  "candidate",
  "validated",
  "rejected",
  "remediating",
  "retesting",
  "closed",
  "regressed",
]);
export const retestOutcomeSchema = z.enum(["blocked", "still_reachable", "errored"]);
export const controlStatusSchema = z.enum(["failing", "compensating", "passing", "untested"]);
export const agentRoleSchema = z.enum(["coordinator", "red", "validator", "blue", "fix_eval"]);
export const severitySchema = z.enum(["critical", "high", "medium", "low", "info"]);
export const actorTypeSchema = z.enum(["user", "agent", "system"]);
export const assetKindSchema = z.enum(["url", "host", "cidr", "repo", "service"]);
export const sinkKindSchema = z.enum(["http_sink", "data_access", "auth_bypass", "other"]);

export type ImpactTier = z.infer<typeof impactTierSchema>;
export type MissionStatus = z.infer<typeof missionStatusSchema>;
export type FindingStatus = z.infer<typeof findingStatusSchema>;
export type RetestOutcome = z.infer<typeof retestOutcomeSchema>;
export type ControlStatus = z.infer<typeof controlStatusSchema>;
export type AgentRole = z.infer<typeof agentRoleSchema>;
export type Severity = z.infer<typeof severitySchema>;

const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });

export const missionBudgetsSchema = z.object({
  maxTargets: z.number().finite().nonnegative().default(50),
  maxToolCalls: z.number().finite().nonnegative().default(5000),
  maxModelUsd: z.number().finite().nonnegative().default(25),
  maxSandboxMinutes: z.number().finite().nonnegative().default(120),
});

export const modelProfileRefSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const modelProfilesSchema = z
  .object({
    coordinator: modelProfileRefSchema.optional(),
    red: modelProfileRefSchema.optional(),
    validator: modelProfileRefSchema.optional(),
    blue: modelProfileRefSchema.optional(),
    fix_eval: modelProfileRefSchema.optional(),
  })
  .strict()
  .superRefine((profiles, ctx) => {
    addProfileSeparationIssues(profiles, ctx, []);
  });

export const assetRefSchema = z.object({
  kind: assetKindSchema,
  value: z.string().min(1),
  labels: z.record(z.string(), z.string()).optional(),
});

export const quietHourSchema = z.object({
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
});

export const timeWindowSchema = z.object({
  start: timestamp.optional(),
  end: timestamp.optional(),
  quietHours: z.array(quietHourSchema).optional(),
});

export const scopeDocumentSchema = z.object({
  assets: z.array(assetRefSchema),
  exclusions: z.array(assetRefSchema).default([]),
  timeWindow: timeWindowSchema.optional(),
  impactTierMax: impactTierSchema,
  budgets: missionBudgetsSchema.optional(),
  modelProfiles: modelProfilesSchema.optional(),
  approvers: z.array(uuid).default([]),
});

export const missionSchema = z
  .object({
    id: uuid,
    schemaVersion: z.literal(SCHEMA_VERSION),
    orgId: uuid,
    name: z.string().min(1).max(128),
    description: z.string().max(8000).optional(),
    status: missionStatusSchema,
    impactTierMax: impactTierSchema,
    scope: scopeDocumentSchema,
    modelProfiles: modelProfilesSchema,
    budgets: missionBudgetsSchema,
    createdBy: uuid,
    authorizedBy: uuid.optional(),
    authorizedAt: timestamp.optional(),
    windowStart: timestamp.optional(),
    windowEnd: timestamp.optional(),
    killSwitchArmed: z.boolean().default(true),
    archivedAt: timestamp.nullable().optional(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .superRefine((mission, ctx) => {
    addProfileSeparationIssues(mission.modelProfiles, ctx, ["modelProfiles"]);
  });

export const findingSchema = z
  .object({
    id: uuid,
    missionId: uuid,
    status: findingStatusSchema,
    title: z.string().min(1),
    summary: z.string().min(1),
    severity: severitySchema,
    assetRefs: z.array(assetRefSchema),
    cweIds: z.array(z.string()).default([]),
    attackTechniques: z.array(z.string()).default([]),
    exploitChainId: uuid.optional(),
    createdByAgentId: uuid.optional(),
    validatedByAgentId: uuid.optional(),
    closedRetestId: uuid.optional(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .superRefine((finding, ctx) => {
    if (
      finding.createdByAgentId &&
      finding.validatedByAgentId &&
      finding.createdByAgentId === finding.validatedByAgentId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["validatedByAgentId"],
        message: "validatedByAgentId must differ from createdByAgentId",
      });
    }
    if (finding.status === "closed" && !finding.closedRetestId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["closedRetestId"],
        message: "closed requires closedRetestId",
      });
    }
    if (finding.status === "validated" && !finding.exploitChainId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["exploitChainId"],
        message: "validated requires exploitChainId",
      });
    }
  });

export const chainStepSchema = z.object({
  ordinal: z.number().int().nonnegative(),
  action: z.string().min(1),
  toolId: z.string().min(1),
  inputSummary: z.record(z.string(), z.unknown()),
  observed: z.record(z.string(), z.unknown()),
  evidenceRefs: z.array(z.string()).default([]),
  startedAt: timestamp,
  endedAt: timestamp,
});

export const sinkDescriptionSchema = z.object({
  kind: sinkKindSchema,
  description: z.string().min(1),
  successCriteria: z.string().min(1),
});

export const proofSchema = z.object({
  artifactKeys: z.array(z.string()).default([]),
  requestResponseHashes: z.array(z.string()).default([]),
  notes: z.string().optional(),
  tokenizedSamples: z.record(z.string(), z.unknown()).optional(),
});

export const exploitChainDraftSchema = z.object({
  id: uuid,
  missionId: uuid,
  findingId: uuid.optional(),
  schemaVersion: z.literal(SCHEMA_VERSION),
  title: z.string().min(1),
  preconditions: z.array(z.string()).default([]),
  steps: z.array(chainStepSchema).min(1),
  sink: sinkDescriptionSchema,
  impactSummary: z.string().min(1),
  proof: proofSchema,
  createdAt: timestamp,
});

export const exploitChainSchema = exploitChainDraftSchema
  .extend({
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .superRefine((chain, ctx) => {
    if (chain.contentHash !== hashExploitChain(chain)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["contentHash"],
        message: "contentHash does not match the canonical payload",
      });
    }
  });

export const retestResultSchema = z
  .object({
    id: uuid,
    missionId: uuid,
    exploitChainId: uuid,
    findingId: uuid,
    outcome: retestOutcomeSchema,
    replayedStepCount: z.number().int().nonnegative(),
    blockedAtOrdinal: z.number().int().nonnegative().optional(),
    errorMessage: z.string().optional(),
    proof: proofSchema,
    ranByAgentId: uuid,
    createdAt: timestamp,
  })
  .superRefine((retest, ctx) => {
    if (retest.outcome === "blocked" && retest.blockedAtOrdinal === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["blockedAtOrdinal"],
        message: "blocked retest requires blockedAtOrdinal",
      });
    }
    if (retest.outcome === "errored" && !retest.errorMessage) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["errorMessage"],
        message: "errored retest requires errorMessage",
      });
    }
  });

export const controlImpactRecordSchema = z
  .object({
    id: uuid,
    missionId: uuid,
    findingId: uuid,
    exploitChainId: uuid.optional(),
    framework: z.string().min(1),
    controlIds: z.array(z.string()),
    status: controlStatusSchema,
    evidenceHashes: z.array(z.string()).default([]),
    retestResultId: uuid.optional(),
    notes: z.string().optional(),
    updatedAt: timestamp,
  })
  .superRefine((record, ctx) => {
    if (record.status === "passing" && !record.retestResultId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["retestResultId"],
        message: "passing requires retestResultId",
      });
    }
  });

export const auditEventSchema = z.object({
  id: uuid,
  orgId: uuid,
  missionId: uuid.optional(),
  actorType: actorTypeSchema,
  actorId: z.string().min(1),
  action: z.string().min(1),
  resourceType: z.string().min(1),
  resourceId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: timestamp,
});

export type MissionBudgets = z.infer<typeof missionBudgetsSchema>;
export type ModelProfileRef = z.infer<typeof modelProfileRefSchema>;
export type ModelProfiles = z.infer<typeof modelProfilesSchema>;
export type AssetRef = z.infer<typeof assetRefSchema>;
export type ScopeDocument = z.infer<typeof scopeDocumentSchema>;
export type Mission = z.infer<typeof missionSchema>;
export type Finding = z.infer<typeof findingSchema>;
export type ChainStep = z.infer<typeof chainStepSchema>;
export type SinkDescription = z.infer<typeof sinkDescriptionSchema>;
export type Proof = z.infer<typeof proofSchema>;
export type ExploitChain = z.infer<typeof exploitChainSchema>;
export type RetestResult = z.infer<typeof retestResultSchema>;
export type ControlImpactRecord = z.infer<typeof controlImpactRecordSchema>;
export type AuditEvent = z.infer<typeof auditEventSchema>;

export function addProfileSeparationIssues(
  profiles: Partial<ModelProfiles> | undefined,
  ctx: z.RefinementCtx,
  pathPrefix: Array<string | number>,
): void {
  if (!profiles) return;
  const pairs: Array<[AgentRole, AgentRole, string]> = [
    ["validator", "red", "validator provider+model must differ from red"],
    ["fix_eval", "blue", "fix_eval provider+model must differ from blue"],
  ];
  for (const [leftRole, rightRole, message] of pairs) {
    const left = profiles[leftRole];
    const right = profiles[rightRole];
    if (left && right && left.providerId === right.providerId && left.model === right.model) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...pathPrefix, leftRole],
        message,
      });
    }
  }
}

export function profilesCollide(
  profiles: Partial<ModelProfiles> | undefined,
  leftRole: AgentRole,
  rightRole: AgentRole,
): boolean {
  const left = profiles?.[leftRole];
  const right = profiles?.[rightRole];
  if (!left || !right) return false;
  return left.providerId === right.providerId && left.model === right.model;
}

const jsonSchemaTargets = {
  Mission: missionSchema,
  MissionBudgets: missionBudgetsSchema,
  ModelProfileRef: modelProfileRefSchema,
  Finding: findingSchema,
  AssetRef: assetRefSchema,
  ExploitChain: exploitChainSchema,
  ChainStep: chainStepSchema,
  SinkDescription: sinkDescriptionSchema,
  Proof: proofSchema,
  RetestResult: retestResultSchema,
  ControlImpactRecord: controlImpactRecordSchema,
  AuditEvent: auditEventSchema,
} as const;

export function exportJsonSchemas(): {
  schemaVersion: typeof SCHEMA_VERSION;
  schemas: Record<keyof typeof jsonSchemaTargets, unknown>;
} {
  const schemas = {} as Record<keyof typeof jsonSchemaTargets, unknown>;
  for (const key of Object.keys(jsonSchemaTargets) as Array<keyof typeof jsonSchemaTargets>) {
    schemas[key] = zodToJsonSchema(jsonSchemaTargets[key], {
      name: key,
      $refStrategy: "none",
    });
  }
  return { schemaVersion: SCHEMA_VERSION, schemas };
}

export { canonicalHash, canonicalJson, hashExploitChain, sha256Hex } from "./canonical";
