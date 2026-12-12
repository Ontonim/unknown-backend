-- Investor teams, step 1: teams, members, join requests and invites, history. No money.

CREATE TYPE "TeamStatus" AS ENUM ('active', 'closed');
CREATE TYPE "TeamRole" AS ENUM ('leader', 'moderator', 'member');
CREATE TYPE "TeamVisibility" AS ENUM ('public', 'members', 'private');
CREATE TYPE "TeamJoinKind" AS ENUM ('request', 'invite');
CREATE TYPE "TeamJoinStatus" AS ENUM ('pending', 'approved', 'rejected', 'cancelled', 'expired');

CREATE TABLE "investor_teams" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "logoKey" TEXT,
  "logoType" TEXT,
  "status" "TeamStatus" NOT NULL DEFAULT 'active',
  "memberVisibility" "TeamVisibility" NOT NULL DEFAULT 'members',
  "memberCount" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedAt" TIMESTAMP(3),
  CONSTRAINT "investor_teams_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "investor_teams_slug_key" ON "investor_teams"("slug");
CREATE INDEX "investor_teams_status_createdAt_idx" ON "investor_teams"("status", "createdAt");

CREATE TABLE "team_members" (
  "userId" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "role" "TeamRole" NOT NULL DEFAULT 'member',
  "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "promotedAt" TIMESTAMP(3),
  CONSTRAINT "team_members_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "team_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "team_members_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "investor_teams"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "team_members_teamId_role_joinedAt_idx" ON "team_members"("teamId", "role", "joinedAt");
-- One leader per team
CREATE UNIQUE INDEX "team_members_one_leader" ON "team_members"("teamId") WHERE "role" = 'leader';

CREATE TABLE "team_join_requests" (
  "id" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "kind" "TeamJoinKind" NOT NULL,
  "status" "TeamJoinStatus" NOT NULL DEFAULT 'pending',
  "createdById" TEXT NOT NULL,
  "decidedById" TEXT,
  "decidedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "team_join_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "team_join_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "team_join_requests_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "investor_teams"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "team_join_requests_teamId_status_createdAt_idx" ON "team_join_requests"("teamId", "status", "createdAt" DESC);
CREATE INDEX "team_join_requests_userId_status_idx" ON "team_join_requests"("userId", "status");
CREATE UNIQUE INDEX "team_join_requests_one_pending" ON "team_join_requests"("teamId", "userId", "kind") WHERE "status" = 'pending';

CREATE TABLE "team_events" (
  "id" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "userId" TEXT,
  "actorId" TEXT,
  "meta" JSONB,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "team_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "team_events_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "investor_teams"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "team_events_teamId_at_idx" ON "team_events"("teamId", "at" DESC);

-- Same as the other tables: only the backend reads these (RLS on, no policy)
ALTER TABLE "investor_teams" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "team_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "team_join_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "team_events" ENABLE ROW LEVEL SECURITY;
