# Segment 5 Report — Vestora `/v1` (auth, company, home)

> Date: 2026-12-21 · Static code analysis + production `/health` measure · **Implemented 2026-12-21** (dekhun [PERF_SEGMENT_5_IMPLEMENT_GUIDE.md](PERF_SEGMENT_5_IMPLEMENT_GUIDE.md) "Implementation status")
> Scope: `vestora/auth/*` (register, OTP verify/resend, login, logout, forgot, reset), `vestora/core/*` (session, notify, storage, upload), `vestora/company/*` (account, applications, duplicates, invitations), `vestora/home/{live,stats}.ts`, `vestora/analyst.ts`
> Keno alada segment: Segment 2-er scope-e `vestora/` ek line-e chhilo, kintu report-e shudhu `opportunities/catalog.ts`, `opportunities/routes.ts`, `home/routes.ts`, `core/session.ts` dekha hoyechilo. Baki Vestora file kokhono review hoyni, fix plan-eo chhilo na.

## Measured (production, 2026-12-21)

| Ki | Time |
|---|---|
| Render server → DB, ekta `SELECT 1` (`/health` `checks.database.ms`) | **~232–235 ms** |
| Supabase API ping | 265–990 ms |
| Client → Render TCP connect | ~13 ms |
| scrypt hash (N=2^15, r=8, p=3), developer PC | 223 ms (Render CPU-te beshi) |
| `POST /v1/auth/register` (user test) | **5.9 s** |
| `POST /v1/auth/register/{id}/otp/verify`, bhul code (user test) | **1.3 s** |

Ei segment-er shob hisab: **1 RTT ≈ 235 ms**. Mane protita sequential query = ~¼ second. Code-e RTT komano jay, kintu asol karon infra (niche "Infra" dekho).

---

## 🔴 High

### H1. Login: ~11–12 RTT + scrypt (~2.8 s + hash)
- [vestora/auth/service.ts:14-34](src/modules/vestora/auth/service.ts:14) `claimLoginAttempt`: interactive tx = BEGIN → advisory lock → `findUnique` → `upsert` → COMMIT = **5 RTT**
- [service.ts:39](src/modules/vestora/auth/service.ts:39) `vUser.findUnique` = 1 RTT (claim-er por, sequential)
- scrypt verify
- [service.ts:46-47](src/modules/vestora/auth/service.ts:46) `vLoginAttempt.deleteMany` → `vUser.update` = 2 RTT sequential
- [core/session.ts:44-57](src/modules/vestora/core/session.ts:44) `startSession` batch tx = BEGIN → (deleteMany) → create → COMMIT = 3–4 RTT
- **Fix:**
  1. `claimLoginAttempt` ek-ta raw `INSERT ... ON CONFLICT (email) DO UPDATE SET ... RETURNING` (CASE diye stale/lock logic). Row lock-ei atomic, advisory lock lagbe na → **5 → 1 RTT**
  2. `vUser.findUnique` claim-er shathe `Promise.all` (password check claim-er porei hoy, tai security same)
  3. Success-er por `deleteMany` + `update lastLoginAt` + session create independent → `Promise.all` → ~1 RTT
- **Result:** ~12 RTT → ~3–4 RTT (≈ 0.8 s + hash)

### H2. Register: ~8 RTT + scrypt (measured 5.9 s)
- [vestora/auth/routes.ts:31](src/modules/vestora/auth/routes.ts:31) `assertAvailable` = 1 RTT
- [routes.ts:40](src/modules/vestora/auth/routes.ts:40) `hashPassword` sequential (check-er por)
- [registration.ts:86](src/modules/vestora/auth/registration.ts:86) `createRegistration`-e **abar** `assertAvailable` = 1 RTT (duplicate; invite accept path-er jonno rakha)
- [registration.ts:91-110](src/modules/vestora/auth/registration.ts:91) tx = BEGIN → lock → `vOtpSend.findMany` → `vOtpSend.create` → `vRegistration.create` → COMMIT = 6 RTT
- **Fix:**
  1. Duplicate check ek jaygay (createRegistration-e rakho, route theke sorao) → −1 RTT
  2. Check ar hash `Promise.all` → hash time RTT-er shathe overlap
  3. (optional) `vOtpSend` + `vRegistration` insert ek-ta CTE raw insert → −1 RTT
- **Result:** ~8 RTT → ~6 RTT, hash overlap. Code fix ekai ~0.5–0.7 s bachay; baki infra.

### H3. OTP verify (success): ~9–10 RTT; bhul code: 2 RTT (measured 1.3 s)
- [registration.ts:150](src/modules/vestora/auth/registration.ts:150) `pendingRegistration` read = 1 RTT
- [registration.ts:157](src/modules/vestora/auth/registration.ts:157) claim `UPDATE ... RETURNING attempts` = 1 RTT
- [registration.ts:185](src/modules/vestora/auth/registration.ts:185) `activate` tx = BEGIN → updateMany → (company: updateMany + findUniqueOrThrow) → `vUser.create` → COMMIT = 4–6 RTT
- [routes.ts:50](src/modules/vestora/auth/routes.ts:50) `startSession` alada tx = 3–4 RTT
- **Fix:**
  1. Read + claim merge: `UPDATE ... WHERE id AND completedAt IS NULL AND attempts < 5 AND codeExpiresAt > now() AND createdAt > ttl RETURNING *` → 1 RTT. Row na pele tokhon-i (shudhu error path-e) read kore kon error seta bolo
  2. Session create `activate`-er tx-er bhitore (user + session ek-shathe commit) → BEGIN/COMMIT 2 RTT bache
- **Result:** success ~10 → ~6 RTT; bhul code 2 → 1 RTT (implement guide-e hisab thik kora)

---

## 🟠 Medium

### M1. Company application submit: tx-er bhitore ~12 RTT, 2-ta advisory lock dhore
- [company/applications.ts:105-160](src/modules/vestora/company/applications.ts:105): BEGIN → lock → lock → waiting `findFirst` → recent `findFirst` → `staffUser.findUnique` → application `findFirst` → `listedCompany.findMany` → application `findMany` → counter upsert → create → COMMIT ≈ 12 RTT ≈ 2.8 s, lock dhore rakha obosthay. Tar age Turnstile `fetch`.
- **Fix:** duto lock ek `SELECT pg_advisory_xact_lock(a), pg_advisory_xact_lock(b)` (−1); duplicate check gula ek raw query (`EXISTS ... UNION ALL`) → ~6 RTT.

### M2. Website duplicate check = full table scan (`ILIKE '%host%'`)
- [company/duplicates.ts:50-57](src/modules/vestora/company/duplicates.ts:50): `website: { contains, mode: 'insensitive' }` → `listed_companies` ar `vestora_company_applications` duto-i seq scan, tarpor JS-e `websiteKey` compare. `/companies/applications/availability` form-e type korar shomoy call hoy (60/min/IP).
- **Fix (kora hoyeche, guide onujayi):** trigram GIN index (`pg_trgm`, migration 0029) → `ILIKE '%host%'` index use kore, ~O(log N + k); code-e column change nai. (Ager prostab `websiteKey` column + B-tree chhilo; shob write path-e key set + backfill lagto, tai bad.)

### M3. `contactEmail` + `adminStatus`-e index nai
- [duplicates.ts:41](src/modules/vestora/company/duplicates.ts:41) `emailTakenReason`, [applications.ts:110](src/modules/vestora/company/applications.ts:110) waiting lookup: `where contactEmail, adminStatus` → seq scan (availability endpoint-eo).
- **Fix:** `@@index([contactEmail, adminStatus])` on `VCompanyApplication`. **Schema change, permission lagbe.**

### M4. OTP resend: ~8 RTT
- [registration.ts:121-142](src/modules/vestora/auth/registration.ts:121): bahire `pendingRegistration` (shudhu phone janar jonno) + tx BEGIN → lock → read → `findMany` → create → update → COMMIT.
- **Fix:** lock ar phone ek statement-e: `SELECT pg_advisory_xact_lock(hashtext('vs:otp:' || phone)) FROM vestora_registrations WHERE id = $1` → bahirer read lage na (−1 RTT).

### M5. Protita signed-in `/v1` request-e session query (1 RTT = 235 ms)
- [core/session.ts:68](src/modules/vestora/core/session.ts:68): `vSession.findUnique include user`. Segment 2 L7-e "skip" kora hoyechilo (revoke shathe shathe lage). Kintu production **ek instance**, tai in-memory 10 s cache + logout/reset/user update-e local invalidate kora jay.
- **Fix:** abar bhebe dekhar moto; decision user-er.

### M6. Company document upload: sequential steps
- [company/account.ts:109-146](src/modules/vestora/company/account.ts:109): `saveFile` → `findUnique previous` → `upsert` → `deleteFile` → `audit`, shob sequential.
- **Fix (correction):** file kaj local disk (ms), DB RTT shudhu 3 ar `audit`-e `row.id` lage → bastobe ≤1 RTT bache. **Skip.** Dekho [PERF_SEGMENT_5_IMPLEMENT_GUIDE.md](PERF_SEGMENT_5_IMPLEMENT_GUIDE.md).
- ⚠️ Perf na, kintu jhuki: [core/storage.ts:24](src/modules/vestora/core/storage.ts:24) file **local disk**-e rakhe. Render-er disk ephemeral (persistent disk na thakle) → deploy/restart-e upload hariye jabe. Alada decision.

---

## 🟡 Low / best practice

| # | Jayga | Somossa | Fix |
|---|---|---|---|
| L1 | [account.ts:31](src/modules/vestora/company/account.ts:31) | `/company/round` `currentApplication` `diligence` include kore, lage na (Prisma include = extra query) | `/round`-e shudhu `opportunityId` select (−1 RTT) |
| L2 | [account.ts:87](src/modules/vestora/company/account.ts:87) | `DOC_TYPES.map(... rows.find)` O(T·R) | T, R ≤ ~8, prayoghik farak nai; consistency-r jonno `Map` |
| L3 | [service.ts:76](src/modules/vestora/auth/service.ts:76) | Password reset ~8 RTT (rare) | Session check ar token read `Promise.all` |
| L4 | [invitations.ts:46](src/modules/vestora/company/invitations.ts:46) | Invite accept = invite read (include = 2 query) + H2-er register path | H2 fix-ei thik hobe |
| L5 | [home/live.ts](src/modules/vestora/home/live.ts) / [home/stats.ts](src/modules/vestora/home/stats.ts) | — | Thik ache: 5 s / din-e ekbar cache, query `Promise.all`, `(status, fundedAt)` index ache |
| L6 | [analyst.ts](src/modules/vestora/analyst.ts) | — | CLI script, request path-e na |

---

## Algorithm / Big O

| Kaj | Ekhon | Complexity | Better | Complexity |
|---|---|---|---|---|
| Login attempt count | advisory lock + read + upsert | O(1), 5 RTT | `INSERT ... ON CONFLICT ... RETURNING` | O(1), 1 RTT |
| OTP verify | read → claim update | O(1), 2 RTT | ek conditional `UPDATE ... RETURNING` | O(1), 1 RTT |
| Hourly SMS limit | `(phone, sentAt)` index, `take 5` | O(log N) | — | thik ache |
| Website duplicate | `ILIKE '%host%'` + JS compare | **O(N)** seq scan ×2 table | normalized key + index | O(log N) |
| Email duplicate (application) | `contactEmail` no index | **O(N)** | composite index | O(log N) |
| Company documents list | `rows.find` per type | O(T·R), T,R ≤ 8 | `Map` | O(T+R) |
| Live feed merge | 3+3 event sort | O(1) | — | thik ache |
| Stats funnel | `checks.find` per stage | O(S·C), S,C ≤ 6 | — | thik ache |

---

## N+1 status

Vestora-te **Prisma loop-er bhitore nai** (N+1 nai). Somossa hocche **sequential round trip** — protita request-e beshi query ek-er por ek, ar 1 RTT = 235 ms.

| Request | Ekhon query/RTT | Fix-er por | Ekhon @235 ms |
|---|---|---|---|
| Register | ~8 + scrypt | ~6, hash overlap | ~1.9 s + hash |
| OTP verify (success) | ~9–10 | ~6 | ~2.2 s |
| OTP verify (bhul code) | 2 | 1 | ~0.5 s |
| OTP resend | ~8 | ~7 | ~1.9 s |
| Login | ~11–12 + scrypt | ~3–4 + scrypt | ~2.7 s + hash |
| Any signed-in GET (session) | 1 + route | 0 (cache hit) + route | +0.24 s |
| Company application submit | ~12 (lock dhore) | ~6 | ~2.8 s |
| `/company/application` | session 1 + ~3 + 1 | — | ~1.2 s |

---

## Infra (asol karon — code fix-er cheye boro labh)

1. **Render region:** DB Mumbai (ap-south-1), kintu ek `SELECT 1` = 235 ms → server onek dure. Render service **Singapore**-e nile RTT ~40–60 ms hobe; upore-r protita number ~4–5 gun kombe. (Dashboard/infra, user korben.)
2. **`DATABASE_URL`:** 5432 session pooler, `pgbouncer=true` bad (Segment 1 H1, ekhono baki thakle).
3. **CPU:** scrypt PC-te 223 ms; Render-er choto CPU-te beshi. Hash parameter OWASP minimum-e, komano uchit na; plan-er CPU baranor kotha.

## Fix priority

1. Infra 1–2 (user, env/dashboard)
2. H1 login, H3 verify, H2 register (code, schema change nai)
3. M4 resend, M1 application tx, M6 upload
4. M2, M3 index/column (**schema, permission lagbe**)
5. M5 session cache (decision)
6. Low

## Verify korte (user chalaben)

- Fix-er por API client theke `POST /v1/auth/register`, `.../otp/verify`, `POST /v1/auth/login` abar pathan, time dekhen
- `GET /health` → `checks.database.ms` (region thik hole < 60 ms)
- Test: `npm test` (vestora auth test thakle oigula)
