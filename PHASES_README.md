# Backend Phase Plan: investor app-er jonno API

Source: [unkown-client / docs/backend-docs](https://github.com/Ontonim/unkown-client/tree/main/docs/backend-docs), commit `98c6ed7` (1 Dec 2026), 12 ta file.

Ei file bole kon phase-e ki kaj. **Field, shape ar error-er shesh kotha holo oi docs.** Kaj shuru korar age protita phase-er doc file puro porte hobe.

Endpoint number (1, 2, 16 ...) docs-er number. `A..` diye shuru number admin docs-er (`docs/admin/backend-docs/`).

---

## 1. Ek nojore

| Phase | Kaj | Endpoint | Doc file | Ekhon backend-e | Status |
| --- | --- | --- | --- | --- | --- |
| 0 | Siddhanto ar common niyom | (nai) | `00-rules`, `01-shared-objects` | **Common helper ready** | [x] |
| 1 | Sign-up, sign-in, public site | 1-5a, 9-15 (7, 8 pore) | `10-auth-public` | **Code ready**; SMS ar website diye test baki | [~] |
| 2 | App shell: me, balance, bell | 6, 16, 17 | `02-app-shell` | **Code ready**; website diye test baki | [~] |
| 3 | Identity check (KYC) | 18-23 | `03-identity-check` | **Code ready**; cloud file storage ar website test baki | [~] |
| 4 | Product, company, watchlist, Home | 24-27, 29-33 | `04-browse` | **Code ready**; asol data toirir admin ar website test baki | [~] |
| 5 | Wallet: crypto deposit, withdraw | 34-43 | `05-wallet` | **Code ready, NOKOL provider diye**; asol provider baki | [~] |
| 6 | Invest, estimate, cancel, auto-renew | 28, 44-46 | `06-invest` | **Code ready**; website diye test baki | [~] |
| 7 | Portfolio ar payout engine | 47-50 | `07-portfolio` | **Code ready**; asol sales data ar website test baki | [~] |
| 8 | Notification ar account security | 51-59 | `08-notifications-account` | **Code ready**; email, SMS provider ar website test baki | [~] |
| 9 | Speed, accessibility, wording | notun nai | `09-speed-accessibility` | **Local-e mapa**; hosting, image, durer database baki | [~] |
| Pore | Puro admin/company app | A1-A124 | `docs/admin/backend-docs/` | Kichu purono admin route | [ ] |

**Order keno ei rokom:** invest korte taka (Phase 5), approved KYC (Phase 3) ar product (Phase 4) lage. Payout (Phase 7) lage invest-er pore. Docs-er file order-o prai ek-i.

---

## 2. Boro chitro: ekhon ki ache, ki lagbe

Backend-e ekhon **duto alada system** ache:

| | `/api/*` (purono) | `/v1/*` (Vestora) |
| --- | --- | --- |
| Login | username + password, mobile OTP, Bearer token | email + password, cookie session |
| User table | `User` | `VUser` |
| Taka | BDT (poisha), API-te taka | USD cents |
| Ki ache | auth, wallet, deposit, withdraw, product, invest, admin | auth, opportunities, live, stats, platform, company application |

Docs chay: **path `/api`-er niche** (rule 14), **username diye login, Bearer token** (endpoint 1-6), **taka USD integer cents** (rule 1, 2).

Mane login `/api`-er sathe mile, public page-er data `/v1`-er sathe mile. Duto ek jaygay ante hobe.

---

## Phase 0: Siddhanto ar common niyom

### 0.1 Code lekhar age thik korte hobe

| # | Proshno | Amar porosh |
| --- | --- | --- |
| D1 | Kon system-er upor banabo? | `/api` + `User` table. Docs-er login-er sathe eta-i mile |
| D2 | `/api/products`, `/api/investments`, `/api/portfolio/summary`, `/api/me` ager shape-e ache. Ki hobe? | Docs-er shape diye bodlano. **Age nishchit hou onno kono app purono shape use kore kina** |
| D3 | BDT theke USD | `BigInt` column gulo thakbe, mane hobe US cents. Asol data na thakle notun database |
| D4 | Purono invest niyom (fixed profit %) | Bad. Docs-e unit value onujayi profit **ba loss** (Phase 4, 7) |
| D5 | `/v1` ki hobe? | Public endpoint-er logic `/api`-te ana. Website `/v1` use na korle pore `/v1` sorano |
| D6 | Crypto payment provider kon ta? | Docs bole eta backend developer-er siddhanto. Phase 5-er age lagbe, ekhon theke khoj nao |
| D7 | Admin-er kaj (KYC approve, product banano ...) | Prothome choto script ba `/api/admin` route. Puro A1-A124 pore |

**Siddhanto (Phase 4/5):** D2 = purono marketplace `/api/legacy/products`-e. D6 = asol provider pore; ekhon test provider. D7 = choto admin route + seed script.

**Phase 0/1-e jevabe dhora hoyeche:** D1 = `/api` + `User`. D3 = notun code cents-e (`lib/cents.ts`); purono BDT code ekhono bodlay ni. D5 = `/v1` ager moto ache, public logic `/api`-teo mount. **D2** (Phase 4-er age), **D4**, **D6** (Phase 5-er age), **D7** ekhono khola.

### 0.2 Common kaj (shob phase use korbe)

- [x] **Error shape** (rule 9): `AppError`-e `details, fields, retryAfterSeconds, attemptsLeft, spaceLeftCents` (`middleware/errors.ts`). Validation = `422 VALIDATION_FAILED` (code boro hater cholbe, app lower case-e milay)
- [x] **Taka** (rule 1, 2, 15): `lib/cents.ts` (niche round). Purono `profitOf()` shudhu `/api/legacy`-te
- [x] **Date** (rule 3): `Date` JSON-e ISO 8601 UTC hoy. `dateOfBirth` Phase 3-e
- [ ] **Response** (rule 4, 6): Phase 1-er endpoint-e kora; **protita notun endpoint-e mante hobe**
- [x] **Pagination** (rule 7): `lib/pagination.ts`. Purono `/api` list ekhono `{ items }`
- [x] **Idempotency-Key** (rule 11): `lib/idempotency.ts` (`sendIdempotent`), table `idempotency_keys`. Phase 5, 6-e route-e lagbe
- [x] **Cache header**: `authenticate` `private, no-store` dey
- [x] `TRUST_PROXY_HOPS` env (default 1). **Deploy-er shomoy thik number boshao**
- [x] Test: `npm run e2e:api` (local database)

**Migration:** `0005_investor_api_foundation`, `0006_app_shell_kyc`. Server chalanor age `npm run db:migrate`.

---

## Phase 1: Sign-up, sign-in, public site

Doc: `10-auth-public.md`, ar `08`-er endpoint 59 (Phase 8-e hobe). Docs bole ei ongsho **ekhon-i live-e use hocche**.

### Auth (code: `src/modules/auth/`)

Niche-r kaj **kora hoyeche** (checkbox chhara line-o):

| # | Endpoint | Ki bodlano hoyeche |
| --- | --- | --- |
| 1 | `POST /api/auth/register` | `devOtp` production-e `null` hishebe pathao (ekhon field-i thake na) |
| 2 | `POST /api/auth/otp/verify` | Bhul code `422 invalid_otp` + `attemptsLeft`; meyad shesh `422 otp_expired`; registration nai `404 registration_not_found`; beshi chesta `429 rate_limited` |
| 3 | `POST /api/auth/otp/resend` | `OTP_COOLDOWN`/`OTP_LIMIT` er jaygay `429 rate_limited` + `retryAfterSeconds`; shobsomoy `otpExpiresInSec`, `resendAfterSec`, `devOtp` |
| 4 | `POST /api/auth/login` | Error code mile. `user`-e `kycStatus`, `twoFactorEnabled` jog |
| 5 | `POST /api/auth/refresh` | Ache (rotation + reuse detection). `user`-er notun field |
| 5a | `POST /api/auth/logout` | Ache |
| 7, 8 | Password forgot/reset | **Backend ready (SMS code, demo).** Shape docs theke alada: forgot `{ mobile }`, reset `{ mobile, code, password }` (account-e email nai). **Frontend-er sathe thik koro, doc 10 bodlao**; website-er page ekhono nai |

- [x] Production-e OTP server log-e lekha hoy na (shudhu `DEMO_LOG_CODES=true` demo deploy)
- [x] Refresh limit session proti (website IP pathay na bole age shob user ek limit-e porto)
- [x] Demo: `DEMO_OTP=123456` (shudhu development/test)
- [ ] Real SMS provider (`src/lib/otp.ts` `sendOtpSms`); tarpor `DEMO_OTP` muche felo

### Public site (logic `src/modules/vestora/`-e ache, `/api`-te ante hobe)

| # | Endpoint | Ki korte hobe |
| --- | --- | --- |
| 9 | `GET /api/opportunities` | Mount koro. Shape prai mile |
| 10 | `GET /api/opportunities/{slug}` | Mount koro. `locked` cookie session-er bodole Bearer user theke |
| 11 | `GET /api/opportunities/{slug}/documents/{id}` | Bearer + approved KYC, na hole `403 kyc_required` (Phase 3 porjonto shobar jonno 403) |
| 12 | `GET /api/live` | Event-e na-thaka field `null` pathao (`text`, `investorCity`, `amountCents`) |
| 13 | `GET /api/stats` | Mount koro. Shape mile |
| 14 | `GET /api/platform` | Mount koro. Shape mile |
| 15 | `POST /api/companies/applications` | Mount koro. Shape mile |

- [x] Public read-e `Cache-Control` ache (list ar `/live` 5s, `/stats` 1 ghonta, `/platform` 1 din)
- [ ] Public read website server theke ashe, shobar IP ek. General limit (per second) deploy-e dekhe nao
- [ ] Public data `vestora_*` table theke ashe: asol data na thakle `npm run vestora:seed` (demo)
- [x] `/stats`-er `verifiedInvestors` `/api` investor-o gone (Phase 3)

**Shesh hobe jokhon** (website diye check ekhono **baki**): website `API_BASE_URL=http://localhost:4000/api` diye register, OTP, login, refresh, logout ar shob public page chole, log-e kono `[api contract]` line nai.

---

## Phase 2: App shell

Doc: `02-app-shell.md`, `01-shared-objects.md`.

- [x] **6 `GET /api/me`**: `id, publicId, username, mobile, role, status, createdAt, kycStatus, twoFactorEnabled, accountStatus, platformNotice, actingAs`
  - Database: `User`-e `kycStatus`, `twoFactorEnabled`, `accountStatus`
  - `platformNotice`, `actingAs` admin phase porjonto `null`
  - `kycStatus` pathano **joruri**: na pathale keu deposit ba invest korte parbe na
- [x] **16 `GET /api/wallet/summary`** (notun `investor_wallets` table, USD cents; purono BDT wallet alada): 9 ta field shob required. `total = available + lockedLowRisk + inHighRisk + pending`. Shurute shob `0`, `nextUnlockAt`/`nextPayoutAt` = `null`
  - `unwithdrawnProfitCents`-er column ekhon-i rakho; kokhon barbe-kombe tar table doc 02-er sheshe (Phase 5, 7-e lagbe)
- [x] **17 `GET /api/notifications/unread-count`**: `{ count }`
  - Ekhon-i `Notification` table ar `notify()` helper banao. Phase 3, 5, 7 eta diye notification pathabe
- [x] Ei 3 ta endpoint prottek screen-e call hoy: ek-duita indexed query (150 ms **deploy-e mapa baki**)

**Shesh hobe jokhon:** login-er por top bar (naam, balance, bell) thik dekhay.

---

## Phase 3: Identity check (KYC)

Doc: `03-identity-check.md`.

| # | Endpoint |
| --- | --- |
| 18 | `GET /api/kyc` |
| 19 | `PUT /api/kyc/personal` |
| 20 | `PUT /api/kyc/address` |
| 21 | `POST /api/kyc/document` (multipart: `type`, `front`, `back`) |
| 22 | `POST /api/kyc/selfie` |
| 23 | `POST /api/kyc/submit` (optional `returnProductSlug`) |

- [x] Database: `kyc_checks` table (status `User.kycStatus`-e)
- [x] Protita endpoint puro `KycState` ferot dey
- [x] Niyom: shudhu `not_started`/`rejected`-e save (`409 kyc_locked`); step baki thakle `422 kyc_incomplete`; boyos 18+
- [x] File: JPEG, PNG, WebP, HEIC, max **10 MB**. Private storage (`modules/kyc/photos.ts`). Photo investor-ke ferot jay na
- [ ] Production-e file disk-e na rekhe S3 / Supabase Storage (deploy-e disk muche jete pare)
- [x] **Admin (choto):** approve / reject (karon + `redoStep`) → `kycStatus` update + `kyc_approved`/`kyc_rejected` notification. Approved hole link product-e (`returnProductSlug`) (admin doc `05`, A75-A78). **A79 revoke baki**; staff login/permission (A1-A15) na howa porjonto purono ADMIN token
- [x] Endpoint 11 approved user-er jonno khule
- [ ] Photo disk-e: deploy-er age persistent disk ba cloud storage; `API_PUBLIC_URL` set (photo link ekhan theke banano hoy)
- Doc onujayi reject-er por **bodol na koreo** abar submit kora jay (sob step-er answer thake)

**Shesh hobe jokhon:** submit → pending → admin reject → shudhu oi step abar → approve, puro flow chole.

---

## Phase 4: Browse (product, company, watchlist, Home)

Doc: `04-browse.md`, `01-shared-objects.md`; admin doc `04` (unit value, estimate), `02`, `03`.

| # | Endpoint |
| --- | --- |
| 24 | `GET /api/products` (filter, sort, facets) |
| 25 | `GET /api/products/{slug}` |
| 25a | `GET /api/products/{slug}/documents/{id}` |
| 26 | `GET /api/products/{slug}/unit-value?range=` |
| 27 | `GET /api/products/{slug}/sales?range=` |
| 29 | `GET /api/products/{slug}/updates` |
| 30, 30a | `GET`, `POST /api/products/{slug}/questions` |
| 31 | `GET /api/companies/{slug}` |
| 32 | `PUT`, `DELETE /api/watchlist/{slug}` |
| 32a | `GET /api/watchlist` |
| 33 | `GET /api/home` |

- [x] Database: company (slug, profile), product (slug, category, plans, limits, investor share, forecast, risks), campaign (status, cap, pool, round), sales row, unit value formula + candle, update, question, document, watchlist
- [x] **Unit value engine** (admin doc 04): `U(t) = U(t-1) × (1 + g(t))`, `profit_based` / `revenue_based` / `manual`, per-period limit ar flag
- [x] **Estimate + payout rule ekta pure function** hishebe ekhon-i lekho. `ProductSummary.estimate` ($1,000, fee-r pore) ekhane lage, Phase 6 ar 7-o eta use korbe. Unit test shoho
- [x] List-e shudhu `live`, `paused`, `fully_funded`. Facet count: nijer filter bad diye
- [x] Candle limit: 1D 24, 7D 168, 1M 31, 6M 183, ALL 400 (doc 09)
- [x] 30a: approved KYC lage; `body` 10-1000 character; `askedBy`-te puro naam na
- [x] Watchlist: dubar save/remove error na; page-e duplicate na
- [x] 33: `returningSoon` Phase 6 porjonto `[]`; `suggested` max 6
- [x] **Data:** `npm run browse:seed` (shudhu local, demo). Seed (company, product, campaign, 90+ diner sales). Asol create/edit pore admin phase-e
- [ ] Thik koro: public "opportunities" (Phase 1) ar app "products" ek jinis-er duto shape. Admin thik na howa porjonto duto-i serve korte hobe

**Baki / jana dorkar:**

- [ ] Asol company, product, sales data dhokanor **kono admin route nai** (admin docs 02-04). Production-e list khali thakbe
- [ ] Company-r `investorCount`, `paidToInvestorsCents` Phase 6-7 porjonto `0`; `trackRecord` Phase 7 bhorbe
- [ ] Catalog protibar shob sales row memory-te hisab kore (30s cache). Product/data onek hole candle DB-te rakhte hobe (Phase 7)
- Docs-e spasto na, ei bhabe dhora hoyeche (frontend/admin-er sathe milao): company `forecast` percent ek plan period-er; sales chart-e prothom data-r age-r din bad, majher khali din 0; product document download-e login lage, KYC na

**Shesh hobe jokhon** (website diye check **baki**): Explore, product page, chart, company profile, Watchlist, Home chole.

---

## Phase 5: Wallet (USDT, USDC)

Doc: `05-wallet.md`; admin doc `06`.

**Ekhon `CRYPTO_PROVIDER=test` (nokol).** `none` (default) ba production-e shob pair bondho dekhay. Niche checkbox-er kaj **test provider diye** kora o test kora:

| # | Endpoint |
| --- | --- |
| 34, 35 | `GET /api/wallet/transactions`, `/{id}` |
| 36 | `GET /api/wallet/deposit-options` |
| 37 | `GET /api/wallet/deposit-address` |
| 38 | `GET /api/wallet/withdrawals/quote` |
| 39, 40 | `POST /api/wallet/withdrawals`, `/{id}/confirm` |
| 41 | `GET /api/withdrawal-addresses` |
| 42, 42a | `POST /api/withdrawal-addresses`, `/{id}/confirm` |
| 43 | `DELETE /api/withdrawal-addresses/{id}` |

- [x] Notun atomic ledger (`modules/investor-wallet`, USD cents). Purono BDT wallet-e haat dewa hoyni
- [x] Networks: TRC20, ERC20, BEP20. Minimum deposit ar withdraw **$20**
- [x] **Webhook** `POST /api/webhooks/crypto`: signature check, retry, duplicate event-e dubar credit na, confirmation count
- [x] $20-er kom, bhul network ba coin: `failed`, credit-o na, ferot-o na
- [x] Fee: withdraw-er profit ongsho-r 2.5% (niche round). Network fee shobsomoy investor-er
- [x] Ek withdraw = 3 ta transaction (`withdrawal`, `withdrawal_fee`, `network_fee`), ek `reference`
- [x] SMS OTP (39, 42); code confirm na hole hold ferot; ghonta-y max 10 code
- [x] Notun address 24 ghonta `cooling_off`; address format check (TRC20 checksum shoho)
- [x] 39 ar 42-te `Idempotency-Key`
- [x] `account_frozen`, `kyc_required`, `deposits_paused`, `withdrawals_paused` error
- [x] **Admin:** protita withdraw admin approve/reject kore (`/api/admin/crypto/withdrawals`). Notification: `deposit_received`, `withdrawal_sent`, `withdrawal_rejected`
- Purono "ekbare ekta pending cash-out" niyom docs-e nai, tai notun wallet-e rakha hoyni

**Demo (test provider):** `POST /api/admin/test/networks/open`, `.../investors/{id}/fake-deposit` (A105), `.../withdrawals/{id}/complete`.

**Asol taka-r age obosshoi:**

- [ ] Asol provider: `provider.ts`-er `CryptoProvider` implement (deposit address, send, webhook signature). `sendWithdrawal` `id` diye idempotent hote hobe
- [ ] Provider-e pathate giye timeout hole withdraw `approved`-e atke thake (taka ferot jay na): hate milanor bebostha
- [ ] Admin staff login, 2FA, step-up code (S5). Ekhon purono ADMIN token-i taka pathate pare
- [ ] A83-A86 (deposit match/reverse), A90 (batch), A93 (balance adjustment), A96 banano hoyni
- [ ] Admin docs-er path `/admin/withdrawals` purono BDT route-er dokhole: kon-ta thakbe thik koro
- [ ] Network fee-r asol songkha (migration-er 100 / 500 / 50 cents andaj) ar custodian
- [ ] Real SMS provider

**Shesh hobe jokhon:** test coin pathale deposit "pending" theke "completed"; withdraw quote → OTP → admin approve → sent; shob jaygay hisab mile.

---

## Phase 6: Invest

Doc: `06-invest.md` (code: `src/modules/invest/`).

> Doc-er sesh version (GitHub commit `98c6ed7`) dhore banano. Website repo-r local `docs/backend-docs` purono draft (jemon fee-r udahoron alada): pull kore nao.

| # | Endpoint |
| --- | --- |
| 28 | `GET /api/products/{slug}/estimate` |
| 44 | `POST /api/investments` |
| 45 | `POST /api/investments/{id}/cancel` |
| 46 | `PATCH /api/investments/{id}` |

- [x] Plan: `high_risk` (1 din), `low_risk` (7 ba 15 din). Table `listed_investments` (migration `0009_invest_portfolio`)
- [x] Estimate: 30 diner kom data → `company_forecast`, na hole `history_90d`. Low risk-e `poor >= amount`
- [x] Invest: KYC, frozen, limit, pool-e jayga, balance; ek transaction, campaign row lock
- [x] Error: `not_enough_space` (`spaceLeftCents`), `below_minimum`, `above_maximum`, `campaign_closed`, `campaign_paused`, `insufficient_funds`, `account_frozen`, `kyc_required`
- [x] Cancel: 15 minute (server-er ghori), fee nai; dubar cancel = ek-i `200`
- [x] 44 ar 45-e `Idempotency-Key`
- [x] Wallet summary (`nextUnlockAt`/`nextPayoutAt` shoho), pool, `investorCount`, transaction (`invest`, `invest_cancel`)
- [x] Test: ek shathe onek request-e pool over-fill ba double invest hoy na
- [x] Purono BDT `/api/investments`, `/api/portfolio` ekhon `/api/legacy/...`-e
- Docs-e spasto na, ei bhabe dhora: estimate banano na gele (data o forecast duto-i nai) `409 estimate_unavailable`; `investorCount` ek campaign-e ek investor ekbar, shob cancel korle kome

**Shesh hobe jokhon** (website diye check **baki**): invest → balance kome → 15 minute-er moddhe cancel → taka ferot.

---

## Phase 7: Portfolio ar payout

Doc: `07-portfolio.md`; admin doc `07`, `04`, `09`.

| # | Endpoint |
| --- | --- |
| 47 | `GET /api/portfolio/summary` |
| 48 | `GET /api/investments?status=` |
| 49 | `GET /api/investments/{id}` |
| 50 | `GET /api/investments/{id}/events` |

- [x] Database: investment event, sales row-e `flag, releasedAt, lockedAt`, `platform_ledger`
- [x] **Payout engine** (`modules/invest/payout.ts`, scheduler `jobs/settlement.ts` theke; "ekbar-i pay" claim)
  1. Shob sales period thik na thakle `calculating`
  2. `gross = amount × endUnitValue ÷ startUnitValue` (niche round)
  3. `profit = gross − amount`; low risk-e loss hole `0`
  4. Fee = profit-er 2.5% (invest-er shomoy-er rate), loss-e `0`
  5. `payout = amount + profit − fee`
- [x] Transaction: `payout` + `transaction_fee`; `unwithdrawnProfitCents` update
- [x] Auto-renew: campaign `live` ar jayga thakle notun investment; na hole taka Available-e + `renew_skipped`
- [x] Money flow: profit reserve fund theke, loss pool theke reserve-e, low risk floor ar "not recovered" ledger-e
- [x] Admin: A99 stuck, A100 hate payout, A101 cancel, A54 release, `payout_adjustment` (`/adjust`)
- [x] Test control: A103 mature, A104 pay-out-now (shudhu `DEMO_MODE`); demo clock-eo payout chole
- [x] Notification: `payout`, `renewed`, `unlocked`, `renew_skipped`
- [x] Campaign `closed` → `completed`, company `trackRecord`, `investorCount`, `paidToInvestorsCents`; Home `returningSoon`
- [x] Test: profit, loss, low risk floor, renew, renew skip, ledger-er jog (`npm run e2e:api`)

**Baki / jana dorkar:**

- [ ] Asol sales data dhokanor route nai (A50-A53). Data na ashle investment `calculating`-ei thake
- [ ] Sales row-e `unusual_value` flag boshabe sales entry route (ekhon shudhu limit-e kata period nije theke atke)
- [ ] Correction (A55-A62) banano hole `/adjust`-er hisab oi flow theke call hobe
- [ ] Admin A97, A98, A102, A105-A107, treasury (A115-A124) banano hoyni. Reserve fund-er balance `platform_ledger` theke; deposit/withdraw ekhono ledger-e jay na
- [ ] `closing_soon` notification Phase 8-e
- [ ] Payout job ar catalog shob sales row memory-te porhe: data onek hole candle DB-te rakhte hobe
- [ ] Asol database-er moto durer database-e invest-er shomoy (p95 < 1 s) mapa baki
- Docs-e spasto na, ei bhabe dhora: auto-renew-e product-er min/max limit dekha hoy na (doc shudhu live ar jayga bole); renew hole shudhu `renewed` notification

---

## Phase 8: Notification ar account security

Doc: `08-notifications-account.md`, `09` section 7 (statement). Migration `0010_notifications_security`.

| # | Endpoint |
| --- | --- |
| 51, 52 | `GET /api/notifications`, `POST /api/notifications/read` |
| 53 | `GET`, `PUT /api/me/notification-settings` |
| 54, 55 | `GET /api/statements`, `/{id}/download` |
| 56 | `GET /api/me/devices`, `DELETE /api/me/devices/{id}` |
| 57 | `POST /api/me/2fa/setup`, `/confirm`, `/disable` |
| 58 | `PUT /api/me/password` |
| 59 | `POST /api/auth/login` (bodlay), `POST /api/auth/login/2fa` |

- [x] Notification type ar `link` doc-er table onujayi; `closing_soon` (24 ghonta age, ekbar), `company_update` (`POST /api/admin/products/{id}/updates`), `new_device`
- [x] Email switch 4 ta save hoy (`notification_settings`)
- [x] Email **demo**: switch mene server log-e (`notifications/email.ts`, migration `0011_demo_email`); security email shobsomoy
- [ ] **Asol email jay na:** account-e email nai (doc 10) ar provider thik hoyni. Age thik koro: email kothay nebe, kon provider
- [x] Devices: `sessionId`, `lastActiveAt`; access token-e session ID, sign out kora device-er porer request `401`
- [x] 2FA: SMS code, 5 minute, 5 chesta; ghonta-y sign-in code 10 ta, setting code 5 ta
- [x] **Siddhanto:** password bodlale ei device thake, **baki shob session bondho** (frontend-ke janao)
- [x] Statement PDF: monthly/yearly, tagged, title + language, header row, < 1 MB, 5 minute signed link. Save hoy na, chawar somoy banano
- [ ] PDF-e built-in Helvetica (embed na), tai puro **PDF/UA na**, ar Latin chhara okkhor "?" hoy. PAC/Acrobat checker-e jachai baki; lagle embedded font-wala library
- [ ] `API_PUBLIC_URL` https hote hobe, na hole app download link khole na (local-e http)
- [ ] Device `location` shobsomoy `null` (IP theke shohor ber korar service nai)
- [x] `campaign_resumed` (A42, A43: `/api/admin/products/{id}/campaign/pause|resume`) ar `platform_message` (A111: `/api/admin/messages`, `Idempotency-Key` lage; step-up pore)
- [ ] Act-as (A80-A82): `not_allowed_while_acting`, `codeChannel`, admin authenticator code
- [ ] Redis chhara ekadhik server hole bondho kora session onno server-e 30 second porjonto chole

**Website-ke janao:** sign-in ar refresh call-e visitor-er `User-Agent` forward korte hobe.

**Shesh hobe jokhon** (website diye check **baki**): doc 08-er sheshe "Checking your work" 9 ta dhap pass.

---

## Phase 9: Speed, accessibility, wording

Doc: `09-speed-accessibility.md`. Egulo **prottek phase-e mathay rakho**.

- [x] p95 budget **local database-e** shob endpoint-e pass (`npm run perf:api`): top bar-er 3 ta < 10 ms, baki read < 100 ms, taka-r POST < 30 ms. Catalog cold load ~ 0.25 s
- [ ] **Production-e abar mapo** (Supabase dure hole protita query-te network somoy jog hoy; invest-e campaign lock-er bhitore koyekta query)
- [x] Catalog: 30 s por purono data diye shathe shathe answer, pechone notun load (sorbochcho 5 minute purono); server chalu holei load
- [x] Company page-er revenue ar investor count database-e jog
- [x] `br`/`gzip` compression; `private, no-store` shob login endpoint-e
- [x] Rate limit (frontend-ke ei songkha): general **`RATE_LIMIT_POINTS` / `RATE_LIMIT_WINDOW_SEC`** per IP (default 2000 per second); sign-in 10/minute (IP + username); 2FA code 10 per 10 minute; password bodol 10 per 10 minute; proshno 10/ghonta. `429`-e `retryAfterSeconds`
- [x] Text: error <= 140, notification title <= 60, body <= 140, KYC reason <= 200; plain text; "guaranteed", "risk-free" na (e2e-te check)
- [ ] Product page-er pool/estimate ekadhik server-e 30 s porjonto purono hote pare (doc 09 section 3: frontend-ke janao)
- [ ] Image size/format (product <= 1200 px, < 200 kB; logo <= 256 px, < 30 kB) ar CDN: product image upload route-i nai, admin phase-e
- [ ] Server idle-e ghumabe na (Render free plan ghumay): hosting siddhanto
- [x] Load test local-e (`npm run loadtest:api`, 50 connection): shob read p97.5 < 100 ms, kono error nai
- [ ] Production hosting-e load test
- [ ] `/api/live` ar live chart (SSE/WebSocket) pore

---

## Pore: Admin ar company app (A1-A124)

Investor docs-er baire. Admin docs ekhon **"Draft"**, shape bodlate pare. Upor-er phase-e jei choto admin kaj lagbe, shegulo pore ei spec onujayi bodlate hobe. Staff login, 2FA, permission, audit log, company onboarding, product review, sales import, KYC queue, wallet ops, payout, settings, money flow. `actingAs` (`POST /auth/act-as/exchange`) ekhane.

Purono `/api/admin/*` route ar admin docs-er path mele kina shuru korar age check koro.

---

## Frontend-er sathe thik kora baki

| Proshno | Kon phase |
| --- | --- |
| Password reset SMS diye? shape ki? | 1 |
| "Opportunities" ar "products" ek hobe? | 1, 4 |
| `/stats`-er diligence funnel data kotha theke | 1 |
| `/platform`: `escrowBank` er bodole `custodian`, withdraw fee field | 1 |
| Client-er taka ke rakhbe (custodian) | 5 |
| Password change-e onno session bondho (**ha, thik kora**): success message-e janao | 8 |
| Account-e email kothay nebe, kon email provider | 8 |
| Push notification, authenticator app | 8 |
| Live chart (SSE / WebSocket) | 9 |
| Rate limit-er asol number, hosting | 9 |

---

## Prottek phase-e kaj korar niyom

1. Oi phase-er doc file puro pora.
2. Notun branch (`phase-1-auth` ...).
3. Database migration → route → test.
4. Response doc-er sathe field dhore milano.
5. Website `.env.local`-e `API_BASE_URL=http://localhost:4000/api` diye screen khola; log-e `[api contract]` line thakle thik koro.
6. Upor-er table-e status `[x]`.

Field jog kora nirapod. Naam bodlano, muche fela ba type bodlano hole **age doc bodlao, frontend-ke janao** (rule 8). Notun enum value-o age janate hobe.
