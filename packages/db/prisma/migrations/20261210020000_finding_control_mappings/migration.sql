-- CreateTable
CREATE TABLE "FindingControlMapping" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "missionId" UUID NOT NULL,
    "findingId" UUID NOT NULL,
    "framework" TEXT NOT NULL,
    "controlId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'active',
    "basis" TEXT[],
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FindingControlMapping_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FindingControlMapping_findingId_framework_controlId_key" ON "FindingControlMapping"("findingId", "framework", "controlId");

-- CreateIndex
CREATE INDEX "FindingControlMapping_missionId_framework_controlId_idx" ON "FindingControlMapping"("missionId", "framework", "controlId");

-- CreateIndex
CREATE INDEX "FindingControlMapping_orgId_framework_controlId_idx" ON "FindingControlMapping"("orgId", "framework", "controlId");

-- AddForeignKey
ALTER TABLE "FindingControlMapping" ADD CONSTRAINT "FindingControlMapping_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FindingControlMapping" ADD CONSTRAINT "FindingControlMapping_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FindingControlMapping" ADD CONSTRAINT "FindingControlMapping_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "Finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;
