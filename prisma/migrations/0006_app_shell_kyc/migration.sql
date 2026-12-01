-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('active', 'frozen');

-- CreateEnum
CREATE TYPE "KycDocumentType" AS ENUM ('passport', 'national_id', 'driving_licence');

-- CreateEnum
CREATE TYPE "KycStep" AS ENUM ('personal', 'address', 'document', 'selfie');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "accountStatus" "AccountStatus" NOT NULL DEFAULT 'active';

-- CreateTable
CREATE TABLE "investor_wallets" (
    "userId" TEXT NOT NULL,
    "availableCents" BIGINT NOT NULL DEFAULT 0,
    "lockedLowRiskCents" BIGINT NOT NULL DEFAULT 0,
    "inHighRiskCents" BIGINT NOT NULL DEFAULT 0,
    "pendingCents" BIGINT NOT NULL DEFAULT 0,
    "unwithdrawnProfitCents" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "investor_wallets_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "linkKind" TEXT NOT NULL DEFAULT 'none',
    "linkId" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kyc_checks" (
    "userId" TEXT NOT NULL,
    "fullName" TEXT,
    "dateOfBirth" DATE,
    "nationality" TEXT,
    "line1" TEXT,
    "line2" TEXT,
    "city" TEXT,
    "postcode" TEXT,
    "country" TEXT,
    "documentType" "KycDocumentType",
    "documentFrontKey" TEXT,
    "documentBackKey" TEXT,
    "documentUploadedAt" TIMESTAMP(3),
    "selfieKey" TEXT,
    "selfieUploadedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "redoStep" "KycStep",
    "returnProductSlug" TEXT,
    "submittedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "kyc_checks_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "notifications_userId_readAt_idx" ON "notifications"("userId", "readAt");

-- CreateIndex
CREATE INDEX "notifications_userId_createdAt_id_idx" ON "notifications"("userId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "kyc_checks_submittedAt_userId_idx" ON "kyc_checks"("submittedAt", "userId");

-- AddForeignKey
ALTER TABLE "investor_wallets" ADD CONSTRAINT "investor_wallets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_checks" ADD CONSTRAINT "kyc_checks_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Balance kokhono negative na (Prisma schema-te check constraint lekha jay na)
ALTER TABLE "investor_wallets" ADD CONSTRAINT "investor_wallets_non_negative" CHECK (
    "availableCents" >= 0 AND "lockedLowRiskCents" >= 0 AND "inHighRiskCents" >= 0
    AND "pendingCents" >= 0 AND "unwithdrawnProfitCents" >= 0
);
