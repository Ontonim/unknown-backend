-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('scheduled', 'live', 'paused', 'fully_funded', 'closed', 'completed');

-- CreateEnum
CREATE TYPE "UnitValueType" AS ENUM ('profit_based', 'revenue_based', 'manual');

-- CreateTable
CREATE TABLE "listed_companies" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logoUrl" TEXT,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "category" TEXT NOT NULL,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "foundedYear" INTEGER,
    "employees" INTEGER,
    "about" TEXT NOT NULL DEFAULT '',
    "salesChannels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "valuationCents" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "listed_companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listed_products" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "imageUrl" TEXT,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "plans" TEXT[],
    "investorSharePercent" DOUBLE PRECISION NOT NULL,
    "minInvestmentCents" BIGINT NOT NULL,
    "maxInvestmentCents" BIGINT NOT NULL,
    "forecastMinPercent" DOUBLE PRECISION,
    "forecastMaxPercent" DOUBLE PRECISION,
    "priceCents" BIGINT,
    "marginPercent" DOUBLE PRECISION,
    "stockInMarket" INTEGER,
    "risks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "listed_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 1,
    "status" "CampaignStatus" NOT NULL DEFAULT 'scheduled',
    "targetCapCents" BIGINT NOT NULL,
    "poolCents" BIGINT NOT NULL DEFAULT 0,
    "investorCount" INTEGER NOT NULL DEFAULT 0,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "estimatedPercentAtOpen" DOUBLE PRECISION,
    "actualPercent" DOUBLE PRECISION,
    "raisedAtCloseCents" BIGINT,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_rows" (
    "productId" TEXT NOT NULL,
    "period" TIMESTAMP(3) NOT NULL,
    "interval" TEXT NOT NULL,
    "unitsSold" INTEGER NOT NULL,
    "revenueCents" BIGINT NOT NULL,
    "profitCents" BIGINT NOT NULL,
    "stockInMarket" INTEGER,
    "poolCents" BIGINT NOT NULL,
    "enteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_rows_pkey" PRIMARY KEY ("productId","period")
);

-- CreateTable
CREATE TABLE "unit_value_formulas" (
    "productId" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "type" "UnitValueType" NOT NULL DEFAULT 'profit_based',
    "startUnitValue" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "interval" TEXT NOT NULL DEFAULT '1h',
    "maxChangePercent" DOUBLE PRECISION NOT NULL DEFAULT 2,

    CONSTRAINT "unit_value_formulas_pkey" PRIMARY KEY ("productId","effectiveFrom")
);

-- CreateTable
CREATE TABLE "manual_unit_values" (
    "productId" TEXT NOT NULL,
    "period" TIMESTAMP(3) NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "manual_unit_values_pkey" PRIMARY KEY ("productId","period")
);

-- CreateTable
CREATE TABLE "listing_updates" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "postedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "editedAt" TIMESTAMP(3),
    "hiddenAt" TIMESTAMP(3),

    CONSTRAINT "listing_updates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listing_questions" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "askedBy" TEXT NOT NULL,
    "askedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answerBody" TEXT,
    "answeredAt" TIMESTAMP(3),
    "answerEditedAt" TIMESTAMP(3),
    "hiddenAt" TIMESTAMP(3),

    CONSTRAINT "listing_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listed_documents" (
    "id" TEXT NOT NULL,
    "productId" TEXT,
    "companyId" TEXT,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "listed_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "watchlist_items" (
    "userId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "watchlist_items_pkey" PRIMARY KEY ("userId","productId")
);

-- CreateIndex
CREATE UNIQUE INDEX "listed_companies_slug_key" ON "listed_companies"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "listed_products_slug_key" ON "listed_products"("slug");

-- CreateIndex
CREATE INDEX "listed_products_companyId_idx" ON "listed_products"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_productId_round_key" ON "campaigns"("productId", "round");

-- CreateIndex
CREATE INDEX "listing_updates_productId_postedAt_id_idx" ON "listing_updates"("productId", "postedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "listing_questions_productId_askedAt_id_idx" ON "listing_questions"("productId", "askedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "listed_documents_productId_idx" ON "listed_documents"("productId");

-- CreateIndex
CREATE INDEX "listed_documents_companyId_idx" ON "listed_documents"("companyId");

-- CreateIndex
CREATE INDEX "watchlist_items_userId_createdAt_productId_idx" ON "watchlist_items"("userId", "createdAt" DESC, "productId" DESC);

-- AddForeignKey
ALTER TABLE "listed_products" ADD CONSTRAINT "listed_products_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "listed_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_rows" ADD CONSTRAINT "sales_rows_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_value_formulas" ADD CONSTRAINT "unit_value_formulas_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manual_unit_values" ADD CONSTRAINT "manual_unit_values_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_updates" ADD CONSTRAINT "listing_updates_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_questions" ADD CONSTRAINT "listing_questions_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_questions" ADD CONSTRAINT "listing_questions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listed_documents" ADD CONSTRAINT "listed_documents_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listed_documents" ADD CONSTRAINT "listed_documents_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "listed_companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "watchlist_items" ADD CONSTRAINT "watchlist_items_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "watchlist_items" ADD CONSTRAINT "watchlist_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "listed_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

