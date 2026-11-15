-- Phase 4-6: product, investment, escrow
-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'OPEN', 'FUNDED', 'CLOSED', 'REJECTED', 'CANCELLED', 'SETTLED');

-- CreateEnum
CREATE TYPE "InvestmentStatus" AS ENUM ('ACTIVE', 'PAID', 'REFUNDED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "LedgerType" ADD VALUE 'INVEST';
ALTER TYPE "LedgerType" ADD VALUE 'INVEST_PAYOUT';
ALTER TYPE "LedgerType" ADD VALUE 'INVEST_REFUND';
ALTER TYPE "LedgerType" ADD VALUE 'RESERVE_LOCK';
ALTER TYPE "LedgerType" ADD VALUE 'RESERVE_RETURN';
ALTER TYPE "LedgerType" ADD VALUE 'REPAYMENT_FUND';
ALTER TYPE "LedgerType" ADD VALUE 'FUND_RELEASE';
ALTER TYPE "LedgerType" ADD VALUE 'ESCROW_RETURN';

-- AlterTable
ALTER TABLE "ledger_entries" ADD COLUMN     "productId" TEXT;

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "images" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "minInvest" BIGINT NOT NULL,
    "maxInvest" BIGINT NOT NULL,
    "targetAmount" BIGINT NOT NULL,
    "profitBp" INTEGER NOT NULL,
    "durationDays" INTEGER NOT NULL,
    "fundingEndsAt" TIMESTAMP(3),
    "status" "ProductStatus" NOT NULL DEFAULT 'DRAFT',
    "frozen" BOOLEAN NOT NULL DEFAULT false,
    "atRisk" BOOLEAN NOT NULL DEFAULT false,
    "rejectReason" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "raisedAmount" BIGINT NOT NULL DEFAULT 0,
    "releasedAmount" BIGINT NOT NULL DEFAULT 0,
    "reserveAmount" BIGINT NOT NULL DEFAULT 0,
    "escrow" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "investments" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "profitAmount" BIGINT NOT NULL,
    "payableAmount" BIGINT NOT NULL,
    "profitBp" INTEGER NOT NULL,
    "durationDays" INTEGER NOT NULL,
    "status" "InvestmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "startedAt" TIMESTAMP(3) NOT NULL,
    "maturesAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "investments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_settings" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "products_status_createdAt_id_idx" ON "products"("status", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "products_companyId_createdAt_idx" ON "products"("companyId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "products_status_fundingEndsAt_idx" ON "products"("status", "fundingEndsAt");

-- CreateIndex
CREATE INDEX "investments_userId_status_startedAt_idx" ON "investments"("userId", "status", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "investments_status_maturesAt_idx" ON "investments"("status", "maturesAt");

-- CreateIndex
CREATE INDEX "investments_productId_status_idx" ON "investments"("productId", "status");

-- CreateIndex
CREATE INDEX "ledger_entries_productId_createdAt_idx" ON "ledger_entries"("productId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "investments" ADD CONSTRAINT "investments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "investments" ADD CONSTRAINT "investments_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Safety nets ------------------------------------------------------------------
ALTER TABLE "products" ADD CONSTRAINT "products_escrow_nonneg" CHECK ("escrow" >= 0);
ALTER TABLE "products" ADD CONSTRAINT "products_amounts_valid" CHECK (
  "minInvest" > 0 AND "maxInvest" >= "minInvest" AND "targetAmount" >= "maxInvest"
  AND "raisedAmount" >= 0 AND "raisedAmount" <= "targetAmount"
  AND "releasedAmount" >= 0 AND "releasedAmount" <= "raisedAmount"
  AND "profitBp" >= 0 AND "durationDays" BETWEEN 1 AND 365
);
ALTER TABLE "investments" ADD CONSTRAINT "investments_amounts_valid" CHECK ("amount" > 0 AND "profitAmount" >= 0 AND "payableAmount" = "amount" + "profitAmount");
