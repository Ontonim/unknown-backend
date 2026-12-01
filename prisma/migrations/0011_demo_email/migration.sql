-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "emailedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "notifications_emailedAt_createdAt_idx" ON "notifications"("emailedAt", "createdAt");


-- Ager notification-er email pathano hobe na
UPDATE "notifications" SET "emailedAt" = "createdAt";
