# API Performance Report — কেন API slow

> Scope: `src/` (~31k লাইন TypeScript, Express 5 + Prisma 6 + Supabase Postgres)
> Date: 2026-12-21 · Status: প্রথম pass (static code analysis, কোনো live measurement না)

---

## TL;DR — ৩টা মূল কারণ

| # | কারণ | প্রভাব |
|---|------|--------|
| 1 | **DB অনেক দূরে**: Supabase `ap-southeast-2` (Sydney)। code-এর comment নিজেই বলছে প্রতি query **~150 ms** ([prisma.ts:7](src/lib/prisma.ts:7), [staff/settings.ts:323](src/modules/staff/settings.ts:323)) | যে endpoint ১০টা query পরপর চালায় সেটা শুধু network-এই ১.৫ s খায় |
| 2 | **Connection pool মাত্র ৫টা** (`connection_limit=5`, DATABASE_URL-এ) | `Promise.all` দিয়ে ১৬০টা query একসাথে ছাড়লেও একসাথে চলে মাত্র ৫টা, বাকিরা queue-তে বসে থাকে। Scheduler আর অন্য request-ও এই ৫টার জন্য লাইনে দাঁড়ায় |
| 3 | **N+1 / per-row fan-out**: list endpoint-এ প্রতিটা row-এর জন্য আলাদা ২–৮টা query | latency × N, আর pool ৫ হওয়ায় "parallel" N+1-ও আসলে sequential হয়ে যায় |

এই তিনটা একসাথে গুণ হয়: **`সময় ≈ (মোট query ÷ 5) × 150 ms`**।

উদাহরণ — admin withdrawal list (`GET /api/admin/withdrawals`, default `limit=20`):
`2 + 20 × 8 = 162 query` → `162 ÷ 5 ≈ 33 wave` → **~5 সেকেন্ড**, শুধু DB wait-এ।

---

## Root cause বিস্তারিত

### A. Infrastructure (সব endpoint-এ লাগে)

1. **DB region / latency** — API server আর DB একই region-এ না থাকলে প্রতিটা round trip ১৫০ ms+।
   API server যেখানে চলে (Bangladesh / অন্য region) সেখানে DB আনা, বা server-কে Sydney-তে নেওয়াই সবচেয়ে বড় single fix — code না বদলেই ৫–১০x।
2. **Pool size 5** — `?connection_limit=5`। Session pooler (5432) ব্যবহার হচ্ছে, তাই ২০–৩০ পর্যন্ত বাড়ানো যায় (Supabase plan-এর limit দেখে)।
3. **Background scheduler একই pool খায়** — [jobs/settlement.ts:178-191](src/jobs/settlement.ts:178) প্রতি ৩০ s-এ ৯টা job **পরপর** চালায়, প্রত্যেকটা অনেক sequential query + `$transaction`। Interactive transaction connection ধরে রাখে (timeout 20 s পর্যন্ত, [prisma.ts:8](src/lib/prisma.ts:8))। এর মধ্যে user request এলে pool খালি পায় না।
   সাথে আছে [chain/watcher.ts:276](src/modules/chain/watcher.ts:276), [telegram/bot.ts:324](src/modules/telegram/bot.ts:324), [investor-wallet/cleanup.ts:12](src/modules/investor-wallet/cleanup.ts:12)।
4. **Live refetch storm** — [live/routes.ts](src/modules/live/routes.ts) প্রতিটা সফল write-এর পর SSE event পাঠায় → সব খোলা screen একসাথে data আবার fetch করে। ১টা write = N user × M screen request। Scheduler-এর `withLive(...)` tick-ও event ছাড়ে।
5. **Per-request auth cost**
   - Investor: `auth:user` + `auth:sid` 30 s cache — ঠিক আছে, কিন্তু **Redis না থাকলে** cache in-memory (প্রতি instance আলাদা)।
   - Staff: [staff/core.ts:60](src/modules/staff/core.ts:60) প্রতি request-এ **uncached** `staffSession.findUnique` → প্রতিটা admin request-এ +150 ms।
   - Act-as: [auth/actAs.ts:43-45](src/modules/auth/actAs.ts:43) ২টা sequential query।

### B. N+1 hotspot (scan থেকে পাওয়া)

**Per-row fan-out (`Promise.all(rows.map(dto))`, dto-র ভিতরে query):**

| File | Per row query | Endpoint |
|---|---|---|
| [investor-wallet/admin.ts:52](src/modules/investor-wallet/admin.ts:52) `toAdminWithdrawal` | **8** | admin withdrawals list |
| [staff/companies.ts:265](src/modules/staff/companies.ts:265) `companyProfileDto` | 2–3 | admin companies list ([:416](src/modules/staff/companies.ts:416)) |
| [staff/settings.ts:333](src/modules/staff/settings.ts:333) `salesStatus` | 3 × live campaign | admin dashboard/inbox |
| [staff/rounds.ts:181](src/modules/staff/rounds.ts:181) `roundMoney` | ? × campaign | admin rounds |
| [staff/products.ts:159](src/modules/staff/products.ts:159) `roundDebtCents` | ? × company | admin products |
| [staff/admins.ts:22](src/modules/staff/admins.ts:22) `staffView` | ? | admin list |
| [teams/service.ts:225](src/modules/teams/service.ts:225) `joinDto → teamCard` | ≥1 | investor team page |
| [teams/rewards.ts:230,259](src/modules/teams/rewards.ts:230) | — (include দিয়ে, verify লাগবে) | admin rewards |
| [staff/treasury.ts:166](src/modules/staff/treasury.ts:166), [staff/investments.ts:34](src/modules/staff/investments.ts:34) | `mapLimit(3)` per company/product | treasury, investments |

**Loop-এর ভিতরে `await prisma...` (sequential N+1):**

`chain/deposits.ts:222` · `chain/watcher.ts:171,197,209,238` · `invest/payout.ts:150,396` · `notifications/jobs.ts:20,42` · `notifications/email.ts:86` · `products/admin.ts:298,399` · `staff/companies.ts:367,452` · `staff/content.ts:162,205,219` · `staff/investors.ts:216` · `staff/products.ts:523` · `staff/requests.ts:418,444` · `staff/sales-rows.ts:92` · `staff/unit-values.ts:68,81` · `teams/admin.ts:457` · `teams/benefits.ts:72,169` · `teams/commission.ts:148` · `teams/cycles.ts:253` · `teams/recruit.ts:39` · `teams/rewards.ts:96` · `teams/service.ts:118` · `telegram/bot.ts:154,166` · `tron/admin.ts:454` · `jobs/settlement.ts:47-56,88` · `auth/service.ts:134` · `account/routes.ts:83`

(সবগুলো সমস্যা না — কিছু write loop দরকারি। segment check-এ একটা একটা করে verify হবে।)

### C. Heavy query / data shape

- **Catalog full load** — [browse/catalog.ts:85](src/modules/browse/catalog.ts:85) সব published product-এর **সব `salesRows`** (hourly row, সময়ের সাথে বাড়তেই থাকবে) + campaigns + formulas একবারে load করে, তারপর memory-তে filter। ২৪ জায়গা থেকে `invalidateCatalog()` call হয় → প্রতিটা write-এর পর পুরো reload। Product/row বাড়লে `/products`, `/home`, portfolio সব slow হবে।
- **Admin dashboard** — [staff/settings.ts:336](src/modules/staff/settings.ts:336) ~১০টা aggregate + per-campaign query, `walletTransaction.aggregate({type, status, createdAt})`-এর জন্য `(type, status, createdAt)` index নেই (আছে শুধু `userId` দিয়ে শুরু হওয়া index)।
- **Settings read uncached** — [lib/settings.ts:31](src/lib/settings.ts:31) `getRules/getEmergency/getTeamRules/feesAt` প্রতিবার DB hit; invest/withdraw/deposit flow-এ বারবার লাগে।

---

## Code-কে ৪টা segment-এ ভাগ

প্রতিটা segment মোটামুটি স্বাধীন — একটা একটা করে check করা যাবে। ক্রম = **impact অনুযায়ী** (১ ঠিক করলে সব endpoint-এ লাভ)।

### Segment 1 — Core infra + request pipeline (~3.5k লাইন) ⭐ সবচেয়ে বেশি impact

```
src/app.ts, src/server.ts
src/lib/            (prisma, cache, clock, settings, concurrency, live, realtime, idempotency, audit)
src/middleware/     (auth, rateLimit, errors)
src/modules/auth/   (sessions, actAs, service)
src/modules/live/   (refetch storm)
src/jobs/settlement.ts
prisma/schema.prisma (index)
.env / DATABASE_URL (region, pool)
```
Check করব: DB region + pool size, scheduler-এর pool দখল, transaction-এর দৈর্ঘ্য, Redis, staff auth cache, settings cache, live event fan-out, missing index।

### Segment 2 — Investor-facing API (~10k লাইন) — customer যা দেখে

```
src/modules/browse/          (catalog, products, home, watchlist)
src/modules/invest/          (routes, service, dto, ledger, round, readiness)
src/modules/investments/
src/modules/investor-wallet/ (routes, core, withdrawals, addresses)  ← admin.ts বাদে
src/modules/wallet/, deposits/, withdrawals/
src/modules/notifications/   (routes, service)
src/modules/kyc/, account/, profile/, public/, statements/
src/modules/vestora/         (/v1 API)
```
Check করব: catalog full-load, portfolio/investments list, wallet transactions, notification list, statement PDF, `/v1` home stats।

### Segment 3 — Admin / Staff / Company panel (~9k লাইন) — সবচেয়ে বেশি N+1

```
src/modules/staff/            (overview, settings/inbox, companies, products, rounds, requests,
                               investors, treasury, investments, content, sales-rows, unit-values, admins)
src/modules/investor-wallet/admin.ts
src/modules/admin/, products/, company/
src/modules/kyc/admin.ts, notifications/admin.ts, invest/admin.ts, investments/admin.ts
src/modules/tron/admin.ts
```
Check করব: `toAdminWithdrawal` (৮ query/row), `companyAdminDto`, dashboard, rounds, treasury, loop-এর ভিতরে write।

### Segment 4 — Teams + background jobs + blockchain (~7k লাইন)

```
src/modules/teams/            (service, cycles, benefits, rewards, commission, recruit, progress, admin)
src/modules/invest/payout.ts, settle.ts
src/modules/notifications/jobs.ts, email.ts, company.ts
src/modules/chain/            (watcher, deposits, payout, reserve)
src/modules/tron/client.ts
src/modules/telegram/
src/modules/investor-wallet/cleanup.ts, vestora/cleanup.ts
```
Check করব: team tick / cycle loop, payout loop, chain watcher-এর per-tx query, notification fan-out — এরা pool দখল করে user request slow করে।

---

## Quick wins (code না বুঝেও করা যায়)

1. DB আর API server একই region-এ আনা।
2. `connection_limit=5` → `20` (Supabase plan অনুযায়ী)।
3. Production-এ `REDIS_URL` দেওয়া।
4. Prisma query log on করে আসল সংখ্যা মাপা:
   ```ts
   new PrismaClient({ log: [{ emit: 'event', level: 'query' }] })  // per request count + duration
   ```
   `npm run perf:api` আগে/পরে চালিয়ে তুলনা।

---

## Next step

Segment 1 থেকে শুরু — বললে প্রতিটা file ধরে issue + exact fix (before/after query count সহ) দেব।
