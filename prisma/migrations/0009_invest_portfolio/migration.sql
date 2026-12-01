-- CreateEnum
CREATE TYPE "ListedInvestmentStatus" AS ENUM ('active', 'calculating', 'paid_out', 'cancelled');

-- CreateEnum
CREATE TYPE "InvestmentEventType" AS ENUM ('invested', 'started', 'calculating', 'paid_out', 'renewed', 'cancelled');

-- AlterTable
ALTER TABLE "sales_rows" ADD COLUMN     "flag" TEXT,
ADD COLUMN     "lockedAt" TIMESTAMP(3),
ADD COLUMN     "releasedAt" TIMESTAMP(3),
ADD COLUMN     "releasedById" TEXT;

-- CreateTable
CREATE TABLE "listed_investments" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "plan" TEXT NOT NULL,
    "lockDays" INTEGER NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "status" "ListedInvestmentStatus" NOT NULL DEFAULT 'active',
    "autoRenew" BOOLEAN NOT NULL,
    "acceptedRiskAt" TIMESTAMP(3) NOT NULL,
    "startUnitValue" DOUBLE PRECISION NOT NULL,
    "feePercent" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "maturesAt" TIMESTAMP(3) NOT NULL,
    "cancellableUntil" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "endUnitValue" DOUBLE PRECISION,
    "profitCents" BIGINT,
    "transactionFeeCents" BIGINT,
    "payoutCents" BIGINT,
    "paidOutAt" TIMESTAMP(3),
    "settlements" JSONB,
    "renewedFromId" TEXT,
    "renewedToId" TEXT,

    CONSTRAINT "listed_investments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listed_investment_events" (
    "investmentId" TEXT NOT NULL,
    "type" "InvestmentEventType" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "actorId" TEXT,

    CONSTRAINT "listed_investment_events_pkey" PRIMARY KEY ("investmentId","type")
);

-- CreateTable
CREATE TABLE "platform_ledger" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "type" TEXT NOT NULL,
    "fromAccount" TEXT NOT NULL,
    "toAccount" TEXT NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "memoCents" BIGINT,
    "userId" TEXT,
    "investmentId" TEXT,
    "productId" TEXT,
    "note" TEXT,
    "actorId" TEXT,

    CONSTRAINT "platform_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "listed_investments_renewedFromId_key" ON "listed_investments"("renewedFromId");

-- CreateIndex
CREATE UNIQUE INDEX "listed_investments_renewedToId_key" ON "listed_investments"("renewedToId");

-- CreateIndex
CREATE INDEX "listed_investments_userId_status_maturesAt_id_idx" ON "listed_investments"("userId", "status", "maturesAt", "id");

-- CreateIndex
CREATE INDEX "listed_investments_userId_status_paidOutAt_id_idx" ON "listed_investments"("userId", "status", "paidOutAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "listed_investments_userId_status_createdAt_id_idx" ON "listed_investments"("userId", "status", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "listed_investments_status_maturesAt_id_idx" ON "listed_investments"("status", "maturesAt", "id");

-- CreateIndex
CREATE INDEX "listed_investments_productId_userId_idx" ON "listed_investments"("productId", "userId");

-- CreateIndex
CREATE INDEX "listed_investments_campaignId_status_idx" ON "listed_investments"("campaignId", "status");

-- CreateIndex
CREATE INDEX "platform_ledger_investmentId_idx" ON "platform_ledger"("investmentId");

-- CreateIndex
CREATE INDEX "platform_ledger_fromAccount_idx" ON "platform_ledger"("fromAccount");

-- CreateIndex
CREATE INDEX "platform_ledger_toAccount_idx" ON "platform_ledger"("toAccount");

-- CreateIndex
CREATE INDEX "platform_ledger_at_id_idx" ON "platform_ledger"("at" DESC, "id" DESC);

-- AddForeignKey
ALTER TABLE "listed_investments" ADD CONSTRAINT "listed_investments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listed_investments" ADD CONSTRAINT "listed_investments_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listed_investments" ADD CONSTRAINT "listed_investments_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listed_investment_events" ADD CONSTRAINT "listed_investment_events_investmentId_fkey" FOREIGN KEY ("investmentId") REFERENCES "listed_investments"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Taka-r niyom DB-teo (code-e bhul holeo bhul row dhoke na)
ALTER TABLE "listed_investments" ADD CONSTRAINT "listed_investments_money_check" CHECK (
    "amountCents" > 0
    AND ("payoutCents" IS NULL OR "payoutCents" >= 0)
    AND ("transactionFeeCents" IS NULL OR "transactionFeeCents" >= 0)
    -- payout = amount + profit - fee, hubohu (doc 07)
    AND ("payoutCents" IS NULL OR "payoutCents" = "amountCents" + "profitCents" - "transactionFeeCents")
);
ALTER TABLE "listed_investments" ADD CONSTRAINT "listed_investments_result_check" CHECK (
    ("status" = 'paid_out') = ("payoutCents" IS NOT NULL AND "profitCents" IS NOT NULL AND "transactionFeeCents" IS NOT NULL AND "endUnitValue" IS NOT NULL AND "paidOutAt" IS NOT NULL)
);
ALTER TABLE "platform_ledger" ADD CONSTRAINT "platform_ledger_amount_check" CHECK ("amountCents" >= 0);
