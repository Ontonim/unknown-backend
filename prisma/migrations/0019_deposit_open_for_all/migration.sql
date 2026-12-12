-- 0019: ek-i address + poriman ek-i shomoye onek investor pete pare (aage ekjon-i). Mile gele jodi onno keu-o
-- ek-i address + poriman + shomoy-e khola thake, taka nije jom hoy na: admin "Needs review"-e dekhe.

DROP INDEX IF EXISTS "tron_deposit_requests_open_wallet_amount_key";

ALTER TABLE "tron_deposit_requests"
  -- Browser-er gopon maner SHA-256 (Submit-e asol man dite hoy). Purono row-e null: check bad
  ADD COLUMN "clientProofHash" TEXT,
  -- 8-12 okkhorer reference (investor admin-ke bole; admin khuje pay). Purono row-e null
  ADD COLUMN "refCode" TEXT;

CREATE UNIQUE INDEX "tron_deposit_requests_refCode_key" ON "tron_deposit_requests"("refCode");
