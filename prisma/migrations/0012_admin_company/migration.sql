-- DropForeignKey
ALTER TABLE "idempotency_keys" DROP CONSTRAINT "idempotency_keys_userId_fkey";

-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "actorKind" TEXT,
ADD COLUMN     "actorName" TEXT,
ADD COLUMN     "changes" JSONB,
ADD COLUMN     "companyId" TEXT,
ADD COLUMN     "device" TEXT,
ADD COLUMN     "entityLabel" TEXT,
ADD COLUMN     "onBehalfOf" JSONB,
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "requestId" TEXT;

-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "pauseReason" TEXT,
ADD COLUMN     "pausedAt" TIMESTAMP(3),
ADD COLUMN     "pausedBy" JSONB;

-- AlterTable
ALTER TABLE "listed_companies" ADD COLUMN     "applicationId" TEXT,
ADD COLUMN     "logoFileId" TEXT,
ADD COLUMN     "registrationNumber" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'active',
ADD COLUMN     "suspendedAt" TIMESTAMP(3),
ADD COLUMN     "suspensionReason" TEXT,
ADD COLUMN     "website" TEXT;

-- AlterTable
ALTER TABLE "listed_documents" ADD COLUMN     "fileId" TEXT;

-- AlterTable
ALTER TABLE "listed_products" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "dataLateMailedAt" TIMESTAMP(3),
ADD COLUMN     "imageFileId" TEXT,
ADD COLUMN     "proposed" JSONB,
ADD COLUMN     "reviewComments" JSONB,
ADD COLUMN     "reviewStatus" TEXT NOT NULL DEFAULT 'draft',
ADD COLUMN     "riskIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "submittedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "listing_questions" ADD COLUMN     "answerBy" JSONB,
ADD COLUMN     "answerHiddenAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "listing_updates" ADD COLUMN     "author" JSONB;

-- AlterTable
ALTER TABLE "sales_rows" ADD COLUMN     "enteredBy" JSONB,
ADD COLUMN     "releasedBy" JSONB;

-- AlterTable
ALTER TABLE "unit_value_formulas" ADD COLUMN     "reason" TEXT,
ADD COLUMN     "setBy" JSONB;

-- AlterTable
ALTER TABLE "vestora_company_applications" ADD COLUMN     "adminDecidedAt" TIMESTAMP(3),
ADD COLUMN     "adminStatus" TEXT NOT NULL DEFAULT 'received',
ADD COLUMN     "decidedBy" JSONB,
ADD COLUMN     "duplicateOfId" TEXT,
ADD COLUMN     "infoRequest" JSONB,
ADD COLUMN     "listedCompanyId" TEXT,
ADD COLUMN     "rejectionReason" TEXT;

-- CreateTable
CREATE TABLE "staff_users" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'invited',
    "companyId" TEXT,
    "companyRole" TEXT,
    "passwordHash" TEXT,
    "totpSecret" TEXT,
    "lastSignInAt" TIMESTAMP(3),
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_sessions" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "portal" TEXT NOT NULL,
    "accessHash" TEXT NOT NULL,
    "accessExpiresAt" TIMESTAMP(3) NOT NULL,
    "refreshHash" TEXT NOT NULL,
    "usedRefresh" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "stepUpHash" TEXT,
    "stepUpExpiresAt" TIMESTAMP(3),
    "userAgent" TEXT,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "staff_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_tokens" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "invitedBy" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_challenges" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_login_attempts" (
    "email" TEXT NOT NULL,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),

    CONSTRAINT "staff_login_attempts_pkey" PRIMARY KEY ("email")
);

-- CreateTable
CREATE TABLE "stored_files" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "contentType" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stored_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_requests" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "productId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "changes" JSONB NOT NULL,
    "current" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "requestedBy" JSONB NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" JSONB,
    "decidedAt" TIMESTAMP(3),
    "decisionReason" TEXT,
    "settlement" JSONB,
    "remindedAt" TIMESTAMP(3),

    CONSTRAINT "change_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_imports" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "rows" JSONB NOT NULL,
    "summary" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "committedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candle_overrides" (
    "productId" TEXT NOT NULL,
    "t" TIMESTAMP(3) NOT NULL,
    "o" DOUBLE PRECISION NOT NULL,
    "h" DOUBLE PRECISION NOT NULL,
    "l" DOUBLE PRECISION NOT NULL,
    "c" DOUBLE PRECISION NOT NULL,
    "editedBy" JSONB NOT NULL,
    "editedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candle_overrides_pkey" PRIMARY KEY ("productId","t")
);

-- CreateIndex
CREATE UNIQUE INDEX "staff_users_email_key" ON "staff_users"("email");

-- CreateIndex
CREATE INDEX "staff_users_companyId_idx" ON "staff_users"("companyId");

-- CreateIndex
CREATE INDEX "staff_users_kind_status_idx" ON "staff_users"("kind", "status");

-- CreateIndex
CREATE UNIQUE INDEX "staff_sessions_accessHash_key" ON "staff_sessions"("accessHash");

-- CreateIndex
CREATE UNIQUE INDEX "staff_sessions_refreshHash_key" ON "staff_sessions"("refreshHash");

-- CreateIndex
CREATE INDEX "staff_sessions_staffId_revokedAt_idx" ON "staff_sessions"("staffId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "staff_tokens_tokenHash_key" ON "staff_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "staff_tokens_staffId_purpose_idx" ON "staff_tokens"("staffId", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "staff_challenges_tokenHash_key" ON "staff_challenges"("tokenHash");

-- CreateIndex
CREATE INDEX "stored_files_companyId_idx" ON "stored_files"("companyId");

-- CreateIndex
CREATE INDEX "change_requests_status_requestedAt_idx" ON "change_requests"("status", "requestedAt");

-- CreateIndex
CREATE INDEX "change_requests_companyId_requestedAt_idx" ON "change_requests"("companyId", "requestedAt");

-- CreateIndex
CREATE INDEX "change_requests_productId_type_status_idx" ON "change_requests"("productId", "type", "status");

-- CreateIndex
CREATE INDEX "audit_logs_companyId_createdAt_idx" ON "audit_logs"("companyId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "staff_sessions" ADD CONSTRAINT "staff_sessions_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_tokens" ADD CONSTRAINT "staff_tokens_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_challenges" ADD CONSTRAINT "staff_challenges_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candle_overrides" ADD CONSTRAINT "candle_overrides_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Age thekei publish kora product "approved"
UPDATE "listed_products" SET "reviewStatus" = 'approved', "approvedAt" = "publishedAt" WHERE "publishedAt" IS NOT NULL;
