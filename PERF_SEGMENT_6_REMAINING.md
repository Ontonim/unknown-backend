# Perf Segment 6: baki file (Segment 1–5 e kono report e naam ashe nai)

> **Status (implement hoyechhe):** H1, H2, H3, M1 (cache chhara), M2, M3, M4, L1, L3 code e bosano. 🔒 index duita (audit action, products atRisk) user approve korechhen: migration 0030. Baki: L2 (optional), 🔒 relationJoins. M1 cache: user bolechhe lagbe na (admin sob shomoy taja number dekhbe). Test chalano hoy nai; nicher "Implement status" dekhun.
> 1 DB RTT (Render → Supabase Mumbai) ≈ **235ms** (`/health` e mapa). BSC/TRON RPC call alada network call, protita ~150–500ms (timeout 15s).

## Scope: ki ki pora hoyechhe (puro file, line by line)

| File | Line | Route | Live naki legacy |
|---|---|---|---|
| `modules/company/routes.ts` | 547 | `/api/legacy/company`, `/api/legacy/admin/companies` | **Legacy** (BDT) |
| `modules/admin/finance.ts` | 129 | `/api/legacy/admin/finance` | **Legacy** |
| `modules/products/company.ts` | 211 | `/api/legacy/company/products` | **Legacy** |
| `modules/products/routes.ts` | 127 | `/api/legacy/products` | **Legacy** |
| `modules/products/shared.ts` | 135 | (helper) | **Legacy** |
| `modules/deposits/routes.ts` | 181 | `/api/deposits`, `/api/legacy/admin/deposits` | BDT deposit (mounted ache) |
| `modules/investments/routes.ts` | 114 | `/api/legacy/investments`, `/api/legacy/portfolio` | **Legacy** |
| `modules/auth/codes.ts` | 95 | 2-step login, password reset, `/api/me` settings | **Live** |
| `modules/kyc/service.ts`, `kyc/routes.ts` | 211 | `/api/kyc` | **Live** |
| `modules/chain/reserve.ts`, `keys.ts`, `stamp.ts`, `bsc.ts` | 461 | deposit, payout, watcher, treasury | **Live** |
| `modules/investor-wallet/provider.ts` | 143 | (provider stub) | Live |
| `modules/telegram/links.ts` | 64 | Telegram bot | Live |
| `modules/staff/files.ts`, `staff/corrections.ts` | 194 | `/api/company/files`, `/api/public-files`, correction | **Live** |
| `modules/teams/routes.ts` | 253 | `/api/teams` (logic service e, Segment 4 e dekha) | **Live** |
| `modules/notifications/routes.ts`, `profile/routes.ts` | 76 | `/api/notifications`, `/api/me` | **Live** |

Shathe related je file gulo khule dekhte hoyechhe: `wallet/service.ts` (moveFunds = 3 RTT), `chain/deposits.ts` (chainMismatch er caller), `chain/payout.ts`, `lib/settings.ts` (`getEmergency` cache e ache, 0 RTT), `prisma/schema.prisma` (index), `app.ts` (kon route live).

> **Legacy note:** `/api/legacy/*` route gulo purono BDT system er. Frontend jodi egula ar use na kore, tahole M1–M4, L1 fix korleo user kono parthokko dekhbe na. Egula korar age confirm korte hobe egula ekhono use hoy kina.

## Findings

### H1. `auth/codes.ts` `redeemCode`: 3 RTT (sothik code), 3 RTT (bhul code) · Live
Eta 2-step login (`/api/auth/login/2fa`), password reset ar `/api/me` 2FA chalu/bondho e use hoy.
- **Ekhon:** `findFirst` (porha) → `updateMany` (attempts +1) → bhul hole `findUniqueOrThrow` (attempts porha) / thik hole `updateMany` (usedAt). Protita alada RTT.
- **Notun:** ekta conditional `updateManyAndReturn`. Ekhane sob shorto ekshathe thake: id, purpose, userId, usedAt null, voidedAt null, attempts < max, expiresAt > now. Er sathe `attempts + 1` hoy ar row ferot ashe. Row na ashlei shudhu tokhon kon error dite hobe seta bujhte 1 ta porha lage. Bhul code hole `attemptsLeft` ferot asha row thekei pawa jay.
- **Fol:** sothik code 3 → **2 RTT**, bhul code 3 → **1 RTT** (~470ms / ~235ms kombe).
- `sendSecurityCode`: `findMany` e `take` nai. Rate limit er jonno row kom thake, tobe `take: limit` dile shima pakka hoy. RTT same thake.

### H2. Investor deposit: `chainMismatch` ar deposit check gulo ek er por ek · Live
- `stamp.ts` `chainMismatch()` protibar 1 RTT ney (`app_settings` porha). Eta chole deposit start, deposit submit, `payoutProblem`, `autoSend`, tron admin ar protita watcher tick e. Kintu value ta process cholakalin bodlay na.
- `chain/deposits.ts` `assertCanDeposit`: `assertNotFrozen` (1) → `getEmergency` (cache, 0) → `chainMismatch` (1) → `networkSetting` (1). Egula ekta arekta r upor nirbhor kore na, tobuo ek er por ek chole. `startDeposit` e er pore `depositWallets` (1) ar `tokenUser` (1) chole.
- **Notun:** `chainMismatch` e 60s "match" cache (mismatch kokhono cache hobe na). Check gulo `Promise.all` e.
- **Fol:** deposit start ~5 → **1 RTT** (~0.9s kombe). Submit, payout ar watcher e protibar −1 RTT.

### H3. `chain/bsc.ts`: RPC call ek er por ek · Live (deposit submit e investor opekkha kore)
- `lookupBscTx`: `eth_getTransactionReceipt` → `eth_blockNumber` (`confirmed`) → `eth_getBlockByNumber` (`blockTime`). Mot **3 ta sequential RPC**, protita ~150–500ms. Kintu `eth_blockNumber` receipt er upor nirbhor kore na.
- **Notun:** receipt ar blockNumber `Promise.all` e. RPC log e `blockTimestamp` thakle `blockTime` call lagbe na.
- **Fol:** RPC depth 3 → **1–2** (~0.2–0.5s kombe protita BEP20 submit e).
- `outcome()` e o eki jinis: receipt → blockNumber → parallel kora jay.
- `transfersFromLogs` (watcher): loop e protita notun block er jonno `await blockTime(n)` ek er por ek chole (**RPC N+1**, cache ache). Notun: alada alada block number ber kore 10 ta kore parallel fetch. Depth B → ⌈B/10⌉. Eta background job, API response e prabhab nai.
- TRC20 er `tron/client.ts` ei list e nai. Okhane o eki pattern thakle eki fix lagbe (alada kore dekhte hobe).

### M1. `admin/finance.ts`: full table aggregate protibar · Legacy admin
- `/summary`: `ledgerEntry.groupBy(type)` **puro ledger table** scan kore (O(L), ledger shudhu barte thake). Er sathe `wallet.aggregate` (O(W)) ar `product.aggregate` (O(P)). Promise.all e chole, tai 1 RTT, kintu DB kaj data barar sathe linear vabe bare.
- `/dashboard`: 9 ta parallel aggregate (`investment.groupBy(productId)` = O(I) full scan). `atRisk` `findMany` er `select company` alada query, tai +1. Er pore **sequential** `topProducts` findMany (+1). Depth **3 RTT**.
- **Notun:** (a) top products ek ta raw `JOIN … GROUP BY … LIMIT 5` query, Promise.all er bhitore: depth 3 → **2**. (b) Response 30s cache (`lib/cache`, response e Date nai, tai JSON safe): repeat load **0 RTT**, O(L+I) → O(1). ⚠️ Admin 30s purono number dekhbe, tai eta apnar decision.
- `/users/:id/wallet`: user → wallet → ledger, 3 ta sequential → `Promise.all` **1 RTT**.
- `/audit`: `action` filter er index nai. Rare action hole `createdAt` index ulta scan kore puro log porte pare (O(N)). 🔒 `(action, createdAt DESC)` index.

### M2. `products/company.ts` + `shared.ts`: company + product dui alada query · Legacy
- `ownProduct`: `companyProfile.findUnique` → `product.findFirst` = 2 RTT. **Notun:** `product.findFirst({ where: { id, company: { userId } } })` = **1 RTT**.
- `POST /:id/submit`: `approvedCompany` (1) + `ownProduct` (2) = 3 sequential → `Promise.all([approvedCompany, ownProduct])` = **1**.
- `productFinance`: Promise.all (3) → tarpor **sequential** `groupBy(userId)`, jeta product er **shob distinct userId memory te ane** shudhu `.length` gunte (O(U) data transfer). **Notun:** `COUNT(DISTINCT "userId")` raw query Promise.all er bhitore: 2 → **1 RTT**, memory O(U) → O(1).
- `GET /:id`: ownProduct (2) + productFinance (2) = 4 → ownProduct ar finance query `Promise.all` = **1 RTT**.
- `PATCH /:id`: ownProduct (2) + `updateMany` + `findUniqueOrThrow` = 4 → ownProduct (1) + `updateManyAndReturn` (1) = **2**.
- `GET /`: company → products = 2 → `where: { company: { userId } }` = **1**.

### M3. `company/routes.ts` admin · Legacy
- `GET /admin/companies/:id`: Promise.all er **pore** alada `product.count({ atRisk })` (+1). Eta Promise.all e dhukale 4 → **3 RTT**.
- `PATCH /admin/companies/:id`: registrationNo, username ar mobile clash check **ek er por ek** (0–3 RTT). Tarpor tx (5). Tarpor session revoke. Shesh e abar `findUniqueOrThrow + include` (2). **Notun:** clash check `Promise.all` (1). Tx er bhitore `update` e `include: { user }` dile shesher refetch bad. Worst ~13 → **~9 RTT**.
- `transition` (approve/reject/suspend): tx = BEGIN, updateMany, audit, findUnique, COMMIT (5). `updateManyAndReturn` dile 5 → **4**.
- List: `name contains insensitive` seq scan kore, kintu table choto ar admin only, tai **skip**. `username contains` e trigram index (0028) ache.

### M4. `deposits/routes.ts` approve/reject: `updateMany` + `findUniqueOrThrow` · BDT/legacy admin
- Approve tx: BEGIN, updateMany, findUniqueOrThrow, moveFunds (upsert + ledger = 2), audit, COMMIT = 7. `updateManyAndReturn` dile **6**. Reject 5 → **4**. (Ei pattern ta codebase e already ache: `auth/sessions.ts`, `kyc/service.ts`.)

### Low
- **L1** `investments/routes.ts` portfolio: `findMany ACTIVE take 5000` sob column ane. `accrualAt` je field lage shudhu sheigulo `select` korle data kome. O(A) loop to lagbei. Legacy.
- **L2** `chain/reserve.ts` `claimReserveTx`: tx e lock er por 3 ta sequential porha (walletTransaction, platformLedgerEntry, unmatchedDeposit). Ek raw query te 3 ta subquery dile 4 → **2 RTT**. Admin action, khub kom hoy.
- **L3** `telegram/links.ts` `redeemCode`: `activeAdmin` ar `allLinks` sequential → `Promise.all` (−1). `linkOf` shob link porte → `findUnique({ key: PREFIX+staffId })`, O(L) → O(1). Data khub choto.
- **L4** 🔒 `products.atRisk` e index nai (`dashboard`, company detail). Partial index `WHERE "atRisk"` dile O(P) → O(k). Product table choto, tai priority kom.
- **L5** `products/routes.ts` list: `include company` alada query (+1). `title`/`company.name` ILIKE seq scan. Legacy marketplace, tai **skip**.

### Kono somossa nai (pora hoyechhe)
- `profile/routes.ts`: user ar `getEmergency` (cache) `Promise.all` e, 1 RTT.
- `notifications/routes.ts`: list e `(userId, createdAt, id)` index ache, cursor pagination; read = 1 `updateMany`.
- `kyc/service.ts`, `kyc/routes.ts`: `whileEditable` ek statement e row lock ar status ney (`updateManyAndReturn`); photo `Promise.allSettled` e parallel. Submit ~6 RTT, tobe lock er jonno dorkar. `kyc/routes.ts` e kono **external** network call nai, ja ache ta client er upload.
- `staff/files.ts`: `ownFiles` Map diye O(1); upload tx 4 RTT. Public file 1 query + 1 din cache header.
- `staff/corrections.ts`: admin correction, tx er bhitore sales-rows/unit-values (Segment 3–4 e dekha) e jay. Kono loop query nai.
- `teams/routes.ts`: shudhu service e delegate kore (Segment 4). `writer` middleware 1 RTT (`assertNotFrozen`), eta dorkar.
- `chain/keys.ts`: payout key porha 1 RTT, shudhu pathanor shomoy lage. Thik ache.
- `investor-wallet/provider.ts`: asole **kono network call nai**. `chainProvider` stub, ar `testProvider` production e bondho.
- `products/routes.ts` invest: race safe conditional `updateMany`. Tx ~7 RTT, kintu taka move er jonno dorkar.

## Big O + method table

| Jayga | Ekhon method | Notun method | RTT | Time (Big O) |
|---|---|---|---|---|
| H1 `redeemCode` | read → claim → read/mark | ek conditional `updateManyAndReturn` (claim + porha) | thik 3→2, bhul 3→1 | O(1) PK, same |
| H2 `chainMismatch` | protibar DB porha | 60s in-memory "ok" cache | 1→0 | O(1) |
| H2 `assertCanDeposit`/`startDeposit` | 5 ta sequential check | `Promise.all` | 5→1 | same |
| H3 `lookupBscTx` | 3 sequential RPC | receipt ‖ blockNumber, log timestamp | RPC 3→1–2 | same |
| H3 `transfersFromLogs` | loop e `await blockTime` (RPC N+1) | unique block → 10 ta kore parallel | depth B→⌈B/10⌉ | O(B) call, same |
| M1 `/summary` | full table aggregate protibar | 30s response cache | 1→0 (hit) | O(L+W+P) → O(1) hit |
| M1 `/dashboard` | groupBy → sequential `findMany` | raw JOIN + LIMIT 5, parallel + cache | 3→2 (hit 0) | O(I+P) → O(1) hit |
| M1 `/users/:id/wallet` | 3 sequential | `Promise.all` | 3→1 | same |
| M1 `/audit` action filter | createdAt index ulta scan + filter | 🔒 `(action, createdAt)` index | same | O(N) → O(log N + k) |
| M2 `ownProduct` | company → product | relation filter, ek query | 2→1 | O(log N) |
| M2 `productFinance` investorCount | `groupBy(userId)` sob id memory te | `COUNT(DISTINCT)` parallel | 2→1 | transfer O(U)→O(1) |
| M2 `GET /:id`, submit, PATCH, list | sequential | `Promise.all` / `updateManyAndReturn` | 4→1, 3→1, 4→2, 2→1 | same |
| M3 company detail / PATCH / transition | sequential count, clash, refetch | parallel, include in update, `updateManyAndReturn` | 4→3, ~13→~9, 5→4 | same |
| M4 deposit approve/reject | `updateMany` + `findUnique` | `updateManyAndReturn` | 7→6, 5→4 | same |
| L3 `linkOf` | sob link porha + `find` | `findUnique` by key | 1→1 | O(L) → O(1) |
| L4 `atRisk` filter | seq scan | 🔒 partial index | same | O(P) → O(k) |

## N+1 status
- **DB N+1: nai.** Ei file gulor kono jaygay loop er bhitore Prisma call nai. `teams/routes.ts` er `for` loop shudhu route register kore, `newLinkCode` er loop shudhu memory Map e chole.
- **Network N+1: 1 ta.** `bsc.ts` `transfersFromLogs` e protita notun block er jonno loop er bhitore `await blockTime(n)` (RPC). Cache ache, tobe miss hole calls ek er por ek chole (H3).
- **Hidden extra query:** Prisma nested `include`/`select` relation protita level e **alada query** chalay (relationJoins chalu nai). Jemon `investments` list e `productInclude` (investment → product → company) = 3 ta sequential query. Shob jaygay thik korte `previewFeatures = ["relationJoins"]` + `relationLoadStrategy: 'join'` lagbe. 🔒 Eta config change, puro app e prabhab porbe, tai apnar permission lagbe.

## Perf er bahire, chokhe porechhe (permission chhara kichu korbo na)
- `company/routes.ts` reset-password: auto password `Reset@` + 6 digit (900k combination), response e ferot jay. Admin only, tobe durbol.
- CLAUDE.md "no silent catch": `teams/routes.ts:182` `deleteFile(old).catch(() => undefined)` ar `chain/keys.ts:102` `payoutKeyInfo` `catch { return null }`.
- CLAUDE.md money rule: `investments/routes.ts:91` `BigInt(Math.round(wallet.total * 100))`, taka float e giye abar poisha te fire ashe.
- `deposits/routes.ts` create: pending count check atomic na. Dui ta request ekshathe ashle 10 er beshi pending hote pare (shamanno).

## Fix priority
1. **H1** (login 2FA / reset, live, schema change nai)
2. **H2** (investor deposit start, live)
3. **H3** (BEP20 submit, live)
4. Legacy ekhono use hole: **M2 → M1 → M3 → M4**
5. Low: L1–L3. 🔒 L4, M1-audit index, relationJoins: permission lagbe.

Implement guide: [PERF_SEGMENT_6_IMPLEMENT_GUIDE.md](PERF_SEGMENT_6_IMPLEMENT_GUIDE.md)

---

## Implement status

| # | File | Ki kora holo | RTT / RPC | Guide theke parthokko |
|---|---|---|---|---|
| H1 | `auth/codes.ts` | `redeemCode`: ek `updateManyAndReturn` e claim + row; failure hole `redeemFailure` ekbar pore karon bole. `sendSecurityCode` e `take: limit` | thik 3→2, bhul 3→1 | nai |
| H2 | `chain/stamp.ts`, `chain/deposits.ts` | Notun `chainMismatchCached()` (60s "ok" cache, mismatch kokhono cache hoy na). Deposit start/submit e eta use hoy. `assertCanDeposit` ar `startDeposit` `Promise.all` e | start 5→1, submit −1 | **Cache shudhu deposit (taka dhoka) path e.** Payout, withdraw, reserve, watcher, admin ager moto protibar DB dekhe. Karon: `scripts/e2e-wallet-telegram.ts` mid-run e stamp bodle shathe shathe `wrong_chain` asha kore, ar taka berono path e 60s deri nirapod na |
| H3 | `chain/bsc.ts` | `lookupBscTx`: receipt ‖ `eth_blockNumber`, log er `blockTimestamp` thakle block chawa nai. `warmBlockTimes` 10 ta kore parallel | RPC depth 3→1–2; watcher B→⌈B/10⌉ | `outcome()` (background payout check) **bodlano hoy nai**: receipt null hole extra call noshto hoy, ar keu opekkha kore na |
| M1 | `admin/finance.ts` | Top products raw JOIN (Promise.all er bhitore); `/users/:id/wallet` `Promise.all` | dashboard 3→2, wallet 3→1 | 30s cache **bad**: user er decision, admin taja number dekhbe |
| M2 | `products/shared.ts`, `products/company.ts` | `financeRows` + `financeOf` (`COUNT(DISTINCT)`); `ownProduct` relation filter; list relation filter; PATCH `updateManyAndReturn`; submit `Promise.allSettled` (error kram same); fund-repayment parallel | GET /:id 4→1, submit 3→1, PATCH 4→2, list 2→1 | nai. `productFinance` ekhono export, `products/admin.ts` use kore |
| M3 | `company/routes.ts` | GET /:id `atRisk` count Promise.all e; PATCH clash check parallel, user age update kore company update `include` diye ferot; `transition` `updateManyAndReturn` | 4→3, ~13→~9, 5→4 | nai |
| M4 | `deposits/routes.ts` | `claimPending()` helper (`updateManyAndReturn`), approve/reject duita-i use kore | 7→6, 5→4 | Duplicate code ek helper e |
| L1 | `investments/routes.ts` | portfolio `findMany` e `select` (6 field) | RTT same, data kom | nai |
| L2 | `chain/reserve.ts` | **Kora hoy nai** | — | Labh kom, raw SQL e table naam jhuki; optional rakha holo |
| L3 | `telegram/links.ts` | `redeemCode` e `Promise.all([activeAdmin, allLinks])`; `linkOf` `findUnique` | −1; O(L)→O(1) | nai |
| — | `tron/client.ts` | Check kora holo, kichu bodlano lage nai | `lookupTronTx` thik path e 1 call | — |
| 🔒 M1-audit | `schema.prisma`, `migrations/0030_segment6_indexes` | `audit_logs (action, createdAt DESC, id DESC)` B-tree | RTT same | user approve korechhen. `action startsWith` (staff audit) e B-tree LIKE e kaj nao korte pare (collation), equality filter e kaj kore |
| 🔒 L4 | `migrations/0030_segment6_indexes` | `products ("companyId") WHERE "atRisk"` partial index | RTT same, O(P)→O(k) | Prisma schema partial index bole na, tai project er niyom moto shudhu SQL e, schema e comment |

**Big O / algorithm shift (implement er por):**
| Jayga | Age | Ekhon |
|---|---|---|
| Code claim | read → update → read: O(1) × 3 query | conditional UPDATE … RETURNING: O(1) × 1 |
| investorCount | `groupBy(userId)`: O(U) row JS e | `COUNT(DISTINCT)`: DB te, 1 row |
| Top products | groupBy + `findMany` + `Array.find` loop e (O(5×5)) | JOIN + GROUP BY, ek query |
| BSC block time | B ta sequential RPC | ⌈B/10⌉ parallel round, `Set` diye dedupe |
| `linkOf` | sob link porha + `find`: O(L) | primary key lookup: O(1) |

**N+1:** watcher er BSC RPC N+1 thik hoyechhe. DB te kono loop-query nai.

**Apni chalaben:**
- `npx tsc --noEmit`
- `npm test` (`chain.test.ts` e BSC lookup/logs test ache)
- `npx prisma migrate deploy` (0030 index)
- E2E: `scripts/e2e-wallet-telegram.ts` (wrong network part ta H2 er jonno important)
- Manual: 2-step login (thik/bhul ×5/expired), password reset, 2FA chalu/bondho, deposit start + BEP20 TXID submit, legacy company product GET/PATCH/submit, BDT deposit approve/reject (double click → 409)
