BEGIN;

ALTER TABLE "Mission" ADD COLUMN "archivedAt" TIMESTAMP(3);

CREATE INDEX "Mission_orgId_archivedAt_createdAt_id_idx"
  ON "Mission"("orgId", "archivedAt", "createdAt", "id");

-- Prevent parent deletes/key rewrites from trying to mutate immutable audit rows.
-- Keep both the audit references and the append-only trigger in place.
ALTER TABLE "AuditEvent"
  DROP CONSTRAINT "AuditEvent_orgId_fkey",
  DROP CONSTRAINT "AuditEvent_missionId_fkey",
  ADD CONSTRAINT "AuditEvent_orgId_fkey" FOREIGN KEY ("orgId")
    REFERENCES "Org"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "AuditEvent_missionId_fkey" FOREIGN KEY ("missionId")
    REFERENCES "Mission"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

COMMIT;
