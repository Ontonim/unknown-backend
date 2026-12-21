-- Segment 1 perf (PERF_FIX_PLAN.md): background job-er query-te index, ar chain watcher-er dekha withdrawal

-- Watcher chain-e safol dekhle bose; leavingCents protibar RPC na kore etai dekhe (S4 M3, S3 M3)
ALTER TABLE "crypto_withdrawals" ADD COLUMN "chainSeenAt" TIMESTAMP(3);

-- Chain deposit: reserve top-up khoja `reference` diye (S4 M2)
CREATE INDEX "platform_ledger_reference_idx" ON "platform_ledger"("reference");

-- Team tick: ekhono na gona, team-er investment (S4 H3). Shudhu baki row gulo index-e, tai chhoto
CREATE INDEX "listed_investments_team_due_idx" ON "listed_investments"("cancellableUntil") WHERE "teamCountedAt" IS NULL AND "teamId" IS NOT NULL;

-- Vestora cleanup (ghonta-y ekbar deleteMany) (S4 L4)
CREATE INDEX "vestora_registrations_createdAt_idx" ON "vestora_registrations"("createdAt");
CREATE INDEX "vestora_login_attempts_updatedAt_idx" ON "vestora_login_attempts"("updatedAt");
