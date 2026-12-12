-- Tron USDT-TRC20 wallets: address only, never a private key. Deposits matched by a request
-- (wallet + exact amount + time window); withdrawals signed by an admin in TronLink, checked on chain.

CREATE TABLE "treasury_wallets" (
  "id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'hot',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "depositsOn" BOOLEAN NOT NULL DEFAULT true,
  "activatesAt" TIMESTAMP(3) NOT NULL,
  "addedById" TEXT NOT NULL,
  "addReason" TEXT,
  "disabledById" TEXT,
  "disabledAt" TIMESTAMP(3),
  "disableReason" TEXT,
  "scanInFromMs" BIGINT,
  "scanOutFromMs" BIGINT,
  "usdtUnits" TEXT,
  "trxSun" TEXT,
  "balanceAt" TIMESTAMP(3),
  "lastTransferAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "treasury_wallets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "treasury_wallets_address_key" ON "treasury_wallets"("address");
CREATE INDEX "treasury_wallets_kind_status_idx" ON "treasury_wallets"("kind", "status");

CREATE TABLE "tron_deposit_requests" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "walletId" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "asset" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "exactCents" BIGINT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "txHash" TEXT,
  "transactionId" TEXT,
  "paidAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tron_deposit_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "tron_deposit_requests_walletId_exactCents_createdAt_idx" ON "tron_deposit_requests"("walletId", "exactCents", "createdAt" DESC);
CREATE INDEX "tron_deposit_requests_userId_status_idx" ON "tron_deposit_requests"("userId", "status");
CREATE INDEX "tron_deposit_requests_status_expiresAt_idx" ON "tron_deposit_requests"("status", "expiresAt");
-- One open request per wallet and exact amount: two investors never share one
CREATE UNIQUE INDEX "tron_deposit_requests_open_wallet_amount_key" ON "tron_deposit_requests"("walletId", "exactCents") WHERE "status" = 'open';
ALTER TABLE "tron_deposit_requests" ADD CONSTRAINT "tron_deposit_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "tron_deposit_requests" ADD CONSTRAINT "tron_deposit_requests_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "treasury_wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "treasury_transfers" (
  "id" TEXT NOT NULL,
  "walletId" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "txHash" TEXT NOT NULL,
  "fromAddress" TEXT NOT NULL,
  "toAddress" TEXT NOT NULL,
  "units" TEXT NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "blockAt" TIMESTAMP(3) NOT NULL,
  "kind" TEXT NOT NULL,
  "refId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "treasury_transfers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "treasury_transfers_walletId_direction_txHash_fromAddress_toAddress_units_key" ON "treasury_transfers"("walletId", "direction", "txHash", "fromAddress", "toAddress", "units");
CREATE INDEX "treasury_transfers_blockAt_id_idx" ON "treasury_transfers"("blockAt" DESC, "id" DESC);
CREATE INDEX "treasury_transfers_txHash_idx" ON "treasury_transfers"("txHash");
ALTER TABLE "treasury_transfers" ADD CONSTRAINT "treasury_transfers_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "treasury_wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Withdraw signed in TronLink: who is signing, from which wallet, and what the chain said
ALTER TABLE "crypto_withdrawals"
  ADD COLUMN "signingById" TEXT,
  ADD COLUMN "signingAt" TIMESTAMP(3),
  ADD COLUMN "fromAddress" TEXT,
  ADD COLUMN "broadcastAt" TIMESTAMP(3),
  ADD COLUMN "chainNote" TEXT;
-- One on-chain transfer pays one withdrawal
CREATE UNIQUE INDEX "crypto_withdrawals_txHash_key" ON "crypto_withdrawals"("txHash");

-- Wallet page: its own authenticator unlock, 10 minutes
ALTER TABLE "staff_sessions"
  ADD COLUMN "walletUnlockHash" TEXT,
  ADD COLUMN "walletUnlockExpiresAt" TIMESTAMP(3);
