-- Funding round only (Classic removed), shown return ranges, slot reasons, product gallery, company notifications.

ALTER TABLE "listed_products"
  ALTER COLUMN "fundingModel" SET DEFAULT 'round',
  ADD COLUMN "returnMinPercent" DOUBLE PRECISION,
  ADD COLUMN "returnMaxPercent" DOUBLE PRECISION,
  ADD COLUMN "slotTerms" JSONB,
  ADD COLUMN "imageFileIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "listed_investments"
  ADD COLUMN "resultReason" TEXT;

CREATE TABLE "company_notifications" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL DEFAULT '',
  "productId" TEXT,
  "readAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dedupeKey" TEXT,
  CONSTRAINT "company_notifications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "company_notifications_companyId_dedupeKey_key" ON "company_notifications"("companyId", "dedupeKey");
CREATE INDEX "company_notifications_companyId_createdAt_id_idx" ON "company_notifications"("companyId", "createdAt" DESC, "id" DESC);
CREATE INDEX "company_notifications_companyId_readAt_idx" ON "company_notifications"("companyId", "readAt");
