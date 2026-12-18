-- Investor teams: lifetime commission (TEAM_COMMISSION_PLAN.md). Replaces the one-time recruit reward.
-- Whoever brought an investor gets a share of every profit they make; the team leader gets a share of
-- every member's profit. Paid from the reserve fund; the investor's own profit is never reduced.

ALTER TYPE "WalletTxType" ADD VALUE 'team_commission';

-- Who brought this investor: written once (referral link at sign-up, or the first team invite or approval), never changed
ALTER TABLE "users" ADD COLUMN "referredById" TEXT, ADD COLUMN "referredAt" TIMESTAMP(3);
CREATE INDEX "users_referredById_idx" ON "users"("referredById") WHERE "referredById" IS NOT NULL;
ALTER TABLE "users" ADD CONSTRAINT "users_referredById_fkey" FOREIGN KEY ("referredById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Members already counted by the step 5 recruit switch keep who brought them
UPDATE "users" u SET "referredById" = m."recruitedById", "referredAt" = m."joinedAt"
FROM "team_members" m
WHERE m."userId" = u."id" AND m."recruitedById" IS NOT NULL AND u."referredById" IS NULL AND m."recruitedById" <> u."id";

CREATE TYPE "TeamCommissionKind" AS ENUM ('recruiter', 'leader');
-- due: made at payout, paid by the next job run; held: the reserve was short, an admin releases it
CREATE TYPE "TeamCommissionStatus" AS ENUM ('due', 'paid', 'held');

CREATE TABLE "team_commissions" (
    "id" TEXT NOT NULL,
    "kind" "TeamCommissionKind" NOT NULL,
    "userId" TEXT NOT NULL,
    "fromUserId" TEXT NOT NULL,
    "investmentId" TEXT NOT NULL,
    "teamId" TEXT,
    "percent" DOUBLE PRECISION NOT NULL,
    "profitCents" BIGINT NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "status" "TeamCommissionStatus" NOT NULL DEFAULT 'due',
    "walletTransactionId" TEXT,
    "paidAt" TIMESTAMP(3),
    "heldAt" TIMESTAMP(3),
    "releasedById" TEXT,
    "notifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "team_commissions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "team_commissions_amount_positive" CHECK ("amountCents" > 0),
    CONSTRAINT "team_commissions_not_self" CHECK ("userId" <> "fromUserId")
);
-- One of each kind for each payout
CREATE UNIQUE INDEX "team_commissions_investmentId_kind_key" ON "team_commissions"("investmentId", "kind");
CREATE INDEX "team_commissions_userId_createdAt_idx" ON "team_commissions"("userId", "createdAt" DESC);
CREATE INDEX "team_commissions_fromUserId_idx" ON "team_commissions"("fromUserId");
CREATE INDEX "team_commissions_status_createdAt_idx" ON "team_commissions"("status", "createdAt");
CREATE INDEX "team_commissions_unnotified_idx" ON "team_commissions"("userId") WHERE "status" = 'paid' AND "notifiedAt" IS NULL;
ALTER TABLE "team_commissions" ADD CONSTRAINT "team_commissions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "team_commissions" ADD CONSTRAINT "team_commissions_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "team_commissions" ADD CONSTRAINT "team_commissions_investmentId_fkey" FOREIGN KEY ("investmentId") REFERENCES "listed_investments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "team_commissions" ADD CONSTRAINT "team_commissions_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "investor_teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "team_commissions" ENABLE ROW LEVEL SECURITY;
