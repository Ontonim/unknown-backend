-- Segment 5 perf (PERF_SEGMENT_5_IMPLEMENT_GUIDE.md M2, M3): Vestora company application duplicate check

-- ILIKE '%q%'-er jonno trigram (0028-e already ache; alada deploy-e-o jate chole)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- M3: contactEmail = $1 AND adminStatus ... (submit, /availability email, waiting_for_company): seq scan -> B-tree
CREATE INDEX "vestora_company_applications_contactEmail_adminStatus_idx"
  ON "vestora_company_applications"("contactEmail", "adminStatus");

-- M2: website ILIKE '%host%' dui table-e: seq scan -> trigram GIN
CREATE INDEX "listed_companies_website_idx" ON "listed_companies" USING GIN ("website" gin_trgm_ops);
CREATE INDEX "vestora_company_applications_website_idx" ON "vestora_company_applications" USING GIN ("website" gin_trgm_ops);
