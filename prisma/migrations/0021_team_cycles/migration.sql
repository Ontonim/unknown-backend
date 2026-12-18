-- Investor teams, step 2: target cycles, counted contribution on investments, leaderboard. Still no money moves.

CREATE TYPE "TeamCycleStatus" AS ENUM ('open', 'completed', 'closed');

ALTER TABLE "investor_teams"
  ADD COLUMN "hideOnBoard" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "cyclesCompleted" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "investor_teams_status_cyclesCompleted_idx" ON "investor_teams"("status", "cyclesCompleted" DESC);

-- Set when the investor was in a team at invest time. The job counts it once the cancel window has passed.
ALTER TABLE "listed_investments"
  ADD COLUMN "teamId" TEXT,
  ADD COLUMN "teamCreditCents" BIGINT,
  ADD COLUMN "teamCountedAt" TIMESTAMP(3),
  ADD COLUMN "teamCycleId" TEXT;
-- The every-tick job: team investments not counted yet
CREATE INDEX "listed_investments_team_due" ON "listed_investments"("cancellableUntil")
  WHERE "teamId" IS NOT NULL AND "teamCountedAt" IS NULL AND "status" <> 'cancelled';

CREATE TABLE "team_cycles" (
  "id" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "status" "TeamCycleStatus" NOT NULL DEFAULT 'open',
  "memberCount" INTEGER NOT NULL,
  "targetCents" BIGINT NOT NULL,
  "minimumCents" BIGINT NOT NULL,
  "totalCents" BIGINT NOT NULL DEFAULT 0,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "progressAlertAt" TIMESTAMP(3),
  "behindAlertAt" TIMESTAMP(3),
  CONSTRAINT "team_cycles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "team_cycles_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "investor_teams"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "team_cycles_teamId_number_key" ON "team_cycles"("teamId", "number");
CREATE INDEX "team_cycles_teamId_status_idx" ON "team_cycles"("teamId", "status");
-- One running cycle per team
CREATE UNIQUE INDEX "team_cycles_one_open" ON "team_cycles"("teamId") WHERE "status" = 'open';

CREATE TABLE "team_cycle_members" (
  "cycleId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "required" BOOLEAN NOT NULL,
  "contributedCents" BIGINT NOT NULL DEFAULT 0,
  "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leftAt" TIMESTAMP(3),
  "remindedAt" TIMESTAMP(3),
  CONSTRAINT "team_cycle_members_pkey" PRIMARY KEY ("cycleId", "userId"),
  CONSTRAINT "team_cycle_members_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "team_cycles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "team_cycle_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "team_cycle_members_userId_idx" ON "team_cycle_members"("userId");

-- Same as the other tables: only the backend reads these (RLS on, no policy)
ALTER TABLE "team_cycles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "team_cycle_members" ENABLE ROW LEVEL SECURITY;
