-- CreateTable
CREATE TABLE "MissionAttachment" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "missionId" UUID,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "contentText" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MissionAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MissionAttachment_orgId_kind_createdAt_idx" ON "MissionAttachment"("orgId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "MissionAttachment_missionId_createdAt_idx" ON "MissionAttachment"("missionId", "createdAt");

-- AddForeignKey
ALTER TABLE "MissionAttachment" ADD CONSTRAINT "MissionAttachment_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MissionAttachment" ADD CONSTRAINT "MissionAttachment_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
