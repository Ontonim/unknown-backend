# Segment 5 Implement Guide — Vestora `/v1`

> Date: 2026-12-21 · Source: [PERF_SEGMENT_5_VESTORA.md](PERF_SEGMENT_5_VESTORA.md) · **Implemented 2026-12-21** (niche "Implementation status")
> Measure: production-e 1 DB round trip (RTT) ≈ **235 ms**. Tai ei segment-e "speed" mane mainly **RTT komano**.

## Kibhabe porben

- **Big O** = DB/CPU-te kaj koto barbe data barle (N = table-er row).
- **RTT** = request-e koto-ta query ek-er por ek jay. Ekhane O(1) query-o 235 ms, tai 10 ta O(1) query = 2.35 s.
- Protita fix: **Ekhon** (method, RTT, Big O) → **Notun** (method, RTT, Big O) → file/code → jhuki → test.
- 🔒 = permission lagbe (schema/config/behaviour change, CLAUDE.md rule 1).

## Summary

| # | Kaj | Ekhon method | Notun method | RTT | Big O |
|---|---|---|---|---|---|
| H1 | Login | advisory lock tx + read + upsert, tarpor sequential writes | ek `INSERT … ON CONFLICT … RETURNING` + `Promise.all` | ~12 → ~3–4 | O(log N) protita, same |
| H2 | Register | check → hash → abar check → 6-RTT tx | check ‖ hash parallel, duplicate check bad | ~8 → ~6 (+hash overlap) | O(log N), same |
| H3 | OTP verify | read → claim → activate tx → alada session tx | ek conditional `UPDATE … RETURNING *`, session activate tx-e | success ~10 → ~6, bhul code 2 → 1 | O(log N), same |
| M4 | OTP resend | bahire read + tx | lock statement-ei phone khoja | ~8 → ~7 | O(log N), same |
| M1 | Company apply | 2 lock + 6 check query, tx-er bhitore | 1 lock statement + 1 conflict query | ~12 → ~6 | M2/M3-er por O(log N) |
| M2 🔒 | Website duplicate | `ILIKE '%host%'` seq scan ×2 table | trigram GIN index | 2 (same) | **O(N) → ~O(log N + k)** |
| M3 🔒 | Email duplicate | `contactEmail` index nai, seq scan | `(contactEmail, adminStatus)` B-tree | same | **O(N) → O(log N)** |
| M5 🔒 | Session lookup | protita request-e DB | 10 s in-memory `Map` cache | 1 → 0 (hit) | O(log N) → O(1) |
| L1 | `/company/round` | `include` (3 query) | `select` (1 query) | 3 → 1 | same |
| L2 | Document list | `rows.find` per type | `Map` | 0 | O(T·R) → O(T+R) |
| L3 | Password reset | session ‖ token sequential | `Promise.all` | 8 → 7 | same |
| M6 | Doc upload | — | **skip** (niche dekho) | — | — |

**Order:** H3 → H1 → H2 → M4 (schema chhara, sobcheye beshi labh) → M3, M2 🔒 → M1 → L1–L3 → M5 🔒 (decision).
**Infra (code-er cheye boro labh, user korben):** Render service Singapore region-e (RTT 235 → ~50 ms), `DATABASE_URL` 5432 session pooler, `pgbouncer=true` bad.

---

## H3. OTP verify — read + claim merge, session activate tx-e

**File:** [vestora/auth/registration.ts](src/modules/vestora/auth/registration.ts) (`verifyCode`, `activate`), [vestora/core/session.ts](src/modules/vestora/core/session.ts), [vestora/auth/routes.ts:47](src/modules/vestora/auth/routes.ts:47)

### Ekhon
```
pendingRegistration (findUnique)              1 RTT
attempts/expiry check (JS)
UPDATE attempts+1 … RETURNING attempts        1 RTT
otpMatches (JS)
activate: BEGIN, updateMany, vUser.create, COMMIT     4 RTT (company invite: +2)
startSession: BEGIN, (deleteMany old), create, COMMIT 3–4 RTT
= success ~9–10 RTT (~2.2 s) · bhul code 2 RTT (~0.5 s)
```
Big O: protita query primary key / unique index → O(log N).

### Notun
1. **Read + claim ek query.** Shob shorto `WHERE`-e, puro row `RETURNING *`. Row-ta claim-er shomoy-er, tai resend-er shathe race nai (ager `codeHash = r.codeHash` shorto-r dorkar nai).
```ts
const now = new Date();
const [row] = await prisma.$queryRaw<VRegistration[]>`
  UPDATE "vestora_registrations" SET "attempts" = "attempts" + 1
  WHERE "id" = ${id} AND "completedAt" IS NULL AND "attempts" < ${OTP_MAX_ATTEMPTS}
    AND "codeExpiresAt" > ${sqlUtc(now)}
    AND "createdAt" > ${sqlUtc(addSeconds(now, -REGISTRATION_TTL_SEC))}
  RETURNING *`;
if (!row) throw await verifyFailure(id); // shudhu error path: pendingRegistration → locked / expired / not found (ager message same)
if (!otpMatches(row.codeHash, id, PURPOSE, code)) {
  if (row.attempts >= OTP_MAX_ATTEMPTS) throw await lockedError(row);
  throw new ApiError(400, 'otp_invalid', 'That code is not right.', { attemptsLeft: OTP_MAX_ATTEMPTS - row.attempts, fields: { code: 'That code is not right.' } });
}
```
   - Raw SQL-e Date shobsomoy `sqlUtc()` (column `timestamp` UTC, [core/format.ts:8](src/modules/vestora/core/format.ts:8)).
   - `verifyFailure`: `pendingRegistration` (not found throw kore) → `attempts >= max` hole `lockedError` → na hole `otp_expired` 410. Ager order (attempts check age, expiry pore) rakho.
2. **Session activate tx-er bhitore.** `session.ts`-e `startSession` dui bhag:
   - `sessionDraft(req, remember)` → `{ token, oldTokenHash, data: { tokenHash, remember, expiresAt, ip, userAgent } }` (DB call nai)
   - `setSessionCookie(res, token, remember)`
   - `startSession` nijeo ei duita use korbe (login path same thake)
   `activate(r, draft)`: user id `newId('usr')` age banao, tarpor tx-e `vUser.create` → (`oldTokenHash` thakle `vSession.deleteMany`) → `vSession.create({ data: { ...draft.data, userId } })`. Route: `const user = await verifyCode(id, code, draft); setSessionCookie(res, draft.token, false);`

### Result
- Success: 1 + (BEGIN, updateMany, user create, session create, COMMIT) = **~6 RTT** (~1.4 s). Bhul code: **1 RTT**.
- Big O same (O(log N)); labh shudhu RTT-e.
- Bonus: user + session ek-shathe commit, majhe crash hole "account ache, session nai" obostha hoy na.

### Jhuki / check
- Expired code-e attempt kome na (ager moto) — `WHERE`-e expiry thakay row update hoy na. ✅
- Parallel 6-ta request: `attempts < max` shorto row lock-e serialize hoy, 5-tar beshi claim hoy na. ✅
- **Test:** bhul code ×5 → 423 `otp_locked`; expired → 410; thik code → 200 + cookie; resend-er por purono code → 400.

---

## H1. Login — advisory lock bad, ek upsert statement

**File:** [vestora/auth/service.ts:14-48](src/modules/vestora/auth/service.ts:14), [vestora/auth/routes.ts:60](src/modules/vestora/auth/routes.ts:60)

### Ekhon
```
claimLoginAttempt tx: BEGIN, pg_advisory_xact_lock, findUnique, upsert, COMMIT   5 RTT
vUser.findUnique                                                                1 RTT
scrypt verify                                                                   CPU
vLoginAttempt.deleteMany → vUser.update                                         2 RTT
startSession: BEGIN, (deleteMany), create, COMMIT                               3–4 RTT
= ~11–12 RTT (~2.7 s) + hash
```

### Notun
1. **Claim = ek statement.** `ON CONFLICT DO UPDATE` row lock nijei nay, tai parallel attempt serialize hoy — advisory lock + transaction lagbe na. `WHERE` lock chola obosthay update atkay.
```ts
async function claimLoginAttempt(email: string): Promise<void> {
  const now = new Date();
  const stale = sqlUtc(addSeconds(now, -86_400));
  const next = Prisma.sql`CASE WHEN a."lockedUntil" IS NOT NULL OR a."updatedAt" < ${stale} THEN 1 ELSE a."failedCount" + 1 END`;
  const claimed = await prisma.$queryRaw<{ failedCount: number }[]>`
    INSERT INTO "vestora_login_attempts" AS a ("email", "failedCount", "lockedUntil", "updatedAt")
    VALUES (${email}, 1, NULL, ${sqlUtc(now)})
    ON CONFLICT ("email") DO UPDATE SET
      "failedCount" = ${next},
      "lockedUntil" = CASE WHEN ${next} >= ${LOGIN_MAX_FAILURES} THEN ${sqlUtc(addSeconds(now, LOGIN_LOCK_SEC))} ELSE NULL END,
      "updatedAt" = ${sqlUtc(now)}
    WHERE a."lockedUntil" IS NULL OR a."lockedUntil" <= ${sqlUtc(now)}
    RETURNING "failedCount"`;
  if (!claimed.length) throw await accountLocked(email); // lock cholche: lockedUntil pore retryAfterSeconds (shudhu ei path-e +1 RTT)
}
```
   - Logic ager moto: lock shesh / 1 din purono → count 1; 10 hole 15 min lock.
2. **User read claim-er shathe parallel:** `const [, user] = await Promise.all([claimLoginAttempt(email), prisma.vUser.findUnique({ where: { email } })]);` Password check tokhono claim-er porei hoy → security same.
3. **Success-er por writes parallel:** `deleteMany(loginAttempt)`, `update(lastLoginAt)` ar session create independent → `Promise.all`. Session-er jonno H3-er `sessionDraft` use koro; purono cookie na thakle shudhu `vSession.create` (tx lagbe na), thakle `$transaction([deleteMany, create])`.

### Result
- 1 (claim ‖ user) + hash + 1–3 (parallel writes) = **~3–4 RTT** (~0.8 s) + hash.
- Big O same (O(log N) PK lookup); lock-er bodole row lock → contention kom.

### Jhuki / check
- `failedCount` column `Int` → raw result `number`. ✅
- Parallel 20 ta bhul login → thik 10-tay lock (test likhe dekhun).
- **Test:** thik password → 200 + cookie; 10 bar bhul → 423 `account_locked` + `retryAfterSeconds`; 15 min / 1 din-er por reset; unknown email-eo same timing (`fakeVerify` thake).

---

## H2. Register — duplicate check bad, hash parallel

**File:** [vestora/auth/routes.ts:29-44](src/modules/vestora/auth/routes.ts:29), [vestora/auth/registration.ts:85-115](src/modules/vestora/auth/registration.ts:85), [vestora/company/invitations.ts:44](src/modules/vestora/company/invitations.ts:44)

### Ekhon
```
assertAvailable (route)                                   1 RTT
hashPassword                                              CPU (~0.2 s PC-te, Render-e beshi)
assertAvailable (createRegistration-e abar)               1 RTT  ← duplicate
tx: BEGIN, lock, vOtpSend.findMany, vOtpSend.create, vRegistration.create, COMMIT   6 RTT
= ~8 RTT + hash (measured 5.9 s)
```

### Notun
1. `NewRegistration.passwordHash` → **`password`** (plain), hash `createRegistration`-er bhitore:
```ts
const [, passwordHash] = await Promise.all([assertAvailable(input.email, input.phone), hashPassword(input.password)]);
```
   Route ar invite-accept theke `assertAvailable` / `hashPassword` call sorao (dui caller-i ek jaygay).
2. (Optional) `vOtpSend` + `vRegistration` insert ek CTE raw statement → −1 RTT. 18-ta column-er raw SQL, enum cast lage → maintenance khoroch beshi; prothome bad dao.

### Result
- **~6 RTT** + hash, kintu hash ar check overlap → (235 ms ba hash, jeta boro) bache, sathe duplicate-er 235 ms.
- Big O same.

### Jhuki / check
- Ager "check age, hash pore" (taken email-e CPU bachano) ar thakbe na. Register IP-te 10/ghonta limit ache, tai CPU abuse shimito. Ei trade-off-e raji kina — **user decide** 🔒 (behaviour change, choto).
- `lockPhone` + hourly count alada-i rakho: ek statement-e korle Postgres snapshot lock-er age newa hoy, notun commit dekhte pay na → limit bhangte pare.
- **Test:** taken email → 409 `email_taken`; taken phone → 409; 6th SMS ek ghonta-y → 429; invite accept flow.

---

## M4. OTP resend — bahirer read bad

**File:** [vestora/auth/registration.ts:121-143](src/modules/vestora/auth/registration.ts:121)

### Ekhon
Bahire `pendingRegistration` (shudhu phone janar jonno, lock key) → tx: BEGIN, lock, read, `findMany`, create, update, COMMIT = **8 RTT**.

### Notun
Lock statement nijei phone khuje nay:
```ts
await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('vs:otp:' || "phone")) FROM "vestora_registrations" WHERE "id" = ${id}`;
const r = await pendingRegistration(tx, id); // lock-er por fresh read (not found hole ekhane throw)
```
`'vs:otp:' || phone` ar `` `vs:otp:${phone}` `` ek-i text → ek-i lock key, register-er shathe miil thake.

### Result
**~7 RTT**, Big O same. **Test:** resend 60 s-er age → 429 `resend_too_soon`; 6th → 429; bhul id → 404.

---

## M3 🔒. `contactEmail` index

**File:** `prisma/schema.prisma` (`VCompanyApplication`), notun migration

- **Ekhon:** `WHERE "contactEmail" = $1 AND "adminStatus" …` → index nai → **seq scan O(N)**. Call hoy: application submit (2 bar), `/availability` email (form-e type korar shomoy, 60/min/IP).
- **Notun:** `@@index([contactEmail, adminStatus])` → B-tree **O(log N)**.
```sql
CREATE INDEX "vestora_company_applications_contactEmail_adminStatus_idx"
  ON "vestora_company_applications"("contactEmail", "adminStatus");
```

## M2 🔒. Website duplicate — trigram index

**File:** [vestora/company/duplicates.ts:50](src/modules/vestora/company/duplicates.ts:50), `prisma/schema.prisma`, notun migration

- **Ekhon:** Prisma `contains + insensitive` → `ILIKE '%host%'` `listed_companies` ar `vestora_company_applications`-e → B-tree kaj kore na → **O(N) seq scan ×2**, tarpor JS-e `websiteKey` compare O(k).
- **Notun (recommended, code change nai):** 0028-er moto trigram GIN index — `ILIKE '%…%'` index use kore → **~O(log N + k)** (k = candidate row).
```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "listed_companies_website_trgm_idx" ON "listed_companies" USING GIN ("website" gin_trgm_ops);
CREATE INDEX "vestora_company_applications_website_trgm_idx" ON "vestora_company_applications" USING GIN ("website" gin_trgm_ops);
```
  Schema-e: `@@index([website(ops: raw("gin_trgm_ops"))], type: Gin)` (dui model-e, 0028-er pattern).
- **Alternative:** stored `websiteKey` column + B-tree → O(log N) equality, kintu shob website write path-e (staff companies, applications) key set korte hobe + backfill → beshi change. Ekhon lagbe na.
- Duto query `Promise.all` (availability endpoint, tx-er bahire) → 2 → 1 RTT.

## M1. Company application submit — lock ar check ek-ek statement

**File:** [vestora/company/applications.ts:105-160](src/modules/vestora/company/applications.ts:105), [duplicates.ts](src/modules/vestora/company/duplicates.ts)
**Age M2 + M3 koro** (na hole ek query-o seq scan).

### Ekhon
BEGIN → lock → lock → waiting `findFirst` → recent `findFirst` → `staffUser` → app-by-email → `listedCompany` website → app-by-website → counter upsert → create → COMMIT = **~12 RTT** (~2.8 s), lock dhore.

### Notun
1. Duto lock ek statement (order same: registration, tarpor email → deadlock-free):
```ts
await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${regKey})), pg_advisory_xact_lock(hashtext(${emailKey}))`;
```
2. `duplicates.ts`-e notun `applicationConflicts(tx, …)`: ek raw query, subquery diye shob check:
```sql
SELECT
  (SELECT row_to_json(w) FROM (SELECT "id", "infoRequest" FROM "vestora_company_applications"
     WHERE "contactEmail" = $email AND "adminStatus" = 'waiting_for_company' ORDER BY "createdAt" DESC LIMIT 1) w) AS waiting,
  EXISTS (SELECT 1 FROM "vestora_company_applications" WHERE "country" = $c AND "registrationNumber" = $r AND "createdAt" > $since) AS recent,
  EXISTS (SELECT 1 FROM "staff_users" WHERE "email" = $email) AS staff_email,
  EXISTS (SELECT 1 FROM "vestora_company_applications" WHERE "contactEmail" = $email AND "adminStatus" IN ('received','approved')) AS app_email,
  ARRAY(SELECT "website" FROM "listed_companies" WHERE "website" ILIKE $hostPattern) AS listed_sites,
  ARRAY(SELECT "website" FROM "vestora_company_applications" WHERE "website" ILIKE $hostPattern AND "adminStatus" IN ('received','approved')) AS app_sites
```
   `websiteKey` compare JS-e thakbe (shared host path logic same). `emailTakenReason` / `websiteTakenReason` ei result theke message banabe, availability endpoint-o same function → niyom ek jaygay.
   `$hostPattern`-e `%`, `_` escape koro (user input).

### Result
BEGIN, lock, conflicts, (update **ba** counter + create), COMMIT = **~5–6 RTT**. Big O: M2/M3-er por protita subquery O(log N).
**Test:** same reg number 30 din-e → 409; same email → 409; listed website → 409; `waiting_for_company` email abar submit → ager row update; parallel duplicate submit → ekta-i dhoke.

---

## M5 🔒. Session cache (decision lagbe)

**File:** [vestora/core/session.ts:65](src/modules/vestora/core/session.ts:65)

- **Ekhon:** protita signed-in `/v1` request-e `vSession.findUnique include user` = 1 RTT (235 ms), unique index O(log N).
- **Notun:** session.ts-e nijer `Map<tokenHash, { auth, until }>`, TTL 10 s, max ~5,000 entry (bhore gele purono-ta muche) → hit **O(1), 0 RTT**.
  - `lib/cache` use koro na: ota JSON-e rakhe, `VUser`-er `Date` string hoye jay.
  - Invalidate: logout → oi token; password reset → oi user-er shob entry; staff KYC/user update → oi user.
  - Production **ek instance** → local invalidate kaj kore. 2+ instance hole bhul hobe.
  - `npm run vestora:admin` (alada process) diye KYC bodlale ≤10 s dery.
- **Keno 🔒:** Segment 2 L7-e eta skip kora hoyechilo (revoke shathe shathe lage). 10 s porjonto revoke-kora session chole — user decide.

---

## Low

### L1. `/company/round` — `include` bad
- **Ekhon:** [account.ts:31](src/modules/vestora/company/account.ts:31) `currentApplication` `opportunity` + `diligence` include → Prisma 3 query (3 RTT), `/round`-e shudhu `opportunityId` lage.
- **Notun:** `/round`-e `findFirst({ where, orderBy, select: { opportunityId: true } })` → **1 RTT**.
- `/application`-er include-o 1 query korte `relationJoins` preview feature lage → config change 🔒, ekhon na.

### L2. Document list — `Map`
- **Ekhon:** [account.ts:87](src/modules/vestora/company/account.ts:87) `DOC_TYPES.map(t => rows.find(...))` **O(T·R)**.
- **Notun:** `const byType = new Map(rows.map((r) => [r.type, r]))` → **O(T+R)**. T, R ≤ ~8, speed farak nai; CLAUDE.md rule 4 consistency.

### L3. Password reset — parallel read
- **Ekhon:** [routes.ts:86](src/modules/vestora/auth/routes.ts:86) `findSession` → `resetPassword`-e token read, sequential.
- **Notun:** `Promise.all([findSession(req), token read])` → −1 RTT. Rare endpoint, sobar sheshe.

### M6. Document upload — skip (report correction)
Report-e "−2 RTT" lekha chhilo, ta **bhul**: `saveFile`/`deleteFile` local disk (ms), DB RTT shudhu `findUnique` → `upsert` → `audit` = 3, ar `audit`-e upsert-er `row.id` lage. Bastobe ≤1 RTT bache, change-er mullo nai → **skip**.
Asol somossa perf na: file local disk-e, Render-e deploy/restart-e muche jay → alada decision (storage).

---

## Implementation status (2026-12-21)

Shob item kora hoyeche (M6 bade, guide onujayi skip). Guide-er cheye aro bhalo kora jaygulo:

| # | Guide | Kora hoyeche | RTT (ager → ekhon) |
|---|---|---|---|
| H3 | `RETURNING *` | `RETURNING` explicit 15 column + choto `ClaimedRegistration` type: column bodlale SQL error, chupchap `undefined` na | success ~10 → ~5, bhul code 2 → **1** |
| H3 | invite: updateMany + findUniqueOrThrow | `UPDATE invitations … FROM applications … RETURNING companyId` (company invite −1 RTT) | |
| H1 | purono cookie thakle `$transaction([deleteMany, create])` (4 RTT) | `saveSession`: `WITH gone AS (DELETE …) INSERT …` ek statement, atomic | ~12 → **~2** (+ scrypt) |
| H2/M4 | `hourlyWaitSec` read + `vOtpSend.create` | `recordSend`: count + insert ek `INSERT … SELECT … WHERE count < 5` (lock-er por; limit-e thakle shudhu tokhon wait gona) | register ~8 → ~5 (+ hash overlap), resend 8 → **6** |
| M1 | 6 check | `applicationConflicts`: waiting (LATERAL) + recent + email + website ek query; SQL tukro `emailChecks` / `siteChecks` availability endpoint-o share kore (1 RTT) | ~12 → **5–6** |
| M5 | 10 s cache | `findSession` Map cache (5,000 max, purono age bad O(1)); logout, session swap, password reset shathe shathe invalidate | 1 → 0 (hit) |
| L2 | `rows.find` → Map | sathe `COMPANY_DOCUMENTS.find` title lookup-o `Map` (O(T²) → O(T)) | 0 |
| L3 | | `resetTokenFor` (select shudhu dorkari field) ‖ `findSession` | −1 |

**Behaviour change (user approve korechen):** register-e hash ar email/phone check parallel (taken email-eo scrypt chole, IP 10/ghonta limit). Session cache: `npm run vestora:admin` (alada process) diye KYC bodlale ≤10 s dery; 2+ server instance hole cache shared na.

**Files:** `vestora/core/session.ts`, `vestora/auth/{registration,service,routes}.ts`, `vestora/company/{duplicates,applications,account,invitations}.ts`, `prisma/schema.prisma`, `prisma/migrations/0029_vestora_duplicate_indexes`.

## Kaj sheshe user ja chalaben (CLAUDE.md rule 2 — ami chalabo na)

- `npm run typecheck` (ba `npx tsc --noEmit`)
- Vestora auth/company test thakle: `npm test`
- M2/M3 migration: `npx prisma migrate deploy` (user)
- API client-e abar time dekhun: register, otp/verify (thik + bhul), otp/resend, login, `/companies/applications`
- `GET /health` → `checks.database.ms`
