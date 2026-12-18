-- Investor teams, steps 5 and 6: recruit and milestone rewards (off by default), Team rules, a switch for team news.

-- Who brought the member in, and the first cycle where their minimum counts
ALTER TABLE "team_members" ADD COLUMN "recruitedById" TEXT, ADD COLUMN "recruitCycleId" TEXT;
CREATE INDEX "team_members_recruitedById_idx" ON "team_members"("recruitedById") WHERE "recruitedById" IS NOT NULL;

-- Highest active member count, so a milestone is paid once
ALTER TABLE "investor_teams" ADD COLUMN "activePeak" INTEGER NOT NULL DEFAULT 0;
UPDATE "investor_teams" SET "activePeak" = "activeMembers";

-- The reward rate is fixed when a cycle starts; changing Team rules does not change a running cycle
ALTER TABLE "team_cycles" ADD COLUMN "rewardRate" DOUBLE PRECISION;

ALTER TABLE "team_rewards" ADD COLUMN "milestone" INTEGER;
CREATE UNIQUE INDEX "team_rewards_one_milestone" ON "team_rewards"("teamId", "milestone") WHERE "kind" = 'milestone';

ALTER TABLE "notification_settings" ADD COLUMN "teams" BOOLEAN NOT NULL DEFAULT true;
