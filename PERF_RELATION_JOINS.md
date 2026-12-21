# PERF — Prisma `relationJoins` (2026-12-21)

Prisma 6.19.3, Postgres (Supabase Mumbai), Render → DB **1 RTT ≈ 235ms**. Branch `Jeem`.
Status: code bodlano hoyeche, `prisma generate` / `tsc` / test **chalano hoy nai** (user chalabe).

---

## 0. Ek nojore

| Ki | Detail |
|---|---|
| Bodol 1 | [prisma/schema.prisma:3](prisma/schema.prisma:3) — `generator client` e `previewFeatures = ["relationJoins"]`. Ekhon default `relationLoadStrategy` = `"join"` |
| Bodol 2 | [src/modules/browse/catalog.ts:100](src/modules/browse/catalog.ts:100) — `fetchRaw()` e `relationLoadStrategy: ids ? 'join' : 'query'` (full catalog load `query` e thake, per-product reload join) |
| Scan | `src/` e **136 ta** Prisma call relation load kore (`include` ba nested relation `select`). Query strategy te egulo mile **~255 ta extra sequential sub-query** (protita call ekbar cholle). Join e protita call = 1 query |
| Boro relation | `user → ledgerEntries`, `product → investments`, `user → notifications / walletTxns` — **kothao nested load hoy na** (egulo alada `findMany` / `aggregate` / `groupBy` / raw). Tai oi bhoy ekhane nai |
| Asol boro child set | `SalesRow` (`interval: "1h"` → product prti bochhore ~8,760 row), `seriesInclude` diye ashe. Shudhu **full catalog load** e `query` pin; single-product load join e (hisab §3, §4) |
| Ja bodlai nai | Kono model / index / migration na, notun dependency na. Uncommitted 20 file er kono code line e haat deya hoy nai — `schema.prisma` te shudhu generator block |

---

## 1. Kivabe kaj kore — ager vs porer

**Ager (query strategy):** parent query → protita relation node er jonno alada `SELECT … WHERE fk IN (…)`. Engine ek level er relation gulo-o **ekta por ekta** chalay. R ta relation node = **R+1 query = (R+1) × 235ms**.
Udaharon: legacy investments list `include: productInclude` (investment → product → company) = 3 query ≈ 705ms.

**Porer (join strategy):** ek SQL statement.
- to-one: `LEFT JOIN LATERAL (SELECT … WHERE id = fk LIMIT 1)`
- to-many: `LEFT JOIN LATERAL (SELECT COALESCE(JSONB_AGG(…), '[]') FROM (… ORDER BY … LIMIT take))`
- = **1 RTT**. Child row JSON hoye ashe: prti row e key name repeat hoy → payload ~2× boro, DB te JSONB build CPU lage.

**Nested `take`** (jemon `campaigns: { take: 1 }`): query strategy e multi-parent `findMany` te Prisma shob child ene memory te kate. Join e LATERAL er bhitor `LIMIT` → DB tei kata, kom row ashe.

**Parent null hole** (findUnique kichu pay na): query strategy-o nested query chalay na → dui strategy tei 1 query.

---

## 2. Main endpoint — ager vs porer (relation part, sequential RTT)

### Investor
| Endpoint | Jayga | Ager | Porer | Bachat |
|---|---|---|---|---|
| `GET /api/investments` (catalog e nai emon product thakle) | [invest/dto.ts:33](src/modules/invest/dto.ts:33) `loadHidden` | 7 | 1 | −6 RTT ≈ **−1.4s** |
| `GET /api/legacy/investments` | [investments/routes.ts:28](src/modules/investments/routes.ts:28) | 3 | 1 | −470ms |
| `GET /api/legacy/investments/:id` | [investments/routes.ts:42](src/modules/investments/routes.ts:42) | 3 | 1 | −470ms |
| `GET /api/companies/:slug` | [browse/company.ts:71](src/modules/browse/company.ts:71) | 4 | 1 | −705ms |
| Catalog per-product reload (product edit er por prothom `/api/products`) | [browse/catalog.ts:95](src/modules/browse/catalog.ts:95) (`ids`) | 7 | 1 | **−1.4s** |
| Catalog light refresh (30s TTL, background) | [browse/catalog.ts:199](src/modules/browse/catalog.ts:199) | 2 | 1 | −235ms |
| Catalog **full load** (cold start / 5 min, beshirbhag background) | [browse/catalog.ts:95](src/modules/browse/catalog.ts:95) (`ids` chara) | 7 | **7** (`query` pin) | 0 (intentional, §3) |
| `POST /api/auth/refresh` | [auth/service.ts:367](src/modules/auth/service.ts:367) | 2 | 1 | −235ms |
| KYC status | [kyc/service.ts:44](src/modules/kyc/service.ts:44) | 2 | 1 | −235ms |
| Statement | [statements/service.ts:112](src/modules/statements/service.ts:112), [:129](src/modules/statements/service.ts:129) | 2 + 2 | 1 + 1 | −235ms each |
| Invest target lookup | [invest/service.ts:77](src/modules/invest/service.ts:77) | 2 | 1 | −235ms |

### Vestora
| Endpoint | Jayga | Ager | Porer | Bachat |
|---|---|---|---|---|
| `GET /v1/opportunities/:slug` (detail) | [opportunities/routes.ts:116](src/modules/vestora/opportunities/routes.ts:116) | 4 | 1 | −705ms |
| `GET /v1/company/application` (+ `currentApplication` use kora route) | [company/account.ts:36](src/modules/vestora/company/account.ts:36) | 3 | 1 | −470ms |
| Session (10s cache miss hole) | [core/session.ts:131](src/modules/vestora/core/session.ts:131) | 2 | 1 | −235ms |
| Auth token check | [vestora/auth/service.ts:91](src/modules/vestora/auth/service.ts:91) | 2 | 1 | −235ms |

### Staff / Admin
| Endpoint | Jayga | Ager | Porer | Bachat |
|---|---|---|---|---|
| Staff session (cache miss) | [staff/core.ts:103](src/modules/staff/core.ts:103) | 2 | 1 | −235ms |
| Staff login / refresh / token | [staff/auth.ts:127](src/modules/staff/auth.ts:127), 180, 238, 289 | 2 | 1 | −235ms |
| `GET /api/admin/teams` | [teams/admin.ts:131](src/modules/teams/admin.ts:131) | 4 | 1 | −705ms |
| `GET /api/admin/teams/:id` | [teams/admin.ts:167](src/modules/teams/admin.ts:167) → 171/172 → 177 | 4 + 3 + 4 = 11 | 3 | **−1.9s** (`rowsOf` er nijer query alada) |
| `GET /api/admin/teams/rewards` | [teams/rewards.ts:250](src/modules/teams/rewards.ts:250) | 6 | 1 | **−1.2s** |
| `GET /api/admin/teams/rewards/:rewardId` | [teams/rewards.ts:280](src/modules/teams/rewards.ts:280) | 6 | 1 | −1.2s |
| `GET /api/admin/teams/commissions` | [teams/commission.ts:422](src/modules/teams/commission.ts:422) | 6 | 1 | **−1.2s** |
| `GET /api/admin/products` | [staff/products.ts:653](src/modules/staff/products.ts:653) | 4 | 1 | −705ms |
| `GET /api/admin/products?campaignStatus=…` | [staff/products.ts:658](src/modules/staff/products.ts:658) + [:670](src/modules/staff/products.ts:670) | 2 + 4 = 6 | 2 | −940ms |
| `GET /api/admin/deposits`, `/:id` | [staff/deposits.ts:186](src/modules/staff/deposits.ts:186), 193 | 3 | 1 | −470ms |
| `GET /api/admin/withdrawals` | [tron/admin.ts:176](src/modules/tron/admin.ts:176) | 3 | 1 | −470ms |
| `GET /api/admin/investors`, `/:id` | [staff/investors.ts:149](src/modules/staff/investors.ts:149), [:33](src/modules/staff/investors.ts:33) | 3 / 2 | 1 | −470 / −235ms |
| `GET /api/admin/kyc/:investorId` | [kyc/admin.ts:58](src/modules/kyc/admin.ts:58) | 2 | 1 | −235ms |
| Admin overview feed (Promise.all) | [staff/overview.ts:231](src/modules/staff/overview.ts:231)–234 | 3 | 1 | −470ms |
| Admin plan investments | [invest/admin.ts:221](src/modules/invest/admin.ts:221) | 5 | 1 | −940ms |

### Job / transaction (tx / lock dhore rakhar somoy kome)
| Kaj | Jayga | Ager | Porer | Bachat |
|---|---|---|---|---|
| Payout settle → `recordCommissionsMany` (payout tx er bhitor) | [teams/commission.ts:67](src/modules/teams/commission.ts:67) | 6 | 1 | −5 RTT ≈ **−1.2s lock** |
| Payout product series | [invest/payout.ts:40](src/modules/invest/payout.ts:40) | 6 | 1 | −1.2s |
| Sales row save (tx) | [staff/sales-rows.ts:180](src/modules/staff/sales-rows.ts:180) | 6 | 1 | −1.2s tx |
| Unit value `loadSeries` (tx) | [staff/unit-values.ts:19](src/modules/staff/unit-values.ts:19) | 6 | 1 | −1.2s |
| Sales preview / save | [staff/sales.ts:313](src/modules/staff/sales.ts:313), 392 | 6 | 1 | −1.2s |
| Team reward (tx) | [teams/rewards.ts:76](src/modules/teams/rewards.ts:76) | 4 | 1 | −705ms |
| Team cycle tick (tx) | [teams/cycles.ts:376](src/modules/teams/cycles.ts:376) | 2 | 1 | −235ms |
| Referral commission (tx) | [teams/commission.ts:278](src/modules/teams/commission.ts:278), 280 | 2 / 3 | 1 | −235 / −470ms |
| Legacy settlement (tx) | [jobs/settlement.ts:109](src/jobs/settlement.ts:109), 151 | 2 | 1 | −235ms |
| Notification job | [notifications/jobs.ts:33](src/modules/notifications/jobs.ts:33), [company.ts:138](src/modules/notifications/company.ts:138), [email.ts:79](src/modules/notifications/email.ts:79) | 2–3 | 1 | −235 / −470ms |

Shob 136 ta jayga Appendix e.

---

## 3. `'query'` pin — ekta jayga: catalog full load

[browse/catalog.ts:100](src/modules/browse/catalog.ts:100): `relationLoadStrategy: ids ? 'join' : 'query'`

- `fetchRaw()` (ids chara) = **sob** published product × (campaigns, formulas, manual, overrides, **salesRows**, company).
- S = sob product er sales row mile. `1h` interval → ~8,760 row/product/bochhor. 30 product × 1 bochhor ≈ **2.6 lakh row**.
- **Query:** 7 query fixed ≈ 1.65s + row transfer O(S), ~100 byte/row.
- **Join:** 1 RTT, kintu DB te S ta `JSONB_BUILD_OBJECT` + `JSONB_AGG`, payload ~230 byte/row (key repeat) → +~130 byte × S. 2.6 lakh row e +~34MB transfer + Prisma engine e oi JSON parse — 6 RTT (1.4s) bachar cheye beshi dhir.
- Mota break-even: sob product mile **~40–50k sales row**. Er niche join fast, upore query. Sales row protidin bare (unbounded), tai `query` nirapod.
- Full load beshirbhag background e chole (`FULL_RELOAD_MS` = 5 min, purono snapshot serve hoy); shudhu cold start / `MAX_STALE_MS` er por request opekkha kore.
- `ids` diye load (per-product reload, notun publish) = kom product → join (7 → 1).

---

## 4. Unbounded to-many, kintu join e rakha — keno

| Jayga | Relation | Keno join thik |
|---|---|---|
| Single product `seriesInclude`: [payout.ts:40](src/modules/invest/payout.ts:40), [sales.ts:313](src/modules/staff/sales.ts:313)/392, [sales-rows.ts:180](src/modules/staff/sales-rows.ts:180), [unit-values.ts:19](src/modules/staff/unit-values.ts:19), [dto.ts:33](src/modules/invest/dto.ts:33) (kom id) | ek product er salesRows (~8.7k/bochhor) + campaigns/formulas/manual/overrides | JSON extra ~1.1MB/bochhor, DB build ~10–30ms; bachat 5 RTT ≈ 1.17s. Mota ~4–5 bochhor er hourly data porjonto join egiye. tx gulo chhoto hoy |
| [catalog.ts:199](src/modules/browse/catalog.ts:199) | campaigns (round) | per product round kom |
| [browse/company.ts:71](src/modules/browse/company.ts:71) | documents, products, products.campaigns | ek company, bounded |
| [staff/products.ts:33](src/modules/staff/products.ts:33)/44/653/670 | campaigns, documents | per product kom; list paginated |
| [teams/admin.ts:123](src/modules/teams/admin.ts:123)/131/167 | members | `where: { role: 'leader' }` → 1 ta |
| [teams/cycles.ts:376](src/modules/teams/cycles.ts:376) | members (`userId` only) | team size |
| [teams/progress.ts:125](src/modules/teams/progress.ts:125) | members | `where: { userId }` → max 1 |
| [teams/rewards.ts:76](src/modules/teams/rewards.ts:76)/228/250/280/309/317 | shares | cycle er seat count |
| [vestora/company/account.ts:36](src/modules/vestora/company/account.ts:36) | diligence | fixed checklist |
| [vestora/opportunities/routes.ts:116](src/modules/vestora/opportunities/routes.ts:116) | quarterlyRevenue, diligence, documents | quarter / checklist count |

⚠ Kono product er 1h sales row jodi **40k+** hoy (~5 bochhor), single-product series call gulo abar measure korte hobe.

Nested `take` — join e DB te `LIMIT` (ager shob child ene memory te kata hoto): [invest/service.ts:77](src/modules/invest/service.ts:77), [staff/products.ts:658](src/modules/staff/products.ts:658), [staff/settings.ts:408](src/modules/staff/settings.ts:408), [teams/commission.ts:67](src/modules/teams/commission.ts:67) (leader `take: 1`).

---

## 5. `$transaction`, `updateManyAndReturn`, raw — effect

| Jinish | Effect |
|---|---|
| Interactive `$transaction` (19 ta relation load `tx` / `db` client e) | Tx er bhitor query kome → tx / lock kom somoy dhora. Semantics same. READ COMMITTED e ager R+1 alada statement er majhe onno commit dekha jeto; ekhon ek statement = ek snapshot (aro consistent). Relation load e kono `FOR UPDATE` nai (lock raw SQL e), tai lock behaviour same |
| Commission batch tx (timeout 30s) | Payout settle e per call −5 RTT, timeout er jhuki kome |
| `updateManyAndReturn` (17 jayga) / `createManyAndReturn` (3 jayga) | Kono ta relation load kore na (shudhu scalar `select`) → **effect nai**. Ei method e `relationLoadStrategy` option-o nai |
| Raw `$queryRaw` / `$executeRaw` (93 jayga) | Prisma SQL banay na → **effect nai** |
| `aggregate` / `groupBy` / `count` | Relation load nai → effect nai |
| `_count` relation ([tron/admin.ts:476](src/modules/tron/admin.ts:476)) | Dui strategy tei ek query → same |
| Write + `include` ([company/routes.ts:331](src/modules/company/routes.ts:331) `update`) | Update er porer read join e: 2 → 1. Code bodlano lageni (uncommitted file) |
| `distinct` (6 jayga) | Kono ta relation load kore na → effect nai |
| Job er 2nd PrismaClient (`asJob`, [lib/prisma.ts:24](src/lib/prisma.ts:24)) | Same generated client → oikhaneo join default |

---

## 6. Big O / algorithm

| Case | Ager (query strategy) | Porer (join) | Note |
|---|---|---|---|
| Latency, R relation node | O((R+1) · RTT) | **O(1 · RTT)** | R = include tree er relation count |
| DB work, to-one, P parent | O(P · log N) (IN list) | O(P · log N) (row prti LATERAL index lookup) | same order |
| DB work, to-many, C child | O(P + C) row | O(P · log C + C · k) JSONB build | k = field count |
| Payload | O(C) row (~100B) | O(C · k) JSON (~230B) | ~2× |
| Nested `take t`, P parent | O(shob child) fetch + memory slice | **O(P · t)** (LATERAL LIMIT) | join better |
| Catalog full load, S sales row | 7 · RTT + O(S) | 1 · RTT + O(S · k) JSON | S unbounded → **`query` pin** |
| Single product series, S_p | 6 · RTT + O(S_p) | 1 · RTT + O(S_p · k) | S_p < ~40k e join better |

Recommended algorithm: **RTT-bound jaygay join** (latency O(R·RTT) → O(RTT)); **data-bound + unbounded child jaygay query** (row format, fixed RTT).

---

## 7. N+1 section

- `relationJoins` N+1 fix kore na, notun N+1 o banay na. Eta **"1 + R"** pattern (protita include level e ekta extra sequential query) ke **1** e ane.
- Scan e kono relation-load call loop (`for` / `map` / `Promise.all(items.map(...))`) er bhitor pai nai — ager segment e ja chilo seguli fix kora (`findProducts`, investors `Map` join, etc.).
- Per request type query count (relation part):

| Request type | Ager | Porer |
|---|---|---|
| Investor read (auth refresh, KYC, legacy investments, company page) | 2–4 | 1 |
| Investor `/api/investments` hidden product | 7 | 1 |
| Vestora detail / application / session | 2–4 | 1 |
| Admin list (teams, rewards, commissions, deposits, withdrawals, products) | 3–6 | 1 |
| Admin team detail | 11 | 3 |
| Job / tx (payout commission, series, rewards, cycles) | 2–6 | 1 |
| Catalog full load | 7 | 7 (intentional) |

- Mot: **136 call site**, prti call ekbar cholle **~255 ta extra sequential sub-query** bad.

---

## 8. Risk — test e ja dekhbe

1. **`@db.Date` JSON e:** `KycCheck.dateOfBirth` `kycCheck: true` diye ashe — [kyc/admin.ts:58](src/modules/kyc/admin.ts:58), [kyc/service.ts:44](src/modules/kyc/service.ts:44), [staff/investors.ts:33](src/modules/staff/investors.ts:33), 144, 149. Response e `dateOfBirth` ager date-i ase kina (ek din shift na) dekho.
2. **BigInt (cents) nested JSON e:** salesRows `revenueCents/profitCents/poolCents`, campaign `poolCents` … Value 2^53 er niche, tai exact thakar kotha. Payout / sales test e amount ager moto mile kina dekho.
3. **Json field nested:** `formulas.setBy`, `overrides.editedBy` (`seriesInclude` e `true` = shob field) — object hisebe ashe kina (string na).
4. **Float** (candle `o/h/l/c`, manual `value`, `startUnitValue`): Postgres float8 → JSON shortest exact, same value expected.
5. **Nested order:** salesRows `period asc`, campaigns `round asc/desc`, documents `sortOrder` — join e subquery `ORDER BY` diye thake; list order same kina.
6. **Decimal:** `VCommitment.fxRate` kothao nested load hoy na → precision risk nai.
7. **Preview feature:** 6.19.3 e `relationJoins` ekhono preview. Kono query te problem hole oi call e `relationLoadStrategy: 'query'` dao. Puro feature off korte hole generator theke line ta muche [catalog.ts:100](src/modules/browse/catalog.ts:100) er line-o muchte hobe (noile type error).

---

## 9. Ki chalabe (user)

1. `npx prisma generate` — dev server bondho kore (age DLL lock e EPERM hoyechilo).
2. `npx tsc --noEmit` — `relationLoadStrategy` type generate er porei ashe, tai generate er age chalale fail korbe.
3. `npm test`
4. Manual time (deploy er age vs pore, ek-i token, 3–5 bar er median):
   - Investor: `GET /api/legacy/investments`, `GET /api/legacy/investments/:id`, `GET /api/investments` (hidden product ache emon user), `GET /api/companies/:slug`, `POST /api/auth/refresh`
   - Vestora: `GET /v1/opportunities/:slug`, `GET /v1/company/application`
   - Admin: `GET /api/admin/teams`, `GET /api/admin/teams/:id`, `GET /api/admin/teams/rewards`, `GET /api/admin/teams/commissions`, `GET /api/admin/products` (ar `?campaignStatus=live`), `GET /api/admin/deposits`, `GET /api/admin/withdrawals`, `GET /api/admin/investors`, `GET /api/admin/kyc/:investorId`
   - Catalog: restart er por prothom `GET /api/products` (full load — ager motoi thakbe), tarpor kono product edit kore abar `GET /api/products` (per-product reload — fast hobe)
   - Job: payout tick ar sales row save er log time

---

## Appendix — shob relation-load call (query count: ager → porer)

`[ALL]` = to-many, `take` chara · `[take]` = to-many `take` soho · ⚠ = unbounded to-many ache (§3 / §4 e bichar)

| Jayga | Call | Query | Relation |
|---|---|---|---|
| [src/jobs/settlement.ts:109](src/jobs/settlement.ts:109) | `tx.investment.findUniqueOrThrow` | 2 → 1 | product |
| [src/jobs/settlement.ts:151](src/jobs/settlement.ts:151) | `tx.product.findUniqueOrThrow` | 2 → 1 | company |
| [src/modules/admin/finance.ts:100](src/modules/admin/finance.ts:100) | `prisma.product.findMany` | 2 → 1 | company |
| [src/modules/admin/routes.ts:142](src/modules/admin/routes.ts:142) | `prisma.user.findUnique` | 3 → 1 | company, wallet |
| [src/modules/admin/routes.ts:251](src/modules/admin/routes.ts:251) | `prisma.user.findUnique` | 2 → 1 | company |
| [src/modules/admin/routes.ts:353](src/modules/admin/routes.ts:353) | `prisma.user.findUniqueOrThrow` | 2 → 1 | company |
| [src/modules/auth/service.ts:367](src/modules/auth/service.ts:367) | `prisma.refreshToken.findUnique` | 2 → 1 | user |
| [src/modules/browse/catalog.ts:95](src/modules/browse/catalog.ts:95) | `prisma.listedProduct.findMany` | 7 → 7 (full load, `query`) / 1 (ids) | campaigns[ALL], formulas[ALL], manual[ALL], overrides[ALL], salesRows[ALL], company ⚠ |
| [src/modules/browse/catalog.ts:199](src/modules/browse/catalog.ts:199) | `prisma.listedProduct.findMany` | 2 → 1 | campaigns[ALL] ⚠ |
| [src/modules/browse/company.ts:71](src/modules/browse/company.ts:71) | `prisma.listedCompany.findUnique` | 4 → 1 | documents[ALL], products[ALL], products.campaigns[ALL] ⚠ |
| [src/modules/company/routes.ts:107](src/modules/company/routes.ts:107) | `prisma.companyProfile.findMany` | 2 → 1 | user |
| [src/modules/company/routes.ts:124](src/modules/company/routes.ts:124) | `prisma.companyProfile.findUnique` | 2 → 1 | user |
| [src/modules/company/routes.ts:281](src/modules/company/routes.ts:281) | `prisma.companyProfile.findUnique` | 2 → 1 | user |
| [src/modules/company/routes.ts:331](src/modules/company/routes.ts:331) | `tx.companyProfile.update` | 2 → 1 | user |
| [src/modules/company/routes.ts:372](src/modules/company/routes.ts:372) | `prisma.companyProfile.findUnique` | 2 → 1 | user |
| [src/modules/company/routes.ts:436](src/modules/company/routes.ts:436) | `prisma.companyProfile.findUnique` | 2 → 1 | user |
| [src/modules/deposits/routes.ts:96](src/modules/deposits/routes.ts:96) | `prisma.depositRequest.findMany` | 2 → 1 | user |
| [src/modules/invest/admin.ts:221](src/modules/invest/admin.ts:221) | `prisma.listedInvestment.findMany` | 5 → 1 | user, user.kycCheck, product, product.company |
| [src/modules/invest/dto.ts:33](src/modules/invest/dto.ts:33) | `prisma.listedProduct.findMany` | 7 → 1 | campaigns[ALL], formulas[ALL], manual[ALL], overrides[ALL], salesRows[ALL], company ⚠ |
| [src/modules/invest/payout.ts:40](src/modules/invest/payout.ts:40) | `prisma.listedProduct.findUniqueOrThrow` | 6 → 1 | campaigns[ALL], formulas[ALL], manual[ALL], overrides[ALL], salesRows[ALL] ⚠ |
| [src/modules/invest/service.ts:77](src/modules/invest/service.ts:77) | `db.listedProduct.findFirst` | 2 → 1 | campaigns[take] |
| [src/modules/investments/admin.ts:49](src/modules/investments/admin.ts:49) | `prisma.investment.findMany` | 4 → 1 | user, product, product.company |
| [src/modules/investments/admin.ts:149](src/modules/investments/admin.ts:149) | `prisma.investment.findUnique` | 4 → 1 | user, product, product.company |
| [src/modules/investments/admin.ts:222](src/modules/investments/admin.ts:222) | `prisma.investment.findUnique` | 3 → 1 | user, product |
| [src/modules/investments/admin.ts:340](src/modules/investments/admin.ts:340) | `prisma.investment.findUnique` | 3 → 1 | user, product |
| [src/modules/investments/admin.ts:381](src/modules/investments/admin.ts:381) | `prisma.investment.findUniqueOrThrow` | 3 → 1 | product, product.company |
| [src/modules/investments/routes.ts:28](src/modules/investments/routes.ts:28) | `prisma.investment.findMany` | 3 → 1 | product, product.company |
| [src/modules/investments/routes.ts:42](src/modules/investments/routes.ts:42) | `prisma.investment.findFirst` | 3 → 1 | product, product.company |
| [src/modules/investor-wallet/admin.ts:72](src/modules/investor-wallet/admin.ts:72) | `prisma.user.findMany` | 2 → 1 | kycCheck |
| [src/modules/investor-wallet/admin.ts:272](src/modules/investor-wallet/admin.ts:272) | `tx.cryptoWithdrawal.findFirst` | 2 → 1 | user |
| [src/modules/kyc/admin.ts:58](src/modules/kyc/admin.ts:58) | `prisma.user.findUnique` | 2 → 1 | kycCheck |
| [src/modules/kyc/service.ts:44](src/modules/kyc/service.ts:44) | `prisma.user.findUniqueOrThrow` | 2 → 1 | kycCheck |
| [src/modules/notifications/company.ts:138](src/modules/notifications/company.ts:138) | `prisma.campaign.findMany` | 2 → 1 | product |
| [src/modules/notifications/email.ts:79](src/modules/notifications/email.ts:79) | `prisma.notification.findMany` | 3 → 1 | user, user.notificationSettings |
| [src/modules/notifications/jobs.ts:33](src/modules/notifications/jobs.ts:33) | `prisma.campaign.findMany` | 2 → 1 | product |
| [src/modules/products/admin.ts:34](src/modules/products/admin.ts:34) | `prisma.product.findMany` | 2 → 1 | company |
| [src/modules/products/admin.ts:53](src/modules/products/admin.ts:53) | `prisma.product.findUnique` | 2 → 1 | company |
| [src/modules/products/admin.ts:66](src/modules/products/admin.ts:66) | `prisma.product.findUnique` | 2 → 1 | company |
| [src/modules/products/admin.ts:73](src/modules/products/admin.ts:73) | `prisma.product.findUnique` | 2 → 1 | company |
| [src/modules/products/admin.ts:82](src/modules/products/admin.ts:82) | `prisma.product.findUniqueOrThrow` | 2 → 1 | company |
| [src/modules/products/admin.ts:359](src/modules/products/admin.ts:359) | `prisma.investment.findMany` | 2 → 1 | user |
| [src/modules/products/routes.ts:27](src/modules/products/routes.ts:27) | `prisma.product.findMany` | 2 → 1 | company |
| [src/modules/products/routes.ts:51](src/modules/products/routes.ts:51) | `prisma.product.findUnique` | 2 → 1 | company |
| [src/modules/products/routes.ts:67](src/modules/products/routes.ts:67) | `prisma.product.findUnique` | 2 → 1 | company |
| [src/modules/products/shared.ts:125](src/modules/products/shared.ts:125) | `prisma.investment.findMany` | 2 → 1 | user |
| [src/modules/staff/auth.ts:127](src/modules/staff/auth.ts:127) | `prisma.staffChallenge.findUnique` | 2 → 1 | staff |
| [src/modules/staff/auth.ts:180](src/modules/staff/auth.ts:180) | `prisma.staffSession.findUnique` | 2 → 1 | staff |
| [src/modules/staff/auth.ts:238](src/modules/staff/auth.ts:238) | `prisma.staffToken.findUnique` | 2 → 1 | staff |
| [src/modules/staff/auth.ts:289](src/modules/staff/auth.ts:289) | `prisma.staffToken.findUnique` | 2 → 1 | staff |
| [src/modules/staff/content.ts:119](src/modules/staff/content.ts:119) | `prisma.listingQuestion.findFirst` | 2 → 1 | product |
| [src/modules/staff/content.ts:176](src/modules/staff/content.ts:176) | `tx.listingUpdate.findUniqueOrThrow` | 2 → 1 | product |
| [src/modules/staff/content.ts:177](src/modules/staff/content.ts:177) | `tx.listingQuestion.findUniqueOrThrow` | 2 → 1 | product |
| [src/modules/staff/content.ts:214](src/modules/staff/content.ts:214) | `prisma.listedInvestment.findMany` | 2 → 1 | product |
| [src/modules/staff/core.ts:103](src/modules/staff/core.ts:103) | `prisma.staffSession.findUnique` | 2 → 1 | staff |
| [src/modules/staff/deposits.ts:92](src/modules/staff/deposits.ts:92) | `prisma.tronDepositRequest.findUnique` | 3 → 1 | user, user.kycCheck |
| [src/modules/staff/deposits.ts:105](src/modules/staff/deposits.ts:105) | `prisma.tronDepositRequest.findMany` | 3 → 1 | user, user.kycCheck |
| [src/modules/staff/deposits.ts:186](src/modules/staff/deposits.ts:186) | `prisma.walletTransaction.findMany` | 3 → 1 | user, user.kycCheck |
| [src/modules/staff/deposits.ts:193](src/modules/staff/deposits.ts:193) | `prisma.walletTransaction.findFirst` | 3 → 1 | user, user.kycCheck |
| [src/modules/staff/investments.ts:26](src/modules/staff/investments.ts:26) | `prisma.user.findMany` | 2 → 1 | kycCheck |
| [src/modules/staff/investors.ts:33](src/modules/staff/investors.ts:33) | `prisma.user.findFirst` | 2 → 1 | kycCheck |
| [src/modules/staff/investors.ts:144](src/modules/staff/investors.ts:144) | `prisma.user.findMany` | 3 → 1 | kycCheck, investorWallet |
| [src/modules/staff/investors.ts:149](src/modules/staff/investors.ts:149) | `prisma.user.findMany` | 3 → 1 | kycCheck, investorWallet |
| [src/modules/staff/overview.ts:231](src/modules/staff/overview.ts:231) | `prisma.listedInvestment.findMany` | 3 → 1 | user, product |
| [src/modules/staff/overview.ts:232](src/modules/staff/overview.ts:232) | `prisma.listedInvestment.findMany` | 3 → 1 | user, product |
| [src/modules/staff/overview.ts:233](src/modules/staff/overview.ts:233) | `prisma.walletTransaction.findMany` | 2 → 1 | user |
| [src/modules/staff/overview.ts:234](src/modules/staff/overview.ts:234) | `prisma.cryptoWithdrawal.findMany` | 2 → 1 | user |
| [src/modules/staff/overview.ts:271](src/modules/staff/overview.ts:271) | `prisma.campaign.findMany` | 3 → 1 | product, product.company |
| [src/modules/staff/overview.ts:275](src/modules/staff/overview.ts:275) | `prisma.listedInvestment.findMany` | 3 → 1 | user, product |
| [src/modules/staff/products.ts:33](src/modules/staff/products.ts:33) | `db.listedProduct.findFirst` | 4 → 1 | company, campaigns[ALL], documents[ALL] ⚠ |
| [src/modules/staff/products.ts:44](src/modules/staff/products.ts:44) | `db.listedProduct.findMany` | 4 → 1 | company, campaigns[ALL], documents[ALL] ⚠ |
| [src/modules/staff/products.ts:181](src/modules/staff/products.ts:181) | `prisma.campaign.findMany` | 2 → 1 | product |
| [src/modules/staff/products.ts:653](src/modules/staff/products.ts:653) | `prisma.listedProduct.findMany` | 4 → 1 | company, campaigns[ALL], documents[ALL] ⚠ |
| [src/modules/staff/products.ts:658](src/modules/staff/products.ts:658) | `prisma.listedProduct.findMany` | 2 → 1 | campaigns[take] |
| [src/modules/staff/products.ts:670](src/modules/staff/products.ts:670) | `prisma.listedProduct.findMany` | 4 → 1 | company, campaigns[ALL], documents[ALL] ⚠ |
| [src/modules/staff/requests.ts:408](src/modules/staff/requests.ts:408) | `prisma.campaign.findMany` | 2 → 1 | product |
| [src/modules/staff/rounds.ts:124](src/modules/staff/rounds.ts:124) | `prisma.campaign.findMany` | 2 → 1 | product |
| [src/modules/staff/rounds.ts:198](src/modules/staff/rounds.ts:198) | `prisma.campaign.findMany` | 2 → 1 | product |
| [src/modules/staff/sales-rows.ts:180](src/modules/staff/sales-rows.ts:180) | `tx.listedProduct.findUniqueOrThrow` | 6 → 1 | campaigns[ALL], formulas[ALL], manual[ALL], overrides[ALL], salesRows[ALL] ⚠ |
| [src/modules/staff/sales.ts:313](src/modules/staff/sales.ts:313) | `db.listedProduct.findUniqueOrThrow` | 6 → 1 | campaigns[ALL], formulas[ALL], manual[ALL], overrides[ALL], salesRows[ALL] ⚠ |
| [src/modules/staff/sales.ts:392](src/modules/staff/sales.ts:392) | `prisma.listedProduct.findUniqueOrThrow` | 6 → 1 | campaigns[ALL], formulas[ALL], manual[ALL], overrides[ALL], salesRows[ALL] ⚠ |
| [src/modules/staff/settings.ts:229](src/modules/staff/settings.ts:229) | `prisma.campaign.findMany` | 3 → 1 | product, product.company |
| [src/modules/staff/settings.ts:242](src/modules/staff/settings.ts:242) | `prisma.listedProduct.findMany` | 2 → 1 | company |
| [src/modules/staff/settings.ts:247](src/modules/staff/settings.ts:247) | `prisma.listedInvestment.findMany` | 2 → 1 | product |
| [src/modules/staff/settings.ts:329](src/modules/staff/settings.ts:329) | `prisma.campaign.findMany` | 3 → 1 | product, product.company |
| [src/modules/staff/settings.ts:408](src/modules/staff/settings.ts:408) | `prisma.listedProduct.findMany` | 2 → 1 | campaigns[take] |
| [src/modules/staff/treasury.ts:210](src/modules/staff/treasury.ts:210) | `prisma.campaign.findMany` | 2 → 1 | product |
| [src/modules/staff/treasury.ts:281](src/modules/staff/treasury.ts:281) | `prisma.listedProduct.findMany` | 2 → 1 | company |
| [src/modules/staff/unit-values.ts:19](src/modules/staff/unit-values.ts:19) | `tx.listedProduct.findUniqueOrThrow` | 6 → 1 | campaigns[ALL], formulas[ALL], manual[ALL], overrides[ALL], salesRows[ALL] ⚠ |
| [src/modules/staff/walletFlow.ts:35](src/modules/staff/walletFlow.ts:35) | `prisma.walletTransaction.findMany` | 3 → 1 | user, user.kycCheck |
| [src/modules/staff/walletFlow.ts:36](src/modules/staff/walletFlow.ts:36) | `prisma.cryptoWithdrawal.findMany` | 3 → 1 | user, user.kycCheck |
| [src/modules/statements/service.ts:112](src/modules/statements/service.ts:112) | `prisma.user.findUniqueOrThrow` | 2 → 1 | kycCheck |
| [src/modules/statements/service.ts:129](src/modules/statements/service.ts:129) | `prisma.listedInvestment.findMany` | 2 → 1 | product |
| [src/modules/teams/admin.ts:123](src/modules/teams/admin.ts:123) | `prisma.investorTeam.findMany` | 4 → 1 | members[ALL], members.user, members.user.kycCheck ⚠ |
| [src/modules/teams/admin.ts:131](src/modules/teams/admin.ts:131) | `prisma.investorTeam.findMany` | 4 → 1 | members[ALL], members.user, members.user.kycCheck ⚠ |
| [src/modules/teams/admin.ts:167](src/modules/teams/admin.ts:167) | `prisma.investorTeam.findUnique` | 4 → 1 | members[ALL], members.user, members.user.kycCheck ⚠ |
| [src/modules/teams/admin.ts:171](src/modules/teams/admin.ts:171) | `prisma.teamMember.findMany` | 3 → 1 | user, user.kycCheck |
| [src/modules/teams/admin.ts:172](src/modules/teams/admin.ts:172) | `prisma.teamJoinRequest.findMany` | 3 → 1 | user, user.kycCheck |
| [src/modules/teams/admin.ts:177](src/modules/teams/admin.ts:177) | `prisma.listedInvestment.findMany` | 4 → 1 | product, user, user.kycCheck |
| [src/modules/teams/admin.ts:216](src/modules/teams/admin.ts:216) | `prisma.teamCycleMember.findMany` | 3 → 1 | user, user.kycCheck |
| [src/modules/teams/admin.ts:254](src/modules/teams/admin.ts:254) | `prisma.teamCycle.findMany` | 2 → 1 | reward |
| [src/modules/teams/admin.ts:284](src/modules/teams/admin.ts:284) | `prisma.user.findMany` | 2 → 1 | kycCheck |
| [src/modules/teams/benefits.ts:80](src/modules/teams/benefits.ts:80) | `db.teamMember.findUnique` | 2 → 1 | team |
| [src/modules/teams/benefits.ts:112](src/modules/teams/benefits.ts:112) | `prisma.teamMember.findUnique` | 2 → 1 | team |
| [src/modules/teams/benefits.ts:158](src/modules/teams/benefits.ts:158) | `prisma.campaign.findMany` | 2 → 1 | product |
| [src/modules/teams/commission.ts:67](src/modules/teams/commission.ts:67) | `tx.user.findMany` | 6 → 1 | referredBy, teamMember, teamMember.team, teamMember.team.members[take], teamMember.team.members.user |
| [src/modules/teams/commission.ts:278](src/modules/teams/commission.ts:278) | `tx.user.findUnique` | 2 → 1 | teamMember |
| [src/modules/teams/commission.ts:280](src/modules/teams/commission.ts:280) | `tx.teamMember.findUnique` | 3 → 1 | team, user |
| [src/modules/teams/commission.ts:306](src/modules/teams/commission.ts:306) | `prisma.user.findMany` | 3 → 1 | teamMember, teamMember.team |
| [src/modules/teams/commission.ts:344](src/modules/teams/commission.ts:344) | `prisma.teamCommission.findMany` | 3 → 1 | fromUser, team |
| [src/modules/teams/commission.ts:422](src/modules/teams/commission.ts:422) | `prisma.teamCommission.findMany` | 6 → 1 | user, user.kycCheck, fromUser, fromUser.kycCheck, team |
| [src/modules/teams/cycles.ts:376](src/modules/teams/cycles.ts:376) | `tx.investorTeam.findMany` | 2 → 1 | members[ALL] ⚠ |
| [src/modules/teams/progress.ts:57](src/modules/teams/progress.ts:57) | `prisma.teamCycleMember.findMany` | 2 → 1 | user |
| [src/modules/teams/progress.ts:125](src/modules/teams/progress.ts:125) | `prisma.teamCycle.findMany` | 2 → 1 | members[ALL] ⚠ |
| [src/modules/teams/rewards.ts:76](src/modules/teams/rewards.ts:76) | `tx.teamReward.findUnique` | 4 → 1 | team, cycle, shares[ALL] ⚠ |
| [src/modules/teams/rewards.ts:142](src/modules/teams/rewards.ts:142) | `prisma.teamRewardShare.findMany` | 4 → 1 | reward, reward.team, reward.cycle |
| [src/modules/teams/rewards.ts:228](src/modules/teams/rewards.ts:228) | `prisma.teamReward.findMany` | 6 → 1 | team, cycle, shares[ALL], shares.user, shares.user.kycCheck ⚠ |
| [src/modules/teams/rewards.ts:250](src/modules/teams/rewards.ts:250) | `prisma.teamReward.findMany` | 6 → 1 | team, cycle, shares[ALL], shares.user, shares.user.kycCheck ⚠ |
| [src/modules/teams/rewards.ts:280](src/modules/teams/rewards.ts:280) | `prisma.teamReward.findUnique` | 6 → 1 | team, cycle, shares[ALL], shares.user, shares.user.kycCheck ⚠ |
| [src/modules/teams/rewards.ts:309](src/modules/teams/rewards.ts:309) | `prisma.teamReward.findUniqueOrThrow` | 6 → 1 | team, cycle, shares[ALL], shares.user, shares.user.kycCheck ⚠ |
| [src/modules/teams/rewards.ts:317](src/modules/teams/rewards.ts:317) | `prisma.teamReward.findUniqueOrThrow` | 6 → 1 | team, cycle, shares[ALL], shares.user, shares.user.kycCheck ⚠ |
| [src/modules/teams/service.ts:176](src/modules/teams/service.ts:176) | `db.teamMember.findMany` | 2 → 1 | user |
| [src/modules/teams/service.ts:198](src/modules/teams/service.ts:198) | `prisma.teamMember.findMany` | 2 → 1 | user |
| [src/modules/teams/service.ts:233](src/modules/teams/service.ts:233) | `prisma.teamMember.findUnique` | 2 → 1 | team |
| [src/modules/teams/service.ts:234](src/modules/teams/service.ts:234) | `prisma.teamJoinRequest.findMany` | 2 → 1 | team |
| [src/modules/teams/service.ts:251](src/modules/teams/service.ts:251) | `prisma.teamJoinRequest.findMany` | 2 → 1 | user |
| [src/modules/teams/service.ts:328](src/modules/teams/service.ts:328) | `db.user.findFirst` | 2 → 1 | teamMember |
| [src/modules/tron/admin.ts:176](src/modules/tron/admin.ts:176) | `prisma.cryptoWithdrawal.findMany` | 3 → 1 | user, user.kycCheck |
| [src/modules/tron/admin.ts:182](src/modules/tron/admin.ts:182) | `prisma.treasuryTransfer.findMany` | 2 → 1 | wallet |
| [src/modules/tron/admin.ts:658](src/modules/tron/admin.ts:658) | `prisma.cryptoWithdrawal.findUniqueOrThrow` | 3 → 1 | user, user.kycCheck |
| [src/modules/vestora/auth/service.ts:91](src/modules/vestora/auth/service.ts:91) | `prisma.vAuthToken.findUnique` | 2 → 1 | user |
| [src/modules/vestora/company/account.ts:36](src/modules/vestora/company/account.ts:36) | `prisma.vCompanyApplication.findFirst` | 3 → 1 | opportunity, diligence[ALL] ⚠ |
| [src/modules/vestora/company/invitations.ts:19](src/modules/vestora/company/invitations.ts:19) | `prisma.vInvitation.findUnique` | 2 → 1 | application |
| [src/modules/vestora/core/session.ts:131](src/modules/vestora/core/session.ts:131) | `prisma.vSession.findUnique` | 2 → 1 | user |
| [src/modules/vestora/home/live.ts:34](src/modules/vestora/home/live.ts:34) | `prisma.vCommitment.findMany` | 2 → 1 | user |
| [src/modules/vestora/opportunities/routes.ts:116](src/modules/vestora/opportunities/routes.ts:116) | `prisma.vOpportunity.findUniqueOrThrow` | 4 → 1 | quarterlyRevenue[ALL], diligence[ALL], documents[ALL] ⚠ |
| [src/modules/withdrawals/routes.ts:137](src/modules/withdrawals/routes.ts:137) | `prisma.withdrawRequest.findMany` | 2 → 1 | user |
