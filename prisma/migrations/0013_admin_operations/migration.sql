-- Admin Phase 5-8
ALTER TYPE "AccountStatus" ADD VALUE IF NOT EXISTS 'closed';

ALTER TABLE "users" ADD COLUMN "email" TEXT, ADD COLUMN "country" TEXT, ADD COLUMN "lastSeenAt" TIMESTAMP(3),
  ADD COLUMN "closedAt" TIMESTAMP(3), ADD COLUMN "frozen" JSONB;
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
ALTER TABLE "withdrawal_addresses" ADD COLUMN "addedBy" TEXT NOT NULL DEFAULT 'investor';
ALTER TABLE "wallet_transactions" ADD COLUMN "matchedBy" JSONB, ADD COLUMN "note" TEXT;
ALTER TABLE "platform_ledger" ADD COLUMN "companyId" TEXT, ADD COLUMN "reference" TEXT, ADD COLUMN "reversesId" TEXT, ADD COLUMN "meta" JSONB;
CREATE UNIQUE INDEX "platform_ledger_reversesId_key" ON "platform_ledger"("reversesId");

CREATE TABLE "investor_notes" ("id" TEXT NOT NULL, "userId" TEXT NOT NULL, "body" TEXT NOT NULL, "by" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "investor_notes_pkey" PRIMARY KEY ("id"));
CREATE INDEX "investor_notes_userId_createdAt_idx" ON "investor_notes"("userId", "createdAt");

CREATE TABLE "act_as_sessions" ("id" TEXT NOT NULL, "userId" TEXT NOT NULL, "staffId" TEXT NOT NULL, "tokenHash" TEXT NOT NULL,
  "tokenExpiresAt" TIMESTAMP(3) NOT NULL, "usedAt" TIMESTAMP(3), "sessionId" TEXT, "endsAt" TIMESTAMP(3), "endedAt" TIMESTAMP(3),
  "codeAttempts" INTEGER NOT NULL DEFAULT 0, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "act_as_sessions_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "act_as_sessions_tokenHash_key" ON "act_as_sessions"("tokenHash");
CREATE UNIQUE INDEX "act_as_sessions_sessionId_key" ON "act_as_sessions"("sessionId");
CREATE INDEX "act_as_sessions_userId_endedAt_idx" ON "act_as_sessions"("userId", "endedAt");

CREATE TABLE "unmatched_deposits" ("id" TEXT NOT NULL, "chainKey" TEXT NOT NULL, "status" TEXT NOT NULL, "asset" TEXT NOT NULL,
  "network" TEXT NOT NULL, "address" TEXT NOT NULL, "txHash" TEXT NOT NULL, "onChainAmount" TEXT NOT NULL, "amountCents" BIGINT NOT NULL,
  "provider" TEXT NOT NULL, "paymentId" TEXT NOT NULL, "matchedTxId" TEXT,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "unmatched_deposits_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "unmatched_deposits_chainKey_key" ON "unmatched_deposits"("chainKey");
CREATE INDEX "unmatched_deposits_txHash_idx" ON "unmatched_deposits"("txHash");

CREATE TABLE "adjustments" ("id" TEXT NOT NULL, "userId" TEXT NOT NULL, "amountCents" BIGINT NOT NULL, "transactionId" TEXT NOT NULL,
  "reason" TEXT NOT NULL, "by" JSONB NOT NULL, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "adjustments_pkey" PRIMARY KEY ("id"));
CREATE INDEX "adjustments_userId_at_idx" ON "adjustments"("userId", "at");

CREATE TABLE "fee_settings" ("id" TEXT NOT NULL, "transactionFeePercent" DOUBLE PRECISION NOT NULL, "withdrawalFeePercent" DOUBLE PRECISION NOT NULL,
  "effectiveFrom" TIMESTAMP(3) NOT NULL, "setBy" JSONB, "reason" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "fee_settings_pkey" PRIMARY KEY ("id"));
CREATE INDEX "fee_settings_effectiveFrom_idx" ON "fee_settings"("effectiveFrom");

-- Supabase: baki table-er motoi, API role-er kache bondho
ALTER TABLE "investor_notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "act_as_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "unmatched_deposits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "adjustments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fee_settings" ENABLE ROW LEVEL SECURITY;

-- Ledger-er shuru (admin docs 09): ledger ar wallet-er ekhonkar parthokko ekta "opening" entry diye
WITH expected AS (
  SELECT 'investor_available' AS account, COALESCE(SUM("availableCents"), 0)::bigint AS cents FROM "investor_wallets"
  UNION ALL SELECT 'investor_pending', COALESCE(SUM("pendingCents"), 0)::bigint FROM "investor_wallets"
  UNION ALL SELECT 'product_pool:' || "productId", SUM("amountCents")::bigint FROM "listed_investments" WHERE status IN ('active', 'calculating') GROUP BY "productId"
  UNION ALL SELECT DISTINCT 'product_pool:' || "productId", 0::bigint FROM "listed_investments" p
    WHERE NOT EXISTS (SELECT 1 FROM "listed_investments" r WHERE r."productId" = p."productId" AND r.status IN ('active', 'calculating'))
), actual AS (
  SELECT account, SUM(cents)::bigint AS cents FROM (
    SELECT "toAccount" AS account, "amountCents" AS cents FROM "platform_ledger"
    UNION ALL SELECT "fromAccount", -"amountCents" FROM "platform_ledger"
  ) m GROUP BY account
)
INSERT INTO "platform_ledger" ("id", "type", "fromAccount", "toAccount", "amountCents", "note")
SELECT gen_random_uuid()::text, 'adjustment',
  CASE WHEN e.cents > COALESCE(a.cents, 0) THEN 'outside' ELSE e.account END,
  CASE WHEN e.cents > COALESCE(a.cents, 0) THEN e.account ELSE 'outside' END,
  ABS(e.cents - COALESCE(a.cents, 0)), 'Opening balance'
FROM expected e LEFT JOIN actual a USING (account)
WHERE e.cents <> COALESCE(a.cents, 0);
