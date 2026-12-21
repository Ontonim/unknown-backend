-- Segment 6 perf (PERF_SEGMENT_6_REMAINING.md M1-audit, L4)

-- /audit ?action=… ar admin message list (action = 'message.send'): age createdAt index ulta scan kore filter, rare action-e puro log (O(N)) -> O(log N + k)
CREATE INDEX "audit_logs_action_createdAt_id_idx" ON "audit_logs"("action", "createdAt" DESC, "id" DESC);

-- Admin dashboard at-risk list, company detail atRiskCount, settlement clear: shudhu atRisk row index-e, tai chhoto. O(P) -> O(k)
CREATE INDEX "products_atRisk_idx" ON "products"("companyId") WHERE "atRisk";
