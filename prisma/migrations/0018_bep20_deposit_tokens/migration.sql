-- 0018: BEP20 (BNB Smart Chain) USDT pashe TRC20; deposit = secret token + hubohu poriman + TXID (10 minute);
-- server payout wallet theke nije pathay (key shudhu server env-e, encrypted: ekhane kichu na).

-- Kon chain-er address. Purono shob Tron
ALTER TABLE "treasury_wallets" ADD COLUMN "network" TEXT NOT NULL DEFAULT 'TRC20';
CREATE INDEX "treasury_wallets_network_kind_status_idx" ON "treasury_wallets"("network", "kind", "status");

-- Deposit token: shudhu hash. Investor Submit-e TXID dey; na mille karon
ALTER TABLE "tron_deposit_requests"
  ADD COLUMN "tokenHash" TEXT,
  ADD COLUMN "submittedTxHash" TEXT,
  ADD COLUMN "failCode" TEXT,
  ADD COLUMN "failNote" TEXT,
  ADD COLUMN "checkedAt" TIMESTAMP(3),
  ADD COLUMN "submitTries" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "tron_deposit_requests_walletId_amountCents_expiresAt_idx" ON "tron_deposit_requests"("walletId", "amountCents", "expiresAt" DESC);

-- Na mela deposit: kon investor dabi korechilo (admin dekhe hate melay)
ALTER TABLE "unmatched_deposits"
  ADD COLUMN "claimedByUserId" TEXT,
  ADD COLUMN "claimNote" TEXT;

-- High risk: loss kokhono invest kora takar beshi na (-100% = shob, er niche na). Purono row check hoy na
ALTER TABLE "listed_investments" ADD CONSTRAINT "listed_investments_return_floor" CHECK ("returnPercent" IS NULL OR "returnPercent" >= -100) NOT VALID;
