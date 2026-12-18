-- Investor teams, step 4: a completed cycle makes a reward; an admin approves it and each share goes to a wallet.

ALTER TYPE "WalletTxType" ADD VALUE 'team_reward';

CREATE TYPE "TeamRewardKind" AS ENUM ('cycle', 'recruit', 'milestone');
CREATE TYPE "TeamRewardStatus" AS ENUM ('pending', 'approved', 'rejected');

CREATE TABLE "team_rewards" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "kind" "TeamRewardKind" NOT NULL,
    "cycleId" TEXT,
    "forUserId" TEXT,
    "amountCents" BIGINT NOT NULL,
    "ratePercent" DOUBLE PRECISION,
    "status" "TeamRewardStatus" NOT NULL DEFAULT 'pending',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "rejectReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "team_rewards_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "team_rewards_amount_positive" CHECK ("amountCents" > 0)
);
CREATE UNIQUE INDEX "team_rewards_cycleId_key" ON "team_rewards"("cycleId");
CREATE INDEX "team_rewards_status_createdAt_idx" ON "team_rewards"("status", "createdAt");
CREATE INDEX "team_rewards_teamId_createdAt_idx" ON "team_rewards"("teamId", "createdAt" DESC);
-- Recruit reward: one new member, once in a lifetime (step 5)
CREATE UNIQUE INDEX "team_rewards_one_recruit" ON "team_rewards"("forUserId") WHERE "kind" = 'recruit';
ALTER TABLE "team_rewards" ADD CONSTRAINT "team_rewards_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "investor_teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "team_rewards" ADD CONSTRAINT "team_rewards_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "team_cycles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "team_reward_shares" (
    "rewardId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "sharePercent" DOUBLE PRECISION NOT NULL,
    "contributedCents" BIGINT NOT NULL,
    "walletTransactionId" TEXT,
    "paidAt" TIMESTAMP(3),
    CONSTRAINT "team_reward_shares_pkey" PRIMARY KEY ("rewardId", "userId"),
    CONSTRAINT "team_reward_shares_amount_non_negative" CHECK ("amountCents" >= 0)
);
CREATE INDEX "team_reward_shares_userId_idx" ON "team_reward_shares"("userId");
ALTER TABLE "team_reward_shares" ADD CONSTRAINT "team_reward_shares_rewardId_fkey" FOREIGN KEY ("rewardId") REFERENCES "team_rewards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "team_reward_shares" ADD CONSTRAINT "team_reward_shares_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "team_rewards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "team_reward_shares" ENABLE ROW LEVEL SECURITY;
