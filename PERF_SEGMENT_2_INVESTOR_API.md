# Segment 2 Report — Investor-facing API

> Date: 2026-12-21 · Static code analysis (live measure hoyni, code change hoyni)
> Scope: `browse/`, `invest/` (routes, service, dto, ledger, round, readiness), `investments/`, `investor-wallet/` (admin, cleanup chara), `wallet/`, `deposits/`, `withdrawals/`, `notifications/` (routes, service), `kyc/` (admin chara), `account/`, `profile/`, `public/`, `statements/`, `vestora/` (cleanup chara)
> Segment 1-er infra problem (pool, pgbouncer, long tx, no Redis) ekhaneo prottek request-e prozojjo: [PERF_SEGMENT_1_CORE_INFRA.md](PERF_SEGMENT_1_CORE_INFRA.md)

---

## 🔴 High

### H1. Invest/cancel: campaign row lock ~11 round trip dhore rakhe
- [src/modules/invest/service.ts:214](src/modules/invest/service.ts:214) `lockLatestCampaign` (`SELECT ... FOR UPDATE`) transaction-er **shurute**, tarpor [openInvestment](src/modules/invest/service.ts:127)-e aro ~9 ta sequential query, tarpor COMMIT.
- Invest tx-e mot ≈ **16 RTT** (BEGIN, idempotency insert, user, product, lock, adjustWallet, earlier, teamMember, investment.create, notify, events, campaign.update, walletTx, ledger, idempotency update, COMMIT). Lock thake ≈ **11 RTT**.
- Ek product-e ek shathe N jon invest korle shobai line-e: **O(N × 11 × RTT)**. RTT 30ms hole ek product-e ~3 invest/sec, baki shob pool connection dhore opekkha kore (Segment 1 H2-er sathe mile pool shesh).
- Cancel ([service.ts:291](src/modules/invest/service.ts:291)) ek-i pattern: lock-er por ~8 query.
- `earlier` / `others` check ([service.ts:132](src/modules/invest/service.ts:132), [:299](src/modules/invest/service.ts:299)) `userId + campaignId`-e khoje, kintu index shudhu `(campaignId, status)` → lock-er bhitore campaign-er shob investment scan **O(I_c)**.
- **Fix:**
  1. Campaign-e lock **shesh-e**: age wallet, investment, event, ledger; shesh-e ek conditional UPDATE: `UPDATE campaigns SET "poolCents" = "poolCents" + $amt ... WHERE id = $id AND status IN (...) AND "endsAt" > now AND "poolCents" + $amt <= "targetCapCents" RETURNING *`. 0 row = full/closed → throw (rollback). Lock thake ~1 RTT + COMMIT.
  2. `listedProduct.findFirst` tx-er baire (lock nai, tai bhitore porar labh nai) → tx-e −1 RTT.
  3. Index `@@index([campaignId, userId])` ListedInvestment-e → O(log n). (**Schema change — permission lagbe**)

### H2. Round progress: protita request-e puro campaign-er investment load → O(I_c²)
- [src/modules/invest/routes.ts:221](src/modules/invest/routes.ts:221) → [investmentSteps](src/modules/invest/round.ts:252) → [roundMoney](src/modules/invest/round.ts:145): campaign-er **shob** running investment `findMany` + [accountNet](src/modules/invest/round.ts:115) 2 ta ledger aggregate.
- Ek investor-er page = O(I_c + E_round). Campaign-er shob investor dekhle/poll korle (live refetch) = **O(I_c²)** row.
- `findMany` ar `accountNet` sequential (+1 RTT); `accountNet` 2 ta alada aggregate.
- **Fix:** (a) `roundMoney` result campaign-dhore 10–30s cache (`liveVersion` key) → O(1) amortized. (b) Sum DB-te (`SUM`), JS-e row na ana. (c) `findMany` + `accountNet` `Promise.all`; `accountNet` ek query: `SUM(CASE WHEN "toAccount"=$a THEN amt ELSE -amt END) WHERE "toAccount"=$a OR "fromAccount"=$a`.

### H3. Browse catalog: protি 30s-e shob product + shob sales row reload, main thread-e series hisab
- [src/modules/browse/catalog.ts:86](src/modules/browse/catalog.ts:86) `load()`: shob published product, `seriesInclude` ([series.ts:6](src/modules/browse/series.ts:6)) diye **shob** `salesRows` (hourly hole 8,760 row/product/bochor), formula, override.
- Tarpor protita product-e [buildSeries](src/lib/unitValue.ts:32) main thread-e: **O(P × F)** (protita period-e shob formula loop, [unitValue.ts:55](src/lib/unitValue.ts:55)).
- Stale-while-revalidate ache ✅, tai beshirbhag request opekkha kore na. Kintu:
  - 50 product × 1 bochor = ~4.4 lakh row protি 30s, ekta pool connection boro query-te atka.
  - Series build-er shomoy **event loop block** → shob request-er p99 protি 30s-e spike.
  - 5 min idle ba `invalidateCatalog()` (id chara) → porer request puro load-er opekkha kore.
- `loadHidden` ([invest/dto.ts:32](src/modules/invest/dto.ts:32)) ek-i bhari load.
- **Fix:** (1) TTL refresh-e shudhu bodlano product reload (`max(enteredAt)` / version dhore; `dirty` set already ache) → O(ΔR). (2) Series DB-te rakho (comment-e "Phase 7" bola ache) ba product-dhore cache kore shudhu notun period extend. (3) `buildSeries` formula lookup two-pointer → O(P + F).

---

## 🟠 Medium

### M1. Deposit webhook: case-insensitive address khoja = full table scan
- [src/modules/investor-wallet/events.ts:48](src/modules/investor-wallet/events.ts:48): `address: { equals, mode: 'insensitive' }` → Postgres `ILIKE`; unique index `(network, asset, address)` kaje lage na → **O(A)** seq scan, tx-er bhitore, protita event-e (ek deposit-e pending + confirmations + confirmed = kayek ta event).
- **Fix:** (a) Expression index `lower(address)` + raw `WHERE lower(address) = lower($1)` → O(log A) (**schema/migration — permission lagbe**). (b) Schema change chara: address jodi save-er shomoy normalize kora thake (TRC20 as-is, EVM lowercase), tahole `network IN (NETWORKS) AND asset IN (ASSETS) AND address IN (e.address, lower(e.address))` → composite index-e 6 ta probe. Save-er format age check korte hobe.

### M2. `/wallet/summary` (GET) write kore, ar per-row transaction loop
- [src/modules/wallet/summary.ts:19](src/modules/wallet/summary.ts:19): `pendingCents > 0` hole [releaseExpired](src/modules/investor-wallet/withdrawals.ts:200) → `findMany`, tarpor **protita** expired withdraw-e alada `$transaction` sequential ([:205](src/modules/investor-wallet/withdrawals.ts:205)) → abar wallet read.
- `pendingCents` review-e thaka withdraw-eo thake (6+ ghonta) → oi shomoy **protita** summary GET-e +1 query.
- K expired = **O(K) tx × ~6 RTT** (N+1 style). `quoteWithdrawal`-eo ek-i.
- **Fix:** Ek tx: `updateManyAndReturn` diye user-er shob expired claim → ek `adjustWallet` (summed delta) + ek ledger `createMany` → O(1) query. GET path theke sorano (scheduler kore), ba shudhu `codeExpiresAt <= now` ache kina dekhe.

### M3. Withdraw request transaction lomba (~14 RTT)
- [src/modules/investor-wallet/withdrawals.ts:136](src/modules/investor-wallet/withdrawals.ts:136): idempotency + quote claim + `price()` (5 read) + `assertCodeAllowance` (2) + adjustWallet + create + ledger + idempotency.
- Comment bole "parallel", kintu **interactive tx-e `Promise.all` ek connection-e sequential** chole.
- `feeWaiverFor(tx)` → `getTeamRules(tx)` tx dile cache bypass kore DB-te jay ([src/lib/settings.ts:45](src/lib/settings.ts:45)).
- **Fix:** Address, networkSetting, fee waiver, settings tx-er **age** (validation). Tx-e shudhu quote claim + `adjustWallet` (`WHERE >=` already atomic) + create + ledger → ~7 RTT.

### M4. Vestora catalog: protি 5s-e shob commitment `GROUP BY`
- [src/modules/vestora/opportunities/catalog.ts:44](src/modules/vestora/opportunities/catalog.ts:44): `SUM/COUNT DISTINCT ... GROUP BY "opportunityId"` **shob** commitment-er upor, cache 5s → **O(M)** protি 5s, commitment barle barbe.
- **Fix:** `vOpportunity`-te `raisedCents`/`investorCount` counter commitment-er tx-e update → O(O); ba TTL baray commitment write-e invalidate.

### M5. Hot GET gula per-user cache chara (live refetch-e chap)
- `/notifications/unread-count`, `/wallet/summary`, `/portfolio/summary`, `/home` — protita live event-e client abar chay (Segment 1 M4).
- [portfolioSummary](src/modules/invest/dto.ts:149): running investment-er **shob column** `findMany` (select nai).
- **Fix:** User + `liveVersion` key-e choto cache; `select` shudhu dorkari field.

---

## 🟡 Low / best practice

| # | Kothay | Issue | Fix |
|---|---|---|---|
| L1 | [src/modules/browse/catalog.ts:237](src/modules/browse/catalog.ts:237) | `patchCampaign` `products.find` O(C) | `catalogIndex().byId` O(1) |
| L2 | [src/modules/vestora/opportunities/routes.ts:110](src/modules/vestora/opportunities/routes.ts:110) | `findPublished` `.find` O(O) | slug Map O(1) |
| L3 | [src/modules/investor-wallet/addresses.ts:61](src/modules/investor-wallet/addresses.ts:61), [src/modules/teams/benefits.ts:86](src/modules/teams/benefits.ts:86) | Settings tx diye pora → cache bypass, tx lomba | Tx-er age cache theke pore pass |
| L4 | [src/modules/statements/pdf.ts:215](src/modules/statements/pdf.ts:215) | `deflateSync` main thread block; purono (bodlay na) statement protibar notun banano | Async `zlib.deflate`; past period PDF cache |
| L5 | [src/modules/investor-wallet/routes.ts:72](src/modules/investor-wallet/routes.ts:72), [:99-110](src/modules/investor-wallet/routes.ts:99) | deposit-options/deposit-address read sequential (4–6 RTT) | `Promise.all`; networkSetting cache |
| L6 | [src/modules/vestora/home/routes.ts:37](src/modules/vestora/home/routes.ts:37) | **Silent `catch`** (CLAUDE.md rule 5) | `logger.warn` |
| L7 | [src/modules/vestora/core/session.ts:68](src/modules/vestora/core/session.ts:68) | /v1 protita request-e session query, cache nai | `/api`-er moto short cache |
| L8 | [src/modules/investor-wallet/withdrawals.ts:270](src/modules/investor-wallet/withdrawals.ts:270) | Confirm-er por row abar pora | `createManyAndReturn` |
| L9 | [src/modules/wallet/service.ts:43](src/modules/wallet/service.ts:43) | Legacy `moveFunds` protibar `ensureWallet` upsert (+1 RTT) | Update 0 row hole tokhon create (`adjustWallet`-er moto) |
| L10 | [src/modules/withdrawals/routes.ts:33](src/modules/withdrawals/routes.ts:33) | `updateMany` + `findUnique` | `updateManyAndReturn` |
| L11 | [src/lib/unitValue.ts:161](src/lib/unitValue.ts:161) | `estimateReturns` puro series filter O(P) | Binary search diye window shuru → O(W log W) |
| L12 | [src/modules/investor-wallet/core.ts:149](src/modules/investor-wallet/core.ts:149) | SMS request path-e await (ekhon console, asol provider-e slow hobe) | Queue / fire-and-forget + log |

---

## Algorithm / Big O

| Kaj | Ekhon method | Ekhon | Recommended | Better |
|---|---|---|---|---|
| Invest lock | Shurute `FOR UPDATE`, ~11 RTT | O(N × 11 × RTT) per campaign | Shesh-e conditional UPDATE | O(N × 1 × RTT) |
| `earlier`/`others` check | `(campaignId, status)` index scan | O(I_c) | `(campaignId, userId)` index | O(log n) |
| Round progress | Request-e shob running row + 2 aggregate | O(I_c) per req, O(I_c²) mot | SQL SUM + campaign cache | O(1) amortized |
| Catalog refresh | Shob product + sales row reload | O(C·R) DB + O(C·P·F) CPU / 30s | Changed-only reload / saved series | O(ΔR) |
| `buildSeries` formula | Protita period-e shob formula loop | O(P·F) | Two-pointer | O(P + F) |
| Deposit owner lookup | `ILIKE` | O(A) seq scan | `lower(address)` index | O(log A) |
| `releaseExpired` | Per-row tx, sequential | O(K) tx | Ek claim + summed delta | O(1) tx |
| Vestora catalog | Shob commitment GROUP BY / 5s | O(M) | Counter column | O(O) |
| Browse list | Memory-te filter + sort | O(C log C) ✅ (C chhoto) | Rakho | – |
| Facets | Map count + sort | O(C + K log K) ✅ | Rakho | – |
| `valueAt` | Binary search | O(log P) ✅ | Rakho | – |
| `productViews` | Batch `in` + Map | O(n) ✅ | Rakho | – |
| Statement | Period row + 2 SUM + Map join | O(H) DB ✅ | Rakho (PDF async) | – |

## N+1 status
- **Asol N+1 nai.** `productViews` batch `in` + Map ✅, statement-e investment `in` + Map ✅, catalog `include` ✅, watchlist ek query ✅.
- **Per-row loop:** `releaseExpired` (M2) — protita expired withdraw-e alada tx, sequential.
- **Query count per request:**

| Request | DB query / RTT |
|---|---|
| GET /api/products | 1 (watchlist), catalog cache |
| GET /api/products/:slug | 2 (parallel) |
| GET /api/companies/:slug | warm 1, cold 1 + 4 parallel |
| GET /api/home | 3 (parallel) |
| GET /api/investments | 1 |
| GET /api/investments/:id/progress | 2 parallel + low_risk-e 1 + 2 = 3 RTT |
| GET /api/portfolio/summary | 2 (parallel) |
| GET /api/wallet/summary | 2; pending > 0 hole +1; K expired hole +K tx +1 |
| POST /api/investments | ~16 RTT (tx), lock ~11 |
| POST /api/investments/:id/cancel | 1 + ~12 RTT (tx) |
| GET /api/wallet/withdrawals/quote | ~4 RTT |
| POST /api/wallet/withdrawals | ~14 RTT (tx) |
| POST /api/wallet/withdrawals/:id/confirm | ~6–7 RTT |
| Webhook deposit | ~8–10 RTT (tx) + seq scan |
| GET /api/notifications/unread-count | 1 |
| Statement PDF | 3 RTT + PDF CPU |
| /v1 auth kora request | +1 (session, cache nai) |

- **Index:** Baki shob ache ✅ (watchlist, notification, wallet transaction, listed investment tab, sales row PK, listing update/question, commitments). **Lagbe (permission chai):** `ListedInvestment(campaignId, userId)`, `deposit_addresses(lower(address))`.

## Fix priority
1. H1 — Invest/cancel lock shesh-e + conditional UPDATE (index-er jonno permission)
2. H3 — Catalog changed-only reload
3. H2 — Round progress cache + SQL SUM
4. M2, M3 — Withdraw path (releaseExpired batch, tx chhoto)
5. M1 — Webhook address index (permission)
6. M4, M5 — Vestora counter, hot GET cache
7. Low gula

**Verify (user chalabe):** fix-er age/pore `npm run perf:api` ar `npm run loadtest:api` (ek product-e onek invest ek shathe); dev-e Prisma query log on kore upore table-er query count mile kina dekhun.
