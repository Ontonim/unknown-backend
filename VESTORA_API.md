# Vestora API (`/v1`)

"Vestora: API specification for the backend" (28 Nov 2026) PDF-er 20 ta endpoint. Purono `/api/*` (wallet/product) API alada ache, tar kono table ba route bodlay ni.

## Chalu korar dhap

```powershell
npm run db:migrate
```

Eta `.env`-er database-e 24 ta notun `vestora_*` table banay (migration `0004_vestora_v1`). Purono table-e haat dey na.

```powershell
npm run dev
```

| URL | Kaj |
|---|---|
| http://localhost:4000/docs | Scalar: "Vestora API v1" (upor-er selector-e purono API-o ache) |
| http://localhost:4000/openapi.v1.json | OpenAPI spec |
| http://localhost:4000/v1 | Base URL. Frontend: `NEXT_PUBLIC_API_URL=http://localhost:4000/v1` |

Frontend theke request-e `credentials: "include"` dite hobe.

## Endpoint kothay

Shob code `src/modules/vestora/`.

| # | Endpoint | File |
|---|---|---|
| 1 | `POST /auth/register` | `auth/routes.ts`, `auth/registration.ts` |
| 2 | `POST /auth/register/{registrationId}/otp/verify` | ,, |
| 3 | `POST /auth/register/{registrationId}/otp/resend` | ,, |
| 4 | `POST /auth/login` | `auth/routes.ts`, `auth/service.ts` |
| 5 | `POST /auth/logout` | ,, |
| 6 | `GET /me` | `auth/routes.ts`, `auth/user.ts` |
| 7 | `POST /auth/password/forgot` | `auth/service.ts` |
| 8 | `POST /auth/password/reset` | ,, |
| 9 | `GET /opportunities` | `opportunities/routes.ts`, `opportunities/catalog.ts` |
| 10 | `GET /opportunities/{slug}` | ,, |
| 11 | `GET /opportunities/{slug}/documents/{documentId}` | `opportunities/routes.ts`, `core/storage.ts` |
| 12 | `GET /live` | `home/live.ts` |
| 13 | `GET /stats` | `home/stats.ts` |
| 14 | `GET /platform` | `home/routes.ts` |
| 15 | `POST /companies/applications` | `company/applications.ts` |
| 16 | `GET /company-invitations/{token}` | `company/invitations.ts` |
| 17 | `POST /company-invitations/{token}/accept` | ,, |
| 18 | `GET /company/application` | `company/account.ts` |
| 19 | `GET`, `POST /company/documents` | ,, |
| 20 | `GET /company/round` | ,, |

Signed download link `GET /v1/files/...` diye serve hoy (endpoint 11-er link).

## Analyst-er kaj (spec-e admin endpoint nai)

```powershell
npm run vestora:admin -- invite --reference=APP-2026-0001 --analyst-name="Farhan Rahman" --analyst-email=farhan@vestora.example
```

```powershell
npm run vestora:admin -- kyc --email=test.investor@example.com --status=approved
```

```powershell
npm run vestora:admin -- document --reference=APP-2026-0001 --type=audited_accounts --status=accepted
```

```powershell
npm run vestora:admin -- application --reference=APP-2026-0001 --stage=diligence --note="Financial review in progress"
```

Opportunity content (overview, highlights, financials) ar data room file ekhon direct database + `storage/` folder-e dite hoy (spec-er open question).

`GET /platform` er value bodlate `app_settings` table-e key `vestora.platform`, value JSON, jemon `{"regulator":"..."}`.

## Demo data

```powershell
npm run vestora:seed
```

Frontend-er 6 ta sample business + banano commitment. Shudhu localhost database-e chole (`--allow-remote` na dile). Real site-e chalaio na: spec bole `/live` ar `/stats`-er shob number real hote hobe.

## Test

Local disposable database-e:

```bash
DATABASE_URL=postgresql://postgres@localhost:5432/testdb DIRECT_URL=postgresql://postgres@localhost:5432/testdb npm run db:migrate
DATABASE_URL=... DIRECT_URL=... npm run vestora:seed
DATABASE_URL=... npm run e2e:v1
```

## Test account (sob role)

```powershell
npm run demo:accounts
```

Vestora (investor 3 rokom, company 2 ta, 1 ta invite) ar purono API (admin, moderator, company, user) er account banay. Login tothyo `TEST_CREDENTIALS.local.md`-te (git-e jay na). Abar chalaile password notun hoy.

## Ei PC-te local database diye chalano

PC restart-er por database abar chalu koro (project folder `G:\All Project\unknown`-er `local-db`):

```powershell
& "C:\Program Files\PostgreSQL\17\bin\pg_ctl.exe" -D "G:\All Project\unknown\local-db" -l "G:\All Project\unknown\local-db\server.log" start
```

```powershell
npm run dev:local
```

## Render-e demo deploy

**1. Hosted Postgres** banao (Supabase ba Render Postgres). `.env`-e notun `DATABASE_URL` ar `DIRECT_URL` boshao, tarpor ei PC theke ekbar:

```powershell
npm run db:migrate
```

```powershell
npm run vestora:seed -- --allow-remote
```

```powershell
npm run demo:accounts -- --allow-remote
```

Sesh command `TEST_CREDENTIALS.local.md` abar lekhe (oi database-er password diye). Purono API-r demo wallet/product chaile `npm run seed:demo`.

**2. Code GitHub-e push**, tarpor Render-e "Web Service" ei repo-r sathe jora:

| Setting | Value |
|---|---|
| Build Command | `npm ci --include=dev && npm run build && npm run db:migrate && npm run vestora:seed -- --files-only` |
| Start Command | `npm start` |
| Health Check Path | `/live` |

**3. Environment variables** (Render dashboard):

| Key | Value |
|---|---|
| `NODE_VERSION` | `22` |
| `NODE_ENV` | `production` |
| `DATABASE_URL`, `DIRECT_URL` | Hosted database |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Server start korte lage (shudhu `/health` check-e use hoy) |
| `JWT_ACCESS_SECRET`, `OTP_SECRET` | Notun random (`.env.example`-e command) |
| `API_PUBLIC_URL` | `https://<service>.onrender.com` |
| `WEB_ORIGINS` | Frontend URL, jemon `http://localhost:3000,https://<site>.vercel.app` |
| `DEMO_LOG_CODES` | `true` (OTP code ar reset/invite link Render log-e dekhabe) |

**4. Frontend jora.** Frontend ar Render alada site, tai `SameSite=Lax` cookie sorasori jabe na (login thakbe na). Next.js-e proxy diye ek-i origin banao:

```ts
// next.config.ts
async rewrites() {
  return [{ source: '/v1/:path*', destination: 'https://<service>.onrender.com/v1/:path*' }];
}
```

Browser theke `NEXT_PUBLIC_API_URL=/v1`. Server component theke fetch korle puro Render URL lage.

**Demo-r simaboddhota:** Render-er disk deploy/restart-e muche jay (company upload thake na, demo PDF build-e abar toiri hoy). Free plan idle thakle ghumay, prothom request dhire. Proxy-r pichone sob user ek IP dekhate pare, tai rate limit (jemon ghonta-y 10 register) taratari lagte pare. Demo round gulo asol tarikhe close hoy (Tidewater banano-r 4 din por).

## Launch-er age lagbe

- **SMS ar email provider**: `core/notify.ts`. Ekhon development-e code/link server log-e print hoy; `NODE_ENV=production`-e kichui pathano hoy na.
- `.env`: `WEB_ORIGINS`, `API_PUBLIC_URL`, `TURNSTILE_SECRET_KEY` (`.env.example` dekho).
- Website ar API ek-i site-er subdomain-e rakhte hobe (`SameSite=Lax` cookie).
- File ekhon local disk-e. Ekadhik server instance hole `core/storage.ts`-e S3/Supabase Storage driver.
- Ekadhik instance hole `REDIS_URL` (shared rate limit + cache).

## Spec-e spasto chilo na, ei bhabe dhora hoyeche

- `/stats` funnel: prothom stage = koyta business review hoyeche, porer stage = koyta pass koreche.
- `remember: false` session: browser bondho porjonto, server-e 24 ghonta idle limit.
- `account_locked`: 15 minute. Company invite: 7 din meyad.
- Round-er `status`: target pura hole `funded`, deadline par hole `closed`.
- Live panel-e investor-er city na jana thakle desher naam.
- `/live` "aj" = Asia/Dhaka (spec-er open question).

## Phase 2

Commitment, payout, bank account, KYC session, statement, company report, payment schedule, email verification: table gulo ekhon-i ache, endpoint pore.
