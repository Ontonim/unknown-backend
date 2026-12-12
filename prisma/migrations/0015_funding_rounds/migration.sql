-- Funding round model (admin docs 03, "Funding rounds"). Classic products keep working as before.

ALTER TABLE "listed_products"
  ADD COLUMN "fundingModel" TEXT NOT NULL DEFAULT 'classic',
  ADD COLUMN "ownContributionCents" BIGINT,
  ADD COLUMN "fixedReturnPercent" DOUBLE PRECISION,
  ADD COLUMN "slotHours" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
  ADD COLUMN "slotRates" JSONB;

ALTER TABLE "campaigns"
  ADD COLUMN "workEndsAt" TIMESTAMP(3),
  ADD COLUMN "payoutAt" TIMESTAMP(3),
  ADD COLUMN "releasedAt" TIMESTAMP(3),
  ADD COLUMN "releasedCents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "repaidCents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "reserveCents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "reserveRepaidCents" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "listed_investments"
  ADD COLUMN "slotHours" INTEGER,
  ADD COLUMN "returnPercent" DOUBLE PRECISION;
