-- Segment 2 perf (PERF_FIX_PLAN.md): deposit webhook index ar Vestora catalog counter

-- Deposit webhook: address case-insensitive khoja (S2 M1). events.ts `lower(address) = lower($1)` diye khoje
CREATE INDEX "deposit_addresses_lower_address_idx" ON "deposit_addresses"(lower("address"));

-- Vestora catalog: proti 5s-e shob commitment GROUP BY na kore opportunity-r counter pore (S2 M4)
ALTER TABLE "vestora_opportunities"
  ADD COLUMN "raisedCents" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "investorCount" INTEGER NOT NULL DEFAULT 0;

-- Ek opportunity-r counter abar gona: shudhu or commitment (opportunityId, status index), O(oi opportunity-r commitment)
CREATE FUNCTION "vestora_opportunity_recount"(opp TEXT) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  -- Ek opportunity-r write ek-ek kore. Lock-er por porer statement notun snapshot pay, tai ek shathe asha commitment harabe na.
  -- NO KEY UPDATE: commitment insert-er FK lock (KEY SHARE)-er sathe atke na, tai deadlock nai
  PERFORM 1 FROM "vestora_opportunities" WHERE "id" = opp FOR NO KEY UPDATE;
  UPDATE "vestora_opportunities" o
  SET "raisedCents" = COALESCE(t.raised, 0), "investorCount" = t.investors
  FROM (
    SELECT SUM("amountCents")::bigint AS raised, COUNT(DISTINCT "userId")::int AS investors
    FROM "vestora_commitments"
    WHERE "opportunityId" = opp AND "status" IN ('in_escrow', 'invested')
  ) t
  WHERE o."id" = opp;
END $$;

-- App ekhon commitment lekhe na (seed / porer phase / onno service lekhe), tai counter DB trigger-e: je-i likhuk thik thake
CREATE FUNCTION "vestora_commitments_recount"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM "vestora_opportunity_recount"(OLD."opportunityId");
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW."opportunityId" IS DISTINCT FROM OLD."opportunityId") THEN
    PERFORM "vestora_opportunity_recount"(NEW."opportunityId");
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER "vestora_commitments_recount_write"
  AFTER INSERT OR DELETE ON "vestora_commitments"
  FOR EACH ROW EXECUTE FUNCTION "vestora_commitments_recount"();

-- Update-e shudhu jodi gona-r column bodlay (holdingStatus, fundedAt ityadi bodlale na)
CREATE TRIGGER "vestora_commitments_recount_update"
  AFTER UPDATE ON "vestora_commitments"
  FOR EACH ROW
  WHEN (OLD."status" IS DISTINCT FROM NEW."status"
    OR OLD."amountCents" IS DISTINCT FROM NEW."amountCents"
    OR OLD."userId" IS DISTINCT FROM NEW."userId"
    OR OLD."opportunityId" IS DISTINCT FROM NEW."opportunityId")
  EXECUTE FUNCTION "vestora_commitments_recount"();

-- Ager commitment theke shuru-r value (trigger-er pore, ek-i migration transaction-e)
UPDATE "vestora_opportunities" o
SET "raisedCents" = t.raised, "investorCount" = t.investors
FROM (
  SELECT "opportunityId", SUM("amountCents")::bigint AS raised, COUNT(DISTINCT "userId")::int AS investors
  FROM "vestora_commitments"
  WHERE "status" IN ('in_escrow', 'invested')
  GROUP BY "opportunityId"
) t
WHERE o."id" = t."opportunityId";
