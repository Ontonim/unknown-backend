# Perf fix plan: 76 ta issue, 4 ta fix segment

Review-er 4 ta segment (S1–S4) chilo **area** dhore. Fix-er 4 ta segment **kaj ar file** dhore: je issue gulo ek-i file ba ek-i shomadhan share kore, shegula ek segment-e. Tai ek segment ek chat-e kora jay, ar duita segment ek file-e hat dey na.

- Code: `S4 H2` = `PERF_SEGMENT_4_JOBS_TEAMS_CHAIN.md`-er H2. Details (file:line, Big O, fix) oi file-e.
- **(perm)** = schema, index, config ba env change. CLAUDE.md onujayi age permission lagbe.
- Protita segment-er bhitore High age, tarpor Medium, tarpor Low.
- Mot: 21 + 23 + 20 + 12 = **76**.

## Fix Segment 1: DB config + background jobs + chain (21)

Keno age: commission ekhon kaj-i korche na, ar job gula pool ar campaign lock dokhol kore shob endpoint slow kore.

| # | Issue | Ref | File |
|---|---|---|---|
| 1 ⏳ env (apni) | DB pooler config: port 5432, `pgbouncer=true` bad, `pool_timeout` 10s **(perm)** | S1 H1 | `.env` / `.env.example` |
| 2 ✅ | Team commission livelock: batch 50, user dhore wallet update, `createMany` | S4 H2 | `teams/commission.ts` |
| 3 ✅ | Payout tick: campaign dhore batch settle | S4 H1 | `invest/payout.ts` |
| 4 ✅ | Scheduler alada pool **(perm)** + leader lock + keyset cursor | S1 H3, S4 M7 | `jobs/settlement.ts` |
| 5 ✅ | Team tick: team proti ek tx, `sendToMany`, partial index **(perm)** | S4 H3 | `teams/cycles.ts` |
| 6 ✅ | Chain watcher: wallet scan parallel (`mapLimit`) | S4 M1 | `chain/watcher.ts` |
| 7 ✅ | Chain deposit check: `platform_ledger(reference)` index **(perm)** | S4 M2 | `chain/watcher.ts` |
| 8 ✅ | `leavingCents` RPC loop → `chainOutcome` column **(perm)** | S4 M3, S3 M3 | `chain/payout.ts`, `tron/admin.ts`, `staff/walletFlow.ts` |
| 9 ✅ | Email claim: ek `UPDATE ... SKIP LOCKED RETURNING` | S4 M4 | `notifications/email.ts` |
| 10 ✅ | Leaderboard: tick-e hisab kore cache | S4 M6 | `teams/progress.ts`, `teams/cycles.ts` |
| 11 ✅ | `/api/teams/me`: leader batch `IN` + Map | S4 M8 | `teams/service.ts` |
| 12 ✅ | Unit value correction batch + `settleDifference` loop | S3 M6, S4 L6 | `staff/unit-values.ts`, `invest/settle.ts` |
| 13 ✅ | Lifecycle tick: pending request `findProduct` N+1 | S3 M8, S4 L7 | `staff/requests.ts`, `staff/content.ts` |
| 14 ✅ | `stuck_mailed` row jome, Telegram LIKE scan | S4 L1 | `staff/content.ts`, `telegram/bot.ts` |
| 15 ✅ | Telegram silent catch | S4 L2 | `telegram/bot.ts` |
| 16 ✅ | Daily summary `products.find` loop → Map | S4 L3 | `notifications/company.ts` |
| 17 ✅ | Vestora cleanup index **(perm)** | S4 L4 | `vestora/cleanup.ts` |

## Fix Segment 2: Investor API + lomba transaction (23)

Keno: investor-er nijer request-e query kom, kintu transaction lomba ar campaign lock beshikkhon dhora.

| # | Issue | Ref | File |
|---|---|---|---|
| 1 ✅ (index lage nai: `(productId, userId)` diye) | Invest/cancel: lock shesh-e ek conditional UPDATE, index **(perm)** | S2 H1 | `invest/service.ts` |
| 2 ✅ | Transaction-er bhitor theke read baire ana | S1 H2, S1 L3, S2 L3 | `lib/settings.ts`, `investor-wallet/addresses.ts`, `teams/benefits.ts` |
| 3 ✅ (SUM na, cache + release-er age query nai) | Round progress: SQL `SUM` + campaign cache | S2 H2 | `invest/round.ts` |
| 4 ✅ (halka refresh 30s, puro 5 min) | Catalog: shudhu bodlano product reload, series two-pointer | S2 H3, S2 L1 | `browse/catalog.ts` |
| 5 ✅ (0027 `lower(address)` index + raw lookup) | Deposit webhook: `lower(address)` index **(perm)** ba save-e lowercase | S2 M1 | deposit webhook |
| 6 ✅ | `/wallet/summary` GET-e write + per-row tx; `releaseExpired` ekoi loop | S2 M2, S4 L5 | `wallet/summary.ts`, `investor-wallet/cleanup.ts` |
| 7 ✅ | Withdraw request tx chhoto kora, confirm-e `createManyAndReturn` | S2 M3, S2 L8 | `investor-wallet/withdrawals.ts` |
| 8 ✅ (0027 counter column, `vestora_commitments` trigger rakhe; catalog `select`) | Vestora catalog: `raisedCents`/`investorCount` counter **(perm)** | S2 M4 | vestora catalog |
| 9 ⏸ skip (stale balance risk; summary toInvestment-e prai shob column lage, tai select-eo labh nai) | Hot GET per-user cache | S2 M5 | investor routes |
| 10 ⏸ skip (JSON cache, labh nai) | Vestora `findPublished` slug Map | S2 L2 | `vestora/opportunities/routes.ts` |
| 11 ✅ (async deflate + statement 10 min cache) | Statement PDF async deflate + past period cache | S2 L4 | `statements/pdf.ts` |
| 12 ✅ | Deposit options/address `Promise.all` | S2 L5 | `investor-wallet/routes.ts` |
| 13 ✅ | Vestora home silent catch | S2 L6 | `vestora/home/routes.ts` |
| 14 ⏸ skip (session revoke shathe shathe lage; VUser-er Date JSON cache-e bhenge jay; 1 unique-index query) | Vestora session cache | S2 L7 | `vestora/core/session.ts` |
| 15 ✅ | `moveFunds` `ensureWallet` upsert | S2 L9 | `wallet/service.ts` |
| 16 ✅ | `updateManyAndReturn` | S2 L10 | `withdrawals/routes.ts` |
| 17 ✅ | `estimateReturns` binary search | S2 L11 | `lib/unitValue.ts` |
| 18 ✅ | SMS request path-e await | S2 L12 | `investor-wallet/core.ts` |

## Fix Segment 3: Admin / staff / company panel N+1 (20)

Keno: admin page khola thakle 15 ta connection bhore jay, tai investor-o slow hoy.

| # | Issue | Ref | File |
|---|---|---|---|
| 1 ✅ (row fetch, SQL SUM na: per-row truncation same rakhte) | Round money batch (`GROUP BY campaignId` + Map), cache key fixed TTL | S3 H1 | `staff/rounds.ts`, `invest/round.ts`, `staff/overview.ts`, `staff/treasury.ts` |
| 2 ✅ | `sendPayoutSoon` round money (#1-er batch use kore) | S4 M5 | `notifications/company.ts` |
| 3 ✅ (approve/dispatch sequential-i, chain nonce) | Withdrawal queue: row proti 8 query → `groupBy IN` | S3 H2 | `investor-wallet/admin.ts` |
| 4 ✅ | Product list: DB paging + Map | S3 H3 | `staff/products.ts` |
| 5 ✅ | Sales import: `unnest` batch upsert, prefix sum | S3 H4 | `staff/sales.ts` |
| 6 ✅ | `salesStatus` batch, company dashboard loop | S3 M1, S3 L10 | `staff/settings.ts`, `staff/sales.ts` |
| 7 ✅ | Company list: `groupBy IN` | S3 M2 | `staff/companies.ts` |
| 8 ✅ (index 0028) | `companyFunding`: SQL SUM, `platform_ledger(companyId)` index **(perm)** | S3 M4 | `staff/treasury.ts` |
| 9 ✅ (trigram + lower(txHash) index 0028) | Investor search: trigram + `txHash` index **(perm)** | S3 M5 | `staff/investors.ts`, `staff/deposits.ts` |
| 10 ✅ ledger, expenses, audit log keyset (API shape ek-i; baki table offset, count ekhono) | Staff table keyset paging | S3 M7 | `staff/core.ts` |
| 11 ✅ (GIN index 0028) | Staff refresh `usedRefresh` scan | S3 L1 | `staff/auth.ts` |
| 12 ✅ | `entryDtos` `staff.find` → Map | S3 L2 | `staff/treasury.ts` |
| 13 ✅ | Expenses category SQL `GROUP BY` | S3 L3 | `staff/treasury.ts` |
| 14 ✅ | Investments `.find` loop → Map | S3 L4 | `staff/investments.ts` |
| 15 ✅ (mapLimit 3) | Stuck payout `loadProduct` parallel | S3 L5 | `invest/admin.ts` |
| 16 ✅ | `adminCandles` range-e load | S3 L6 | `staff/sales.ts` |
| 17 ✅ | Repayment-e `roundOf` duibar | S3 L7 | `staff/rounds.ts` |
| 18 ✅ (status updateMany + catch log; moveFunds per row baki) | Legacy BDT cancel/settle batch + silent catch | S3 L8 | `products/admin.ts` |
| 19 ✅ (users_username trigram 0028) | Legacy user search | S3 L9 | `admin/routes.ts` |

## Fix Segment 4: Core infra, auth, cache (12)

Keno shesh-e: beshirbhag Medium/Low, ar Redis-er decision production instance sonkha-r upor nirbhor kore.

| # | Issue | Ref | File |
|---|---|---|---|
| 1 ⏸ skip (production ek instance: memory cache-i thik, Redis RTT barato) | Redis nai: cache ar live bus process-local **(perm, env)** | S1 H4 | `lib/cache.ts`, `lib/live.ts` |
| 2 ✅ (void, user PK update) | `touchSession` request path-e await | S1 M1 | auth middleware |
| 3 ✅ (read 10s memory cache, write DB) | Act-as cache | S1 M2 | auth middleware |
| 4 ✅ (`cachedAuthUser` 30s) | Socket.IO handshake cache | S1 M3 | `lib/live.ts` |
| 5 ✅ (SSE market event 0–1.5s jitter, server-e) | Live refetch jitter | S1 M4 | `lib/live.ts` |
| 6 ✅ parallel + 90 din window + hourly cleanup (`auth/cleanup.ts`) | Login sequential query, expired refresh token cleanup | S1 M5 | `auth/service.ts` |
| 7 ✅ (shudhu oi staff) | Staff auth cache clear | S1 M6 | `staff/auth.ts` |
| 8 ✅ | Cache LRU | S1 L1 | `lib/cache.ts` |
| 9 ✅ (minute-e ek warn) | Cache silent catch | S1 L2 | `lib/cache.ts` |
| 10 ✅ | Signup-e hash-er age clash check | S1 L4 | `auth/service.ts` |
| 11 ✅ | `endSessions` `updateManyAndReturn` | S1 L5 | `auth/sessions.ts` |
| 12 ⏳ env (apni: production `.env`-e `RATE_LIMIT_POINTS=100`) | Rate limit ~100/s **(perm, config)** | S1 L6 | `middleware/rateLimit.ts` |

## Shared file / dependency

- `invest/round.ts`: Segment 2 #3 (round progress) ar Segment 3 #1 (round money batch) dutoi hat dey. Ek shathe na kore, ager ta merge hoye gele porer ta.
- `staff/content.ts`: Segment 1 #13 ar #14.
- `lib/settings.ts` (Segment 2 #2) ar `lib/cache.ts` (Segment 4): alada file, kintu settings cache use kore. Segment 4-e cache bodlale settings read abar dekhte hobe.
- Segment 1 #1 ar #4 (config, alada PrismaClient) shob segment-er measurement bodlay. Tai age korle porer segment-er before/after mapa thik hoy.
