-- CreateTable
CREATE TABLE "Org" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Org_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Member" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT,
    "displayName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mission" (
    "id" UUID NOT NULL,
    "schemaVersion" TEXT NOT NULL,
    "orgId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL,
    "impactTierMax" TEXT NOT NULL,
    "scope" JSONB NOT NULL,
    "modelProfiles" JSONB NOT NULL,
    "budgets" JSONB NOT NULL,
    "compiledPolicy" JSONB,
    "createdBy" TEXT NOT NULL,
    "authorizedBy" TEXT,
    "authorizedAt" TIMESTAMP(3),
    "windowStart" TIMESTAMP(3),
    "windowEnd" TIMESTAMP(3),
    "killSwitchArmed" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoleAssignment" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "missionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoleAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderKey" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "providerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgModelProfile" (
    "orgId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "params" JSONB,

    CONSTRAINT "OrgModelProfile_pkey" PRIMARY KEY ("orgId","name")
);

-- CreateTable
CREATE TABLE "Finding" (
    "id" UUID NOT NULL,
    "missionId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "assetRefs" JSONB NOT NULL,
    "cweIds" TEXT[],
    "attackTechniques" TEXT[],
    "exploitChainId" UUID,
    "createdByAgentId" UUID,
    "validatedByAgentId" UUID,
    "closedRetestId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Finding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExploitChain" (
    "id" UUID NOT NULL,
    "missionId" UUID NOT NULL,
    "findingId" UUID,
    "schemaVersion" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "preconditions" TEXT[],
    "steps" JSONB NOT NULL,
    "sink" JSONB NOT NULL,
    "impactSummary" TEXT NOT NULL,
    "proof" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExploitChain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetestResult" (
    "id" UUID NOT NULL,
    "missionId" UUID NOT NULL,
    "exploitChainId" UUID NOT NULL,
    "findingId" UUID NOT NULL,
    "outcome" TEXT NOT NULL,
    "replayedStepCount" INTEGER NOT NULL,
    "blockedAtOrdinal" INTEGER,
    "errorMessage" TEXT,
    "proof" JSONB NOT NULL,
    "ranByAgentId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetestResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControlImpactRecord" (
    "id" UUID NOT NULL,
    "missionId" UUID NOT NULL,
    "findingId" UUID NOT NULL,
    "exploitChainId" UUID,
    "framework" TEXT NOT NULL,
    "controlIds" TEXT[],
    "status" TEXT NOT NULL,
    "evidenceHashes" TEXT[],
    "retestResultId" UUID,
    "notes" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ControlImpactRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "missionId" UUID,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RemediateApproval" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "missionId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RemediateApproval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Member_userId_idx" ON "Member"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Member_orgId_userId_key" ON "Member"("orgId", "userId");

-- CreateIndex
CREATE INDEX "Mission_orgId_createdAt_idx" ON "Mission"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "Mission_orgId_status_idx" ON "Mission"("orgId", "status");

-- CreateIndex
CREATE INDEX "RoleAssignment_orgId_userId_idx" ON "RoleAssignment"("orgId", "userId");

-- CreateIndex
CREATE INDEX "RoleAssignment_missionId_idx" ON "RoleAssignment"("missionId");

-- CreateIndex
CREATE INDEX "ProviderKey_orgId_idx" ON "ProviderKey"("orgId");

-- CreateIndex
CREATE INDEX "Finding_missionId_createdAt_idx" ON "Finding"("missionId", "createdAt");

-- CreateIndex
CREATE INDEX "ExploitChain_missionId_idx" ON "ExploitChain"("missionId");

-- CreateIndex
CREATE INDEX "RetestResult_missionId_createdAt_idx" ON "RetestResult"("missionId", "createdAt");

-- CreateIndex
CREATE INDEX "ControlImpactRecord_missionId_idx" ON "ControlImpactRecord"("missionId");

-- CreateIndex
CREATE INDEX "AuditEvent_orgId_createdAt_idx" ON "AuditEvent"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_missionId_createdAt_idx" ON "AuditEvent"("missionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RemediateApproval_missionId_userId_key" ON "RemediateApproval"("missionId", "userId");

-- AddForeignKey
ALTER TABLE "Member" ADD CONSTRAINT "Member_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mission" ADD CONSTRAINT "Mission_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleAssignment" ADD CONSTRAINT "RoleAssignment_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleAssignment" ADD CONSTRAINT "RoleAssignment_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderKey" ADD CONSTRAINT "ProviderKey_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgModelProfile" ADD CONSTRAINT "OrgModelProfile_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Finding" ADD CONSTRAINT "Finding_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExploitChain" ADD CONSTRAINT "ExploitChain_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExploitChain" ADD CONSTRAINT "ExploitChain_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "Finding"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetestResult" ADD CONSTRAINT "RetestResult_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetestResult" ADD CONSTRAINT "RetestResult_exploitChainId_fkey" FOREIGN KEY ("exploitChainId") REFERENCES "ExploitChain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetestResult" ADD CONSTRAINT "RetestResult_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "Finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ControlImpactRecord" ADD CONSTRAINT "ControlImpactRecord_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ControlImpactRecord" ADD CONSTRAINT "ControlImpactRecord_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "Finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ControlImpactRecord" ADD CONSTRAINT "ControlImpactRecord_exploitChainId_fkey" FOREIGN KEY ("exploitChainId") REFERENCES "ExploitChain"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RemediateApproval" ADD CONSTRAINT "RemediateApproval_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RemediateApproval" ADD CONSTRAINT "RemediateApproval_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;


CREATE UNIQUE INDEX "RoleAssignment_org_wide_key" ON "RoleAssignment" ("orgId", "userId", "role") WHERE "missionId" IS NULL;
CREATE UNIQUE INDEX "RoleAssignment_mission_key" ON "RoleAssignment" ("orgId", "userId", "role", "missionId") WHERE "missionId" IS NOT NULL;

CREATE OR REPLACE FUNCTION audit_event_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit events are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_event_no_update
BEFORE UPDATE OR DELETE ON "AuditEvent"
FOR EACH ROW EXECUTE FUNCTION audit_event_append_only();
