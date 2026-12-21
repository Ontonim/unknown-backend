-- Segment 3 perf (PERF_FIX_PLAN.md #8, #9, #11, #19): admin/staff panel-er khoja ar ledger index

-- ILIKE '%q%' / LIKE-er jonno trigram (Supabase-e extension thake, na thakle banay)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- #8 companyFunding / companiesBehind: company-r ledger row (S3 M4)
CREATE INDEX "platform_ledger_companyId_idx" ON "platform_ledger"("companyId");

-- #9 investor search: username / mobile / email / fullName contains insensitive (S3 M5)
-- #19 legacy admin /users username contains-o eki users_username_idx byabohar kore (S3 L9)
CREATE INDEX "users_username_idx" ON "users" USING GIN ("username" gin_trgm_ops);
CREATE INDEX "users_mobile_idx" ON "users" USING GIN ("mobile" gin_trgm_ops);
CREATE INDEX "users_email_idx" ON "users" USING GIN ("email" gin_trgm_ops);
CREATE INDEX "kyc_checks_fullName_idx" ON "kyc_checks" USING GIN ("fullName" gin_trgm_ops);

-- #9 txHash equals insensitive (Prisma: lower(col) = lower($1)): investor search, deposit lookup (S3 M5)
CREATE INDEX "wallet_transactions_txHash_lower_idx" ON "wallet_transactions"(lower("txHash"));

-- #11 staff refresh reuse check: usedRefresh @> ARRAY[hash] (S3 L1)
CREATE INDEX "staff_sessions_usedRefresh_idx" ON "staff_sessions" USING GIN ("usedRefresh");
