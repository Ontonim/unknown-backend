# Segment 1 Report — Core infra + request pipeline

> Date: 2026-12-21 · Static code analysis (live measure hoyni, code change hoyni)
> Scope: `src/app.ts`, `src/server.ts`, `src/config/`, `src/lib/*`, `src/middleware/*`, `src/modules/auth/*`, `src/modules/live/*`, `src/modules/staff/core.ts` (auth), `src/jobs/settlement.ts`, `prisma/schema.prisma`, `.env`
>
> ⚠️ [PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md)-er kichu tottho purono: DB ekhon **ap-south-1 (Mumbai)**, pool **15** (5 na), staff auth ekhon **10s cache**.

## 4 segment (pura project)

1. **Core infra + request pipeline** — ✅ ei report
2. **Investor-facing API** — browse/, invest/ (routes, service, dto, ledger, round, readiness), investments/ (routes, dto), investor-wallet/ (admin, cleanup chara), wallet/, deposits/, withdrawals/, notifications/ (routes, service), kyc/ (admin chara), account/, profile/, public/, statements/, vestora/ (cleanup chara)
3. **Admin / Staff / Company panel** — staff/*, admin/, products/, company/, investor-wallet/admin.ts, kyc/admin.ts, notifications/admin.ts, invest/admin.ts, investments/admin.ts, tron/admin.ts
4. **Teams + background jobs + blockchain** — teams/*, invest/payout.ts, invest/settle.ts, notifications/ (jobs, email, company), chain/*, tron/client.ts, telegram/*, investor-wallet/cleanup.ts, vestora/cleanup.ts

---

## 🔴 High

### H1. DB connection: transaction pooler + `pgbouncer=true`
- `.env`: `:6543/postgres?pgbouncer=true&connection_limit=15&pool_timeout=30`
- [.env.example:8](.env.example:8) comment nijei bole long-running server-e **session pooler (5432)**; 6543 + pgbouncer=true-te protita query-te beshi round trip.
- `pgbouncer=true` → Prisma prepared statement cache bondho → protita query server-e abar parse/plan.
- `pool_timeout=30` → pool bhora thakle request **30s** opekkha kore, tarpor 503.
- **Fix:** 5432 session pooler, `pgbouncer=true` bad, `pool_timeout` ~10s. (Config change — permission lagbe)

### H2. Lomba interactive transaction connection dhore rakhe
- [src/lib/prisma.ts:8](src/lib/prisma.ts:8), [src/lib/idempotency.ts:28](src/lib/idempotency.ts:28): `maxWait 10s, timeout 20s`.
- Idempotent write: `BEGIN → key insert → work → key update → COMMIT` = work + 4 query, puro shomoy 1 connection atka.
- Pool 15 → 15 ta slow invest/withdraw ek shathe = baki shob request queue-te.
- **Fix:** Transaction-e shudhu write; validation/read (product, settings, fees) transaction-er **baire** age; timeout 5s.

### H3. Scheduler ar API ek-i pool
[src/jobs/settlement.ts:178-193](src/jobs/settlement.ts:178): protি 30s-e 9 ta job sequential.

| Kaj | Ekhon method | Complexity | Problem |
|---|---|---|---|
| Payout loop ([:47-63](src/jobs/settlement.ts:47)) | Per investment alada `$transaction`, sequential; claim + find + `moveFunds` (~4-5) ≈ 8 RTT | **O(N × 8 × RTT)** | 200 due = ~1600 round trip |
| `id: { notIn: [...skipped] }` ([:49](src/jobs/settlement.ts:49)) | Skip list protibar query-te | O(S) per batch, worst **O(N·S)** | Shortfall beshi = query boro/slow |
| Settle loop ([:88](src/jobs/settlement.ts:88)) | 100 product, per product tx, sequential | O(P × RTT) | – |
| AT_RISK ([:67-79](src/jobs/settlement.ts:67)) | `groupBy` + `findMany in` + Map join | **O(P)** ✅ | Ok |

- **Fix:** (1) `notIn` → keyset cursor `(maturesAt, id) > last` → O(N). (2) Scheduler alada process / alada `PrismaClient` `connection_limit=2-3`. (3) Optional: product dhore batch (`updateMany` claim + `createMany` ledger + per-user wallet increment) → O(N) tx → O(P) tx; shortfall logic-er jonno alada review.

### H4. `REDIS_URL` khali — cache ar live bus process-local
- Cache ([src/lib/cache.ts](src/lib/cache.ts)), single-flight, staff auth cache, live `EventEmitter` ([src/lib/live.ts:26](src/lib/live.ts:26)) — shob memory-te.
- Ek instance-e thik. **Ekadhik instance hole:** cache hit kome, SSE event onno instance-er client-e jay na, single-flight kaj kore na.
- ❓ Open question (user-ke): production-e koy ta instance, API server kon region-e?

---

## 🟠 Medium

### M1. `touchSession` request path-e await
- [src/middleware/auth.ts:68](src/middleware/auth.ts:68) → [src/modules/auth/sessions.ts:28-29](src/modules/auth/sessions.ts:28): `cacheGet` → `cacheSet` sequential await (Redis hole +2 RTT/request).
- Background `user.updateMany({ where: { refreshTokens: { some: { sessionId } } } })` = relation subquery, kintu `userId` (`sub`) agei jana.
- **Fix:** `user.update({ where: { id: sub } })` (PK, O(1)); puro touch `void` kora.

### M2. Act-as: protি request-e 2 sequential query, cache nai
- [src/modules/auth/actAs.ts:40-42](src/modules/auth/actAs.ts:40): `actAsSession.findUnique` → `staffUser.findUnique` (+2 RTT).
- **Fix:** `include: { staff }` diye 1 query (relation thakle) + 10s read cache.

### M3. Socket.IO handshake-e uncached user query
- [src/lib/realtime.ts:45](src/lib/realtime.ts:45): protita connect/reconnect-e `user.findUnique`. Deploy-er por reconnect = N query burst.
- **Fix:** [src/middleware/auth.ts:54](src/middleware/auth.ts:54)-er `authKey` cache (30s) reuse.

### M4. Live refetch fan-out (thundering herd)
- Publish O(audiences) + 1s coalesce ✅. Kintu ek write-e shob listener ek shathe GET → **O(clients × screens)** query per window.
- `market` audience: non-private shob write-e protita investor refetch.
- `investorsTouched` ([src/modules/live/routes.ts:58](src/modules/live/routes.ts:58)) response-er pore +1 query (pool khay).
- **Fix:** Client-e 0–1.5s jitter/debounce; hot GET `liveVersion()` key diye cache → 100 refetch = 1 DB query.

### M5. Login sequential query
- [src/modules/auth/service.ts:70-73](src/modules/auth/service.ts:70): `groupBy` → `user.update` → `refreshToken.create` = 3 RTT + scrypt.
- `groupBy` ar `update` independent → `Promise.all` (−1 RTT).
- `groupBy` user-er **shob** refresh token scan (revoked/expired shoho) → O(T), T barte thake.
- **Fix:** `where`-e `expiresAt > now - 90d`. (Expired token cleanup job ache kina — check kora hoyni)

### M6. Staff auth cache clear
- Read ✅ 10s cache O(1); write 1 RTT (intentional).
- `forgetStaffAuth()` ([src/modules/staff/core.ts:83](src/modules/staff/core.ts:83)) **shob** clear O(n) → ek admin logout = shob admin miss burst.
- **Fix:** Shudhu oi `accessHash` delete, O(1).

---

## 🟡 Low / best practice

| # | Kothay | Issue | Fix |
|---|---|---|---|
| L1 | [src/lib/cache.ts:54](src/lib/cache.ts:54) | Memory eviction FIFO (LRU na), expired entry shudhu read-e muche | `get` hit-e delete+re-set (Map LRU, O(1)) |
| L2 | [src/lib/cache.ts:40](src/lib/cache.ts:40) (+56,71,81,93) | **Silent `catch`** (CLAUDE.md rule 5). Redis down = chupchap DB | Rate-limited `logger.warn` |
| L3 | [src/lib/settings.ts:119](src/lib/settings.ts:119) | `feesAt(tx)` tx-er vitore DB query → tx lomba | Tx-er age read kore pass |
| L4 | [src/modules/auth/service.ts:151](src/modules/auth/service.ts:151) | Clash check-er **age** scrypt hash → taken nam-e CPU noshto | Age availability check, tarpor hash |
| L5 | [src/modules/auth/sessions.ts:42-44](src/modules/auth/sessions.ts:42) | `endSessions` = findMany + updateMany (2 query) | Prisma 6 `updateManyAndReturn` (1 query) |
| L6 | [src/middleware/rateLimit.ts](src/middleware/rateLimit.ts) / env | 2000 req/s per IP ≈ kono limit nai | Realistic limit (~100/s) |

---

## Algorithm / Big O

| Kaj | Ekhon method | Ekhon | Recommended | Better |
|---|---|---|---|---|
| Investor auth / request | Cache + 2 parallel query on miss | O(1) ✅ | Rakho | – |
| Cache eviction | Map FIFO | O(1), hot key harায় | Map LRU | O(1) |
| Payout batching | `notIn` array | O(N·S) | Keyset cursor | O(N) |
| Payout execution | Per-row tx sequential | O(N) tx × 8 RTT | Product-wise batch | O(P) tx |
| Live publish | Set dedupe + coalesce Map | O(A) ✅ | Rakho | – |
| Live refetch | Shob listener GET | O(C × M) query | Version-keyed cache + jitter | O(1) DB/window |
| Login device check | groupBy + `.some(deviceName)` | O(T) | Time window filter | O(T_recent) |
| Idempotency hash | `stableJson` key sort | O(k log k) ✅ | Rakho | – |
| `mapLimit` | Worker pool | O(n) ✅ | Rakho | – |

## N+1 status
- **Asol N+1 nai.** `investorsTouched` `in: ids` batch; AT_RISK `groupBy` + Map join ✅.
- **Per-row loop:** payout/settle loop (H3, intentional per-row tx, sequential + lomba); `freePublicId` ([src/modules/auth/service.ts:134](src/modules/auth/service.ts:134)) max 10, usually 1 — acceptable.
- **Query count per request:**

| Request | DB query |
|---|---|
| Investor GET (warm) | 0 auth query |
| Investor GET (cold) | 2 (parallel) |
| Idempotent write | work + 4 |
| Staff GET (warm) | 0 |
| Staff write | 1 |
| Act-as | +2 (sequential) |
| Login | 4–5 (sequential) + scrypt |

- **Index:** `refreshToken.sessionId`, `staffSession.accessHash`, `investment(status, maturesAt)`, `product(status, fundingEndsAt)`, `actAsSession.sessionId` — shob ache ✅. Missing index nai.

## Fix priority
1. H1 — 5432 session pooler, `pgbouncer=true` bad, `pool_timeout` 10s (config, permission lagbe)
2. H3 — Scheduler alada pool/process + keyset cursor
3. H2 — Transaction chhoto (read baire)
4. M1, M2, M3 — Auth path RTT komano
5. M4 — Live refetch cache + jitter
6. Low gula

**Verify (user chalabe):** fix-er age/pore `npm run perf:api`; dev-e Prisma query log on kore endpoint-wise query count compare.
