-- Investor teams, step 3: active members, early access (5+) and withdrawal fee waiver (10+).

ALTER TABLE "investor_teams"
  ADD COLUMN "activeMembers" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "benefitLevel" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "activeCheckedAt" TIMESTAMP(3);

-- The fee a team benefit took off; the ledger keeps it as memoCents
ALTER TABLE "withdrawal_quotes" ADD COLUMN "feeWaivedCents" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "crypto_withdrawals" ADD COLUMN "feeWaivedCents" BIGINT NOT NULL DEFAULT 0;
