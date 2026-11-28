-- CreateEnum
CREATE TYPE "VAccountType" AS ENUM ('individual', 'institutional', 'company');

-- CreateEnum
CREATE TYPE "VKycStatus" AS ENUM ('not_started', 'pending', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "VSector" AS ENUM ('agriculture', 'education', 'energy', 'healthcare', 'logistics', 'manufacturing', 'technology', 'other');

-- CreateEnum
CREATE TYPE "VRisk" AS ENUM ('moderate', 'elevated', 'high');

-- CreateEnum
CREATE TYPE "VOpportunityStatus" AS ENUM ('open', 'funded', 'closed');

-- CreateEnum
CREATE TYPE "VInstrument" AS ENUM ('revenue_share_note', 'equity', 'asset_backed_note', 'project_bond', 'convertible_note', 'profit_share');

-- CreateEnum
CREATE TYPE "VDiligenceStage" AS ENUM ('document_verification', 'business_kyb', 'financial_review', 'legal_governance', 'investment_committee');

-- CreateEnum
CREATE TYPE "VCheckResult" AS ENUM ('pending', 'passed', 'failed');

-- CreateEnum
CREATE TYPE "VEventType" AS ENUM ('milestone', 'update');

-- CreateEnum
CREATE TYPE "VCommitmentStatus" AS ENUM ('awaiting_payment', 'in_escrow', 'invested', 'refunded');

-- CreateEnum
CREATE TYPE "VHoldingStatus" AS ENUM ('paying', 'on_track', 'report_due');

-- CreateEnum
CREATE TYPE "VPayoutStatus" AS ENUM ('pending', 'paid', 'failed');

-- CreateEnum
CREATE TYPE "VApplicationStatus" AS ENUM ('received', 'in_review', 'approved', 'declined', 'live', 'funded');

-- CreateEnum
CREATE TYPE "VTrackerStage" AS ENUM ('application', 'documents', 'diligence', 'committee', 'live_round', 'funds_released');

-- CreateEnum
CREATE TYPE "VCompanyDocType" AS ENUM ('certificate_of_incorporation', 'articles_of_association', 'business_licence', 'audited_accounts', 'bank_statements', 'cap_table', 'business_plan');

-- CreateEnum
CREATE TYPE "VCompanyDocStatus" AS ENUM ('missing', 'submitted', 'accepted', 'needs_changes');

-- CreateEnum
CREATE TYPE "VTokenPurpose" AS ENUM ('password_reset', 'email_verify');

-- CreateEnum
CREATE TYPE "VReportStatus" AS ENUM ('submitted', 'approved', 'changes_requested');

-- CreateEnum
CREATE TYPE "VPaymentDueStatus" AS ENUM ('due', 'paid', 'overdue');

-- CreateTable
CREATE TABLE "vestora_users" (
    "id" TEXT NOT NULL,
    "accountType" "VAccountType" NOT NULL,
    "fullName" TEXT NOT NULL,
    "entityName" TEXT,
    "email" TEXT NOT NULL,
    "emailVerifiedAt" TIMESTAMP(3),
    "phone" TEXT NOT NULL,
    "phoneVerifiedAt" TIMESTAMP(3),
    "country" TEXT NOT NULL,
    "city" TEXT,
    "passwordHash" TEXT NOT NULL,
    "kycStatus" "VKycStatus" NOT NULL DEFAULT 'not_started',
    "companyId" TEXT,
    "riskAcceptedAt" TIMESTAMP(3),
    "termsAcceptedAt" TIMESTAMP(3) NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vestora_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_registrations" (
    "id" TEXT NOT NULL,
    "accountType" "VAccountType" NOT NULL,
    "fullName" TEXT NOT NULL,
    "entityName" TEXT,
    "country" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "riskAcceptedAt" TIMESTAMP(3),
    "termsAcceptedAt" TIMESTAMP(3) NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "invitationId" TEXT,
    "codeHash" TEXT NOT NULL,
    "codeSentAt" TIMESTAMP(3) NOT NULL,
    "codeExpiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_otp_sends" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_otp_sends_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_sessions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "remember" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_login_attempts" (
    "email" TEXT NOT NULL,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_login_attempts_pkey" PRIMARY KEY ("email")
);

-- CreateTable
CREATE TABLE "vestora_auth_tokens" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "purpose" "VTokenPurpose" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_auth_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_counters" (
    "key" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "vestora_counters_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "vestora_opportunities" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "initials" TEXT NOT NULL,
    "logoUrl" TEXT,
    "sector" "VSector" NOT NULL,
    "city" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "instrument" "VInstrument" NOT NULL,
    "minReturnPercent" DOUBLE PRECISION NOT NULL,
    "maxReturnPercent" DOUBLE PRECISION NOT NULL,
    "termMonths" INTEGER NOT NULL,
    "minInvestmentCents" BIGINT NOT NULL,
    "targetRaiseCents" BIGINT NOT NULL,
    "risk" "VRisk" NOT NULL,
    "status" "VOpportunityStatus" NOT NULL DEFAULT 'open',
    "opensAt" TIMESTAMP(3) NOT NULL,
    "closesAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "founded" INTEGER NOT NULL,
    "employees" INTEGER NOT NULL,
    "overview" TEXT NOT NULL,
    "highlights" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "risks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "useOfFunds" JSONB NOT NULL,
    "financials" JSONB NOT NULL,
    "fundsArriveAs" TEXT NOT NULL DEFAULT 'One transfer at close',
    "firstReportDue" DATE,
    "fundsReleasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vestora_opportunities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_quarterly_revenue" (
    "id" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "revenueCents" BIGINT NOT NULL,
    "audited" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "vestora_quarterly_revenue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_diligence_checks" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT,
    "opportunityId" TEXT,
    "stage" "VDiligenceStage" NOT NULL,
    "result" "VCheckResult" NOT NULL DEFAULT 'pending',
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_diligence_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_documents" (
    "id" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_opportunity_events" (
    "id" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "type" "VEventType" NOT NULL,
    "text" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_opportunity_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_commitments" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "status" "VCommitmentStatus" NOT NULL DEFAULT 'awaiting_payment',
    "paymentReference" TEXT NOT NULL,
    "investorCity" TEXT,
    "committedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fundedAt" TIMESTAMP(3),
    "investedAt" TIMESTAMP(3),
    "refundedAt" TIMESTAMP(3),
    "holdingStatus" "VHoldingStatus",
    "payCurrency" TEXT,
    "payAmountMinor" BIGINT,
    "fxRate" DECIMAL(18,8),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vestora_commitments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_payouts" (
    "id" TEXT NOT NULL,
    "commitmentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "principalCents" BIGINT NOT NULL,
    "profitCents" BIGINT NOT NULL,
    "feeCents" BIGINT NOT NULL,
    "netCents" BIGINT NOT NULL,
    "status" "VPayoutStatus" NOT NULL DEFAULT 'pending',
    "bankReference" TEXT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_bank_accounts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "accountNumberEnc" TEXT NOT NULL,
    "branch" TEXT,
    "routingCode" TEXT,
    "country" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vestora_bank_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_kyc_sessions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerRef" TEXT,
    "hostedUrl" TEXT,
    "status" "VKycStatus" NOT NULL DEFAULT 'pending',
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vestora_kyc_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_statements" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_companies" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "registrationNumber" TEXT NOT NULL,
    "website" TEXT,
    "sector" "VSector" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_company_applications" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "status" "VApplicationStatus" NOT NULL DEFAULT 'received',
    "companyName" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "registrationNumber" TEXT NOT NULL,
    "website" TEXT,
    "sector" "VSector" NOT NULL,
    "annualRevenueBand" TEXT NOT NULL,
    "raiseBand" TEXT NOT NULL,
    "contactFullName" TEXT NOT NULL,
    "contactJobTitle" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "termsAcceptedAt" TIMESTAMP(3) NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "companyId" TEXT,
    "opportunityId" TEXT,
    "currentStage" "VTrackerStage" NOT NULL DEFAULT 'documents',
    "stageNotes" JSONB,
    "analystName" TEXT,
    "analystEmail" TEXT,
    "declineStage" TEXT,
    "declineReason" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vestora_company_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_invitations" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_company_documents" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "type" "VCompanyDocType" NOT NULL,
    "status" "VCompanyDocStatus" NOT NULL DEFAULT 'submitted',
    "storageKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "reviewedAt" TIMESTAMP(3),

    CONSTRAINT "vestora_company_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_company_reports" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "revenueCents" BIGINT NOT NULL,
    "cashCents" BIGINT NOT NULL,
    "useOfFunds" JSONB NOT NULL,
    "notes" TEXT,
    "status" "VReportStatus" NOT NULL DEFAULT 'submitted',
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_company_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_payments_due" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dueDate" DATE NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "status" "VPaymentDueStatus" NOT NULL DEFAULT 'due',
    "paidAmountCents" BIGINT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_payments_due_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vestora_stats_snapshots" (
    "asOf" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vestora_stats_snapshots_pkey" PRIMARY KEY ("asOf")
);

-- CreateIndex
CREATE UNIQUE INDEX "vestora_users_email_key" ON "vestora_users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_users_phone_key" ON "vestora_users"("phone");

-- CreateIndex
CREATE INDEX "vestora_users_accountType_kycStatus_idx" ON "vestora_users"("accountType", "kycStatus");

-- CreateIndex
CREATE INDEX "vestora_users_companyId_idx" ON "vestora_users"("companyId");

-- CreateIndex
CREATE INDEX "vestora_registrations_email_idx" ON "vestora_registrations"("email");

-- CreateIndex
CREATE INDEX "vestora_registrations_phone_idx" ON "vestora_registrations"("phone");

-- CreateIndex
CREATE INDEX "vestora_registrations_invitationId_idx" ON "vestora_registrations"("invitationId");

-- CreateIndex
CREATE INDEX "vestora_otp_sends_phone_sentAt_idx" ON "vestora_otp_sends"("phone", "sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_sessions_tokenHash_key" ON "vestora_sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "vestora_sessions_userId_idx" ON "vestora_sessions"("userId");

-- CreateIndex
CREATE INDEX "vestora_sessions_expiresAt_idx" ON "vestora_sessions"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_auth_tokens_tokenHash_key" ON "vestora_auth_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "vestora_auth_tokens_userId_purpose_idx" ON "vestora_auth_tokens"("userId", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_opportunities_slug_key" ON "vestora_opportunities"("slug");

-- CreateIndex
CREATE INDEX "vestora_opportunities_publishedAt_idx" ON "vestora_opportunities"("publishedAt");

-- CreateIndex
CREATE INDEX "vestora_opportunities_status_closesAt_idx" ON "vestora_opportunities"("status", "closesAt");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_quarterly_revenue_opportunityId_period_key" ON "vestora_quarterly_revenue"("opportunityId", "period");

-- CreateIndex
CREATE INDEX "vestora_diligence_checks_stage_completedAt_idx" ON "vestora_diligence_checks"("stage", "completedAt");

-- CreateIndex
CREATE INDEX "vestora_diligence_checks_opportunityId_idx" ON "vestora_diligence_checks"("opportunityId");

-- CreateIndex
CREATE INDEX "vestora_diligence_checks_applicationId_idx" ON "vestora_diligence_checks"("applicationId");

-- CreateIndex
CREATE INDEX "vestora_documents_opportunityId_sortOrder_idx" ON "vestora_documents"("opportunityId", "sortOrder");

-- CreateIndex
CREATE INDEX "vestora_opportunity_events_at_idx" ON "vestora_opportunity_events"("at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "vestora_commitments_eventId_key" ON "vestora_commitments"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_commitments_paymentReference_key" ON "vestora_commitments"("paymentReference");

-- CreateIndex
CREATE INDEX "vestora_commitments_opportunityId_status_idx" ON "vestora_commitments"("opportunityId", "status");

-- CreateIndex
CREATE INDEX "vestora_commitments_status_fundedAt_idx" ON "vestora_commitments"("status", "fundedAt" DESC);

-- CreateIndex
CREATE INDEX "vestora_commitments_userId_createdAt_idx" ON "vestora_commitments"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "vestora_payouts_userId_createdAt_idx" ON "vestora_payouts"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "vestora_payouts_commitmentId_idx" ON "vestora_payouts"("commitmentId");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_bank_accounts_userId_key" ON "vestora_bank_accounts"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_kyc_sessions_providerRef_key" ON "vestora_kyc_sessions"("providerRef");

-- CreateIndex
CREATE INDEX "vestora_kyc_sessions_userId_idx" ON "vestora_kyc_sessions"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_statements_userId_year_key" ON "vestora_statements"("userId", "year");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_companies_country_registrationNumber_key" ON "vestora_companies"("country", "registrationNumber");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_company_applications_reference_key" ON "vestora_company_applications"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_company_applications_opportunityId_key" ON "vestora_company_applications"("opportunityId");

-- CreateIndex
CREATE INDEX "vestora_company_applications_country_registrationNumber_cre_idx" ON "vestora_company_applications"("country", "registrationNumber", "createdAt");

-- CreateIndex
CREATE INDEX "vestora_company_applications_companyId_createdAt_idx" ON "vestora_company_applications"("companyId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "vestora_company_applications_status_decidedAt_idx" ON "vestora_company_applications"("status", "decidedAt");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_invitations_tokenHash_key" ON "vestora_invitations"("tokenHash");

-- CreateIndex
CREATE INDEX "vestora_invitations_applicationId_idx" ON "vestora_invitations"("applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "vestora_company_documents_companyId_type_key" ON "vestora_company_documents"("companyId", "type");

-- CreateIndex
CREATE INDEX "vestora_company_reports_companyId_createdAt_idx" ON "vestora_company_reports"("companyId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "vestora_company_reports_opportunityId_period_key" ON "vestora_company_reports"("opportunityId", "period");

-- CreateIndex
CREATE INDEX "vestora_payments_due_companyId_dueDate_idx" ON "vestora_payments_due"("companyId", "dueDate");

-- AddForeignKey
ALTER TABLE "vestora_users" ADD CONSTRAINT "vestora_users_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "vestora_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_registrations" ADD CONSTRAINT "vestora_registrations_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "vestora_invitations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_sessions" ADD CONSTRAINT "vestora_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "vestora_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_auth_tokens" ADD CONSTRAINT "vestora_auth_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "vestora_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_quarterly_revenue" ADD CONSTRAINT "vestora_quarterly_revenue_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "vestora_opportunities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_diligence_checks" ADD CONSTRAINT "vestora_diligence_checks_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "vestora_company_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_diligence_checks" ADD CONSTRAINT "vestora_diligence_checks_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "vestora_opportunities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_documents" ADD CONSTRAINT "vestora_documents_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "vestora_opportunities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_opportunity_events" ADD CONSTRAINT "vestora_opportunity_events_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "vestora_opportunities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_commitments" ADD CONSTRAINT "vestora_commitments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "vestora_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_commitments" ADD CONSTRAINT "vestora_commitments_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "vestora_opportunities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_payouts" ADD CONSTRAINT "vestora_payouts_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "vestora_commitments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_payouts" ADD CONSTRAINT "vestora_payouts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "vestora_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_bank_accounts" ADD CONSTRAINT "vestora_bank_accounts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "vestora_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_kyc_sessions" ADD CONSTRAINT "vestora_kyc_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "vestora_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_statements" ADD CONSTRAINT "vestora_statements_userId_fkey" FOREIGN KEY ("userId") REFERENCES "vestora_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_company_applications" ADD CONSTRAINT "vestora_company_applications_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "vestora_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_company_applications" ADD CONSTRAINT "vestora_company_applications_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "vestora_opportunities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_invitations" ADD CONSTRAINT "vestora_invitations_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "vestora_company_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_company_documents" ADD CONSTRAINT "vestora_company_documents_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "vestora_companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_company_reports" ADD CONSTRAINT "vestora_company_reports_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "vestora_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_company_reports" ADD CONSTRAINT "vestora_company_reports_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "vestora_opportunities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_payments_due" ADD CONSTRAINT "vestora_payments_due_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "vestora_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vestora_payments_due" ADD CONSTRAINT "vestora_payments_due_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "vestora_opportunities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

