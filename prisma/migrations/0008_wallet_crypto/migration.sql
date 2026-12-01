-- CreateEnum
CREATE TYPE "WalletTxType" AS ENUM ('deposit', 'withdrawal', 'invest', 'invest_cancel', 'payout', 'transaction_fee', 'withdrawal_fee', 'network_fee', 'adjustment', 'payout_adjustment');

-- CreateEnum
CREATE TYPE "WalletTxStatus" AS ENUM ('pending', 'completed', 'failed', 'reversed');

-- CreateEnum
CREATE TYPE "WithdrawalState" AS ENUM ('awaiting_code', 'expired', 'awaiting_review', 'on_hold', 'approved', 'rejected', 'sent', 'completed', 'failed');

-- CreateTable
CREATE TABLE "wallet_transactions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "WalletTxType" NOT NULL,
    "status" "WalletTxStatus" NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "feeCents" BIGINT NOT NULL DEFAULT 0,
    "reference" TEXT NOT NULL,
    "investmentId" TEXT,
    "withdrawalId" TEXT,
    "asset" TEXT,
    "network" TEXT,
    "address" TEXT,
    "txHash" TEXT,
    "explorerUrl" TEXT,
    "confirmations" INTEGER,
    "confirmationsRequired" INTEGER,
    "chainKey" TEXT,
    "onChainAmount" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "wallet_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "network_settings" (
    "asset" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "depositsOpen" BOOLEAN NOT NULL DEFAULT false,
    "withdrawalsOpen" BOOLEAN NOT NULL DEFAULT false,
    "minDepositCents" BIGINT NOT NULL DEFAULT 2000,
    "minWithdrawalCents" BIGINT NOT NULL DEFAULT 2000,
    "networkFeeCents" BIGINT NOT NULL,
    "confirmationsRequired" INTEGER,
    "typicalMinutes" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "network_settings_pkey" PRIMARY KEY ("asset","network")
);

-- CreateTable
CREATE TABLE "deposit_addresses" (
    "userId" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "memo" TEXT,
    "provider" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deposit_addresses_pkey" PRIMARY KEY ("userId","asset","network")
);

-- CreateTable
CREATE TABLE "withdrawal_addresses" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "codeHash" TEXT,
    "codeExpiresAt" TIMESTAMP(3),
    "codeAttempts" INTEGER NOT NULL DEFAULT 0,
    "confirmedAt" TIMESTAMP(3),
    "readyAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "withdrawal_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "withdrawal_quotes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addressId" TEXT NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "profitPartCents" BIGINT NOT NULL,
    "feeCents" BIGINT NOT NULL,
    "networkFeeCents" BIGINT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "withdrawal_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crypto_withdrawals" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "state" "WithdrawalState" NOT NULL DEFAULT 'awaiting_code',
    "addressId" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "profitPartCents" BIGINT NOT NULL,
    "feeCents" BIGINT NOT NULL,
    "networkFeeCents" BIGINT NOT NULL,
    "reference" TEXT NOT NULL,
    "codeHash" TEXT,
    "codeExpiresAt" TIMESTAMP(3) NOT NULL,
    "codeAttempts" INTEGER NOT NULL DEFAULT 0,
    "providerRef" TEXT,
    "txHash" TEXT,
    "holdNote" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),

    CONSTRAINT "crypto_withdrawals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_events" (
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_events_pkey" PRIMARY KEY ("provider","eventId")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_transactions_chainKey_key" ON "wallet_transactions"("chainKey");

-- CreateIndex
CREATE INDEX "wallet_transactions_userId_createdAt_id_idx" ON "wallet_transactions"("userId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "wallet_transactions_userId_type_createdAt_id_idx" ON "wallet_transactions"("userId", "type", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "wallet_transactions_withdrawalId_idx" ON "wallet_transactions"("withdrawalId");

-- CreateIndex
CREATE UNIQUE INDEX "deposit_addresses_network_asset_address_key" ON "deposit_addresses"("network", "asset", "address");

-- CreateIndex
CREATE INDEX "withdrawal_addresses_userId_deletedAt_idx" ON "withdrawal_addresses"("userId", "deletedAt");

-- CreateIndex
CREATE INDEX "withdrawal_quotes_userId_createdAt_idx" ON "withdrawal_quotes"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "crypto_withdrawals_state_requestedAt_id_idx" ON "crypto_withdrawals"("state", "requestedAt", "id");

-- CreateIndex
CREATE INDEX "crypto_withdrawals_userId_state_idx" ON "crypto_withdrawals"("userId", "state");

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_addresses" ADD CONSTRAINT "deposit_addresses_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawal_addresses" ADD CONSTRAINT "withdrawal_addresses_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawal_quotes" ADD CONSTRAINT "withdrawal_quotes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crypto_withdrawals" ADD CONSTRAINT "crypto_withdrawals_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Shob pair BONDHO: payment provider thik hole admin khulbe (A95). Fee gulo shuru-r andaj, khular age thik koro
INSERT INTO "network_settings" ("asset", "network", "networkFeeCents", "typicalMinutes", "sortOrder") VALUES
    ('USDT', 'TRC20', 100, 3, 1),
    ('USDT', 'ERC20', 500, 10, 2),
    ('USDT', 'BEP20', 50, 3, 3),
    ('USDC', 'TRC20', 100, 3, 4),
    ('USDC', 'ERC20', 500, 10, 5),
    ('USDC', 'BEP20', 50, 3, 6);
