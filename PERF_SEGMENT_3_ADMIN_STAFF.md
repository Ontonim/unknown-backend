# Segment 3 Report — Admin / Staff / Company panel

Scope: `staff/*`, `admin/`, `products/`, `company/`, `investor-wallet/admin.ts`, `kyc/admin.ts`, `notifications/admin.ts`, `invest/admin.ts`, `investments/admin.ts`, `tron/admin.ts`.
Shudhu code pore analysis. Kono code change hoyni, kono test/script chalano hoyni. Line number grep diye verify kora.

Mul kotha: admin panel-er onek GET **per company / per round / per row** query chalay, ar segulo `Promise.all` diye **ek shathe** pool-e pathay. Pool 15 connection (Segment 1 H1). Tai ekta admin screen khulle pool bhore jay, ar investor-er request queue-te dariye thake. Mane admin panel investor API-keo slow kore.

---

## 🔴 High

### H1. Overview / Treasury / Dashboard: round money N+1, unbounded fan-out

- Kothay:
  - [staff/rounds.ts:152](src/modules/staff/rounds.ts:152) `companyLedgers`: shob company → protita company-r jonno [companyRounds](src/modules/staff/rounds.ts:118) (1 query). Tarpor protita campaign-e `roundMoney` + `roundBalanceCents`.
  - Duto function-i ek-i kaj kore: running investment `findMany` + `accountNet` (2 aggregate). Tai campaign proti **6 query**, jekhane 3 tai jothesto ([invest/round.ts:73](src/modules/invest/round.ts:73), [:145](src/modules/invest/round.ts:145)).
  - [staff/rounds.ts:179](src/modules/staff/rounds.ts:179) `roundExposureCents`: open campaign proti abar 3 query.
  - [staff/treasury.ts:164](src/modules/staff/treasury.ts:164) `companiesBehind`: company proti `companyFunding` (~5 query + companyRounds abar 6R). `mapLimit 3`, cache 30s.
  - [staff/overview.ts:334](src/modules/staff/overview.ts:334) `snapshot`: ~22 ta query ek `Promise.all`-e. Tar shathe [periodOf](src/modules/staff/overview.ts:308) ~20 ta. Duto ek shathe chole ([:448](src/modules/staff/overview.ts:448)).
  - [staff/treasury.ts:33](src/modules/staff/treasury.ts:33) `accountNets`: puro `platform_ledger` duibar scan kore (UNION ALL). **O(L)**, protita snapshot, treasury, ar wallet page-e.
- Cache problem: key-te `liveVersion()` thake ([overview.ts:449](src/modules/staff/overview.ts:449), [treasury.ts:174](src/modules/staff/treasury.ts:174)). Je kono investor write hole version bodlay. Tai busy shomoye cache hit prai 0: dashboard protি 10s-e puro hisab abar kore.
- Hisab (C = company, R = round campaign): ek overview cache miss = **~45 + 12R + 6C query**, beshir bhag ek shathe. 20 company × 3 round (R = 60) = 45 + 720 + 120 = ~885 query (6R `companyLedgers`-e, ar 6R `companiesBehind`-e). Pool 15 hole ~59 dhape chole, ar oi shomoy investor request opekkha kore.
- Onno chhoto jinish:
  - `distinct: ['userId']` diye shob row ane, shudhu `.length` gunte ([overview.ts:128](src/modules/staff/overview.ts:128), [:351](src/modules/staff/overview.ts:351)). **O(I)** data transfer.
- Fix:
  1. Batch round money: 3 ta query-te shob campaign. `listed_investments` `GROUP BY "campaignId"` (`SUM(amount)`, `SUM(profit)`), `platform_ledger` `WHERE account IN (round:...)` `GROUP BY account`, tarpor Map join. **O(R) query → O(1) query.** `roundMoney` ar `roundBalanceCents` ek pass-e.
  2. Cache key theke `liveVersion` bad diye fixed TTL (15–30s), ba version debounce. Admin dashboard-e 15s purono shongkha cholbe.
  3. Account balance table (protita ledger write-e `+=`). Tahole `accountNets` **O(L) → O(A)** (A = account count). Eta schema change, tai **permission lagbe**.
  4. `COUNT(DISTINCT "userId")` use koro.
  5. Fan-out-e limit dao (`mapLimit` 4–5), jate ekta admin page pool-er shob connection na ney.

### H2. Admin withdrawal queue (A87): per row 8 query

- Kothay:
  - [investor-wallet/admin.ts:167](src/modules/investor-wallet/admin.ts:167): `Promise.all(page.data.map(toAdminWithdrawal))`.
  - [toAdminWithdrawal :51](src/modules/investor-wallet/admin.ts:51) row proti 8 query: wallet txn, user, address, deposit sum, invest sum, sent list, 24h sum, staff.
- Effect: 25 row = **2 + 200 query**, ek shathe. Pool 15-e 14 dhape. Ei page khola thaka obosthay investor withdraw/invest slow hoy.
- [approve-batch :300](src/modules/investor-wallet/admin.ts:300): 50 ta id **sequential**. Protita id-e 8 query + find + `assertCanPay` + tx + `dispatch` (chain RPC). Mot ≈ 50 × (~15 RTT + RPC), tai request onek second dhore chole.
- Fix:
  - Page-er shob user ek shathe nao: `groupBy userId IN (...)` diye deposit, invest, 24h sum; ek `findMany` diye user, address, sent; tarpor Map join. **O(n) query → O(1) (~8 query)**.
  - Batch approve: flag gulo ek pass-e ber koro. Dispatch transaction-er baire, `mapLimit` diye.

### H3. Admin/company product list (A39, A34): DB pagination nai, sequential N+1

- Kothay:
  - [staff/products.ts:605](src/modules/staff/products.ts:605) `list()`: **shob** product ane (campaigns + documents soho), tarpor JS-e filter ar slice kore ([:715](src/modules/staff/products.ts:715) → `rows.slice`).
  - [productDtos :63](src/modules/staff/products.ts:63) shob product-er jonno chole. Er moddhe:
    - [roundMoneys :146](src/modules/staff/products.ts:146): `for` loop-e `await roundMoney`, **sequential**. Round product proti 3 RTT.
    - [companyDebts :157](src/modules/staff/products.ts:157): company proti 1 query.
    - `running.find`, `autoRenew.find`, `requests.filter` map-er bhitore, tai **O(P²)**.
- Effect: 100 product (40 round) = 40 × 3 = 120 RTT sequential. 150ms/query hole ~18s. Ar page 25 row hole-o puro kaj hoy.
- Protita product write endpoint `productDto(id)` return kore, tai ek product-er jonno abar ~10 query.
- Fix:
  - `take`/`skip` DB-te dao. `campaignStatus` filter `campaigns: { some: ... }` diye DB-te pathao. **O(P) → O(page)**.
  - Round money H1-er batch function diye.
  - `groupBy` result `Map`-e rakho, tahole **O(P²) → O(P)**.

### H4. Sales write: per-row upsert loop, O(N·F) CPU

- Kothay:
  - [staff/sales-rows.ts:85](src/modules/staff/sales-rows.ts:85) `writeRows`: row proti `tx.salesRow.upsert`, sequential, ek transaction-er bhitore ([:106](src/modules/staff/sales-rows.ts:106)).
  - Import-e `MAX_ROWS = 10_000` ([sales.ts:107](src/modules/staff/sales.ts:107)), commit [sales.ts:245](src/modules/staff/sales.ts:245). Mane 10k RTT ek transaction-e: lock ar connection mintes dhore atka.
  - [:102](src/modules/staff/sales-rows.ts:102) `unusual(row, [...existing.values()])`: protita row-e puro history copy ar filter kore, **O(N·F)**.
  - [poolReader :69](src/modules/staff/sales-rows.ts:69): protita row-e shob investment-er upor `reduce`, **O(N·I)**.
  - Ekta row PUT korleo (company-r hourly sales, [sales.ts:93](src/modules/staff/sales.ts:93)) shob sales row **O(F)** + shob investment **O(I)** + puro series ([:116](src/modules/staff/sales-rows.ts:116)) load hoy.
- Fix:
  - Batch upsert: `INSERT ... SELECT unnest(...) ON CONFLICT DO UPDATE`, 1000 row-er chunk-e. **N RTT → N/1000 RTT**.
  - Unusual check: sorted row-er upor sliding 30-day window (two pointer + running sum). **O(N·F) → O(N + F)**.
  - Pool: investment event sort kore prefix sum + binary search. **O(N·I) → O((N + I) log I)**.
  - Single PUT-e shudhu 30 din-er history ar `poolCents` aggregate nao.

## 🟠 Medium

| # | Kothay | Problem | Fix |
|---|---|---|---|
| M1 | [settings.ts:337](src/modules/staff/settings.ts:337), [settings.ts:426](src/modules/staff/settings.ts:426), [sales.ts:26](src/modules/staff/sales.ts:26) | `salesStatus` product proti 3 query + `getRules`. Admin dashboard-e live product shob parallel (pool flood). **Company dashboard-e `for` loop-e sequential**: L × 3 RTT. Tar shathe `products.find` loop-e | Ek query: `DISTINCT ON ("productId") ... WHERE "productId" IN (...)` + formula/campaign batch, Map join. **O(L) query → O(1)** |
| M2 | [companies.ts:416](src/modules/staff/companies.ts:416) → [:265](src/modules/staff/companies.ts:265) | Company list (A22): row proti 3 query (documents, product count, raised sum). 25 row = 77 query | `groupBy companyId IN (...)` ×2 + documents `IN`, Map. **O(n) → O(1) query** |
| M3 | [tron/admin.ts:241](src/modules/tron/admin.ts:241), [walletFlow.ts:49](src/modules/staff/walletFlow.ts:49) → [chain/payout.ts:61](src/modules/chain/payout.ts:61) | `leavingCents`: protita `sent` withdrawal-e **sequential blockchain RPC** (`a.outcome`). Treasury-wallet GET-e network loop-o sequential. Network N+1, RPC 200ms–1s proti call. Shathe `accountNets` full scan ar filter chara `groupBy` (whole `treasuryTransfer`) | Outcome job DB-te rakhbe (Segment 4), GET shudhu DB pore. Network `Promise.all`. `groupBy`-te `walletId IN` ba counter |
| M4 | [treasury.ts:95](src/modules/staff/treasury.ts:95) | `companyFunding` company-r **shob** `platform_ledger` row ane (`companyId` index **nai**, tai seq scan, **O(L)**), shob sales row **O(F)**, `rows.filter` product proti **O(P·F)**. Eta `companiesBehind`-er bhitore company proti chole | Index `platform_ledger(companyId)` (**permission**). SQL `SUM ... GROUP BY productId, type`. Sales row `groupBy` productId → Map, **O(F)** |
| M5 | [investors.ts:109](src/modules/staff/investors.ts:109), [deposits.ts:101](src/modules/staff/deposits.ts:101) | Investor search: `ILIKE '%q%'` 4 column-e + `walletTxns some txHash equals insensitive` (txHash-e index nai, tai **puro wallet_transactions scan**) + deposit address insensitive. `sort=totalCents` ([:137](src/modules/staff/investors.ts:137)) shob user id + total ane, JS-e sort kore, **O(U log U)** protita page-e, ar `found.find` O(n²) | pg_trgm GIN index (username, email, mobile, fullName), `lower(txHash)` index (**permission**). totalCents: `investor_wallets` JOIN, SQL `ORDER BY ... LIMIT` |
| M6 | [unit-values.ts:68](src/modules/staff/unit-values.ts:68), [:86](src/modules/staff/unit-values.ts:86) | Unit value correction: running investment proti `update` loop, paid investment-e user proti `investorWallet.findUnique`. Shob ek transaction-e, tai lomba lock | `UPDATE ... FROM unnest(...)` ek query. Wallet `findMany userId IN`, Map |
| M7 | [core.ts:230](src/modules/staff/core.ts:230) `offsetOf` (shob staff table: ledger, audit, investors, companies, requests, deposits) | Offset pagination (`skip`), tai purono page **O(offset)**. Protita request-e `count(*)` | Keyset cursor (KYC/withdrawal queue age thekei kore). Count cache ba estimate |
| M8 | [requests.ts:446](src/modules/staff/requests.ts:446), [content.ts:204](src/modules/staff/content.ts:204) | Job path (ei folder-e): pending request proti `findProduct` (campaign + document include), N+1. Data-late check product proti `salesStatus` sequential + mail `await` | `findMany id IN` + Map; M1-er batch salesStatus. Details Segment 4-e |

## 🟡 Low

| # | Kothay | Problem |
|---|---|---|
| L1 | [auth.ts:175](src/modules/staff/auth.ts:175) | Refresh-e `usedRefresh: { has }` array search, index nai, tai `staff_sessions` seq scan (table choto, tai low) |
| L2 | [treasury.ts:71](src/modules/staff/treasury.ts:71) | `entryDtos`-e `staff.find` loop-e, O(E·S). Map lagbe |
| L3 | [treasury.ts:408](src/modules/staff/treasury.ts:408) | Expenses GET protita page-e **shob** expense row ane category sum-er jonno. SQL `GROUP BY meta->>'category'` lagbe (overview age thekei kore) |
| L4 | [staff/investments.ts:37](src/modules/staff/investments.ts:37) | `users.find`, `invested.find`, `products.find` loop-e, O(n²) (n ≤ 100). `loadProduct` product proti puro series |
| L5 | [invest/admin.ts:233](src/modules/invest/admin.ts:233) | Stuck payout list: distinct product proti `loadProduct` **sequential** await. Promise.all/mapLimit lagbe |
| L6 | [sales.ts:284](src/modules/staff/sales.ts:284) | `adminCandles` choto range-er jonno-o puro series + shob paid investment load kore |
| L7 | [rounds.ts:107](src/modules/staff/rounds.ts:107) | Repayment-e `roundOf` (findProduct + lock) duibar chole, ar `roundMoney` abar (6 extra query, transaction-er bhitore) |
| L8 | [products/admin.ts:298](src/modules/products/admin.ts:298), [:399](src/modules/products/admin.ts:399) | Legacy BDT cancel/settle: investment proti update + `moveFunds` (~5 query), ek transaction-e. Onek investment hole 20s timeout. [:442](src/modules/products/admin.ts:442) `.catch(() => false)`, **silent catch** (CLAUDE.md rule 5) |
| L9 | [admin/routes.ts:55](src/modules/admin/routes.ts:55) | Legacy user search `username contains` (trigram nai). Legacy, kom byabohar |
| L10 | [settings.ts:443](src/modules/staff/settings.ts:443) | `products.find` loop-e (company dashboard), O(D·P) |

---

## Big O (main gula)

| Kaj | Ekhon method | Ekhon | Recommended algorithm | Better |
|---|---|---|---|---|
| Company ledgers / exposure | Company → round → per-campaign query | O(C + 6R) query | `GROUP BY campaignId` + `GROUP BY account` + Map join | O(1) query, O(I + L) DB |
| Account balance | Full ledger UNION scan | O(L) per request | Running balance table | O(A) |
| Withdrawal queue | Per row 8 query | O(8n) query | `groupBy userId IN` batch | O(1) query |
| Product list | Shob load + JS slice + sequential roundMoney | O(P) load, O(3R) RTT seq, O(P²) CPU | DB paging + batch + Map | O(page) |
| Sales import | Per-row upsert, history spread | N RTT, O(N·F + N·I) CPU | unnest batch upsert, sliding window, prefix sum | N/1000 RTT, O(N + F + I log I) |
| salesStatus (dashboard) | Per product 3 query | O(3L) | `DISTINCT ON` ek query | O(1) query |
| Company list | Per row 3 query | O(3n) | groupBy batch | O(1) query |
| leavingCents | Per withdrawal RPC, sequential | O(S × RPC) | DB-te state (job) | O(1) DB |
| Investor search | ILIKE + unindexed txHash | O(U + T) scan | trigram GIN + lower index | O(log) / index scan |
| Table paging | OFFSET | O(offset) | Keyset cursor | O(log n) |
| ✅ KYC queue, withdrawal cursor, `investmentRows` batch, `flowSeries` `date_bin` | Keyset / batch / SQL bucket | Bhalo | Rakho | – |

## N+1 analysis

**Asol N+1 ache (ei segment-e shobcheye beshi):**

| Endpoint | Query count (cache miss) | Dhoron |
|---|---|---|
| GET /api/admin/overview | ~45 + 12R + 6C | Nested fan-out (H1) |
| GET /api/admin/treasury | ~13 + (1 + C + 6R) + 3R | Nested (H1) |
| GET /api/admin/dashboard | ~12 + 3L + companiesBehind | Per product (M1) |
| GET /api/admin/products | 1 + 5 + **3R sequential** + C | Loop await (H3) |
| GET /api/admin/withdrawals | 2 + 8n (25 → 202) | Per row (H2) |
| POST /api/admin/withdrawals/approve-batch | ids × ~15 RTT + RPC, sequential | Per id (H2) |
| GET /api/admin/companies | 2 + 3n (25 → 77) | Per row (M2) |
| GET /api/company/dashboard | 5 + **3L sequential** | Loop await (M1) |
| GET /api/company/products | 1 + 5 + 3R seq + C | (H3) |
| POST sales import commit | ~6 + N upsert | Per-row write (H4) |
| GET /api/admin/treasury-wallets | ~14 + RPC × sent withdrawal | Network N+1 (M3) |

**N+1 nai (thik ache):** KYC queue, `investmentRows` (batch `IN` + mapLimit), audit log list, admin investor list (default sort, `include`), legacy admin `/users` (cursor), `flowTotals`/`flowSeries` (ek SQL).

## Index note (sob schema change, **permission lagbe**)

- `platform_ledger(companyId)`: companyFunding (M4)
- `platform_ledger(type, at)`: overview/treasury type filter
- `listed_investments(createdAt)` ar `(status, paidOutAt)`: overview time window (ekhon `createdAt` range-e global index nai)
- `wallet_transactions(type, status, createdAt)`: dashboard `sumToday`, overview
- `wallet_transactions(lower("txHash"))`: investor search, deposit lookup (M5)
- `crypto_withdrawals(state, decidedAt)`: overview approval/ended
- pg_trgm GIN: `users(username, email, mobile)`, `kyc_checks(fullName)`, `listed_products(name)`, `listed_companies(name)`
- (Low) `staff_sessions.usedRefresh` GIN

## Fix priority

1. **H1**: batch round money + cache key. Shob admin money page-e lage, ar pool flood bondho hoy.
2. **H2**: withdrawal queue batch.
3. **H3**: product list DB paging + batch.
4. **H4**: sales batch upsert (company-r hourly write path).
5. M1, M2, M3
6. M4, M5 (index permission niye)
7. M6, M7, M8
8. Low

## Verify (user chalabe)

- Fix-er age ar pore: `npm run perf:api` ar `npm run loadtest:api`, ek shathe admin overview/treasury/withdrawals page khola rekhe. Investor endpoint-er p95 dekho.
- Dev-e Prisma query log (`log: ['query']`) on kore upore table-er query count mile kina dekho.
- Pool wait: `pool_timeout` error ba Prisma metrics (`prisma.$metrics`) dekhe admin page khola obosthay connection wait.
