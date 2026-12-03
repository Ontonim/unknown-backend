# Backend: Express + Prisma + Supabase

Ekta production-ready backend starter. Ekhon shudhu **Health API** ar **Scalar API docs** ache, kintu pura infrastructure (database, cache, realtime socket, rate limit, logging, error handling) ready, jate notun API shohoje add kora jay ar pore boro traffic-e scale kora jay.

---

> **Vestora website API (`/v1`)**: setup, endpoint list ar test [VESTORA_API.md](VESTORA_API.md)-e.

## 1. Quick Start

```bash
cd backend
npm install
npm run db:migrate     # ekbar: Supabase e table toiri
npm run admin:create -- --username=superadmin --mobile=01700000000   # prothom ADMIN (password print hobe, save koro)
npm run dev            # development server (auto-reload)
```

| URL | Kaj |
|---|---|
| http://localhost:4000/docs | **Scalar API docs**, ekhan theke API dekha ar test kora jay |
| http://localhost:4000/openapi.json | OpenAPI spec (Postman/Insomnia e import kora jay) |
| http://localhost:4000/health | Full health check (server + Supabase + DB + cache + socket) |
| http://localhost:4000/live | Process jibito kina (DB touch kore na) |
| `/` | Auto `/docs` e redirect kore |

---

## 1.1 Roles, Registration ar Login

### Role 4 ta

| Role | Kivabe account hoy | Ki korte pare |
|---|---|---|
| `USER` | Public register | Normal user |
| `COMPANY` | Public register (`"role": "COMPANY"`) | Company account |
| `MODERATOR` | Shudhu ADMIN banay (`POST /api/admin/staff`) | User list dekhte pare |
| `ADMIN` | Prothom ta `npm run admin:create`, pore ADMIN banay | Shob kichu: staff banano, suspend/activate |

Public register diye `MODERATOR`/`ADMIN` hoyar upay nai (server reject kore).

### Registration flow

```
POST /api/auth/register      username, password, confirmPassword, mobile, role(USER|COMPANY)
        │  -> user toiri (PENDING_OTP), publicId (10 digit) backend generate, OTP pathay
        ▼
POST /api/auth/otp/verify    mobile, code
        │  -> account ACTIVE + auto login (accessToken + refreshToken pabe)
        ▼
Website e dhukbe.  Pore:  POST /api/auth/login  (username + password)
```

- **ID (`publicId`)**: backend 10 digit random number generate kore (sequential na), unique.
- **OTP**: 6 digit, 5 minute valid, max 5 bhul attempt, resend cooldown 60s, ghonta-y max 5 ta. DB-te OTP **hash** kore rakha hoy.
- **Development-e** OTP response-er `devOtp` field-e ar server log-e ashe (Scalar theke test-er subidhar jonno). Production-e **kokhono jay na**, SMS provider lagbe (`src/lib/otp.ts` e `sendOtpSms` e jorte hobe).
- OTP verify na kora registration same username/mobile diye abar register korle replace hoy.

### Login ar token

- `POST /api/auth/login`: **shob role ek-i endpoint**. Response-er `user.role` dekhe frontend dashboard thik kore.
- Optional `role` field: admin panel `"role":"ADMIN"` pathale USER-er credentials diye login hobe na (same `INVALID_CREDENTIALS` error).
- **Access token** JWT, 15 minute. Header: `Authorization: Bearer <accessToken>`.
- **Refresh token** 30 din, protibar use korle notun ekta pay (rotation). Purono token abar use korle sob session bondho (chori thekate). DB-te shudhu hash thake.
- Password hash: **scrypt** (Node built-in), OWASP parameter.
- Brute-force protection: login 10 bar/minute (IP + username), OTP verify 10 bar/10 minute, register 10 bar/ghonta.
- Admin suspend korle user-er sob session shathe shathe bondho (access token-o ar kaj kore na).

### Investor website API (`/api`)

Phase plan: [PHASES_README.md](PHASES_README.md). Test (shudhu local disposable database-e, age `db:migrate` ar `vestora:seed`): `npm run e2e:api`.

Public page: `GET /api/opportunities`, `/api/opportunities/:slug`, `/api/opportunities/:slug/documents/:id` (Bearer + approved KYC), `/api/live`, `/api/stats`, `/api/platform`, `POST /api/companies/applications`.

App shell (USER): `GET /api/me`, `/api/wallet/summary` (USD cents; purono BDT `/api/wallet` theke alada), `/api/notifications/unread-count`.

Identity check (USER): `GET /api/kyc`, `PUT /api/kyc/personal`, `PUT /api/kyc/address`, `POST /api/kyc/document`, `POST /api/kyc/selfie`, `POST /api/kyc/submit`. Photo `FILES_DIR/kyc/`-e (private).

Browse (doc 04): `GET /api/products`, `/api/products/:slug` (+ `documents/:id`, `unit-value`, `sales`, `updates`, `questions`), `/api/companies/:slug`, `/api/watchlist`, `/api/home`. **Purono BDT marketplace ekhon `/api/legacy/products`-e.**

Wallet (doc 05, USER): `/api/wallet/transactions`, `/deposit-options`, `/deposit-address`, `/withdrawals/quote`, `/withdrawals`, `/api/withdrawal-addresses`. Provider webhook: `POST /api/webhooks/crypto`.

Wallet admin (ADMIN): `/api/admin/crypto/withdrawals` (queue, approve, reject, hold), `/api/admin/settings/networks`.

Invest ar portfolio (doc 06, 07, USER): `GET /api/products/:slug/estimate`, `POST /api/investments` ar `/api/investments/:id/cancel` (`Idempotency-Key`), `PATCH /api/investments/:id`, `GET /api/investments?status=active|completed|cancelled`, `/api/investments/:id`, `/events`, `/api/portfolio/summary`. **Purono BDT investment ar portfolio ekhon `/api/legacy/investments`, `/api/legacy/portfolio`-e.**

Payout admin (ADMIN): `GET /api/admin/payouts/stuck`, `POST /api/admin/investments/:id/payout` (`dryRun`), `/cancel`, `/adjust`, `POST /api/admin/products/:id/sales/:period/release`. Shudhu test environment (`DEMO_MODE`): `POST /api/admin/test/investments/:id/mature`, `/pay-out-now`.

Notification ar account (doc 08): `GET /api/notifications`, `POST /api/notifications/read`, `GET|PUT /api/me/notification-settings`, `GET /api/statements` (+ `/:id/download`), `GET /api/me/devices` (+ `DELETE /:id`), `POST /api/me/2fa/setup|confirm|disable`, `PUT /api/me/password`, `POST /api/auth/login/2fa`. Admin: `POST /api/admin/products/:id/updates`.

**Website-er jonno:** (1) sign-in ar refresh call-e visitor-er `User-Agent` forward korte hobe, na hole device "Unknown device" ar `new_device` jay na. (2) Two-step chalu thakle `/api/auth/login` token na diye `{ twoFactor }` dey. (3) Password bodlale onno shob device sign out hoy.

**Speed mapa** (local disposable database): `npm run db:migrate` tarpor `npm run perf:api` (ek ek kore) ba `npm run loadtest:api` (ek shathe 50 connection).

#### Demo mode (asol SMS, email, crypto provider asha porjonto)

| `.env` | Ki kore |
| --- | --- |
| `DEMO_OTP=123456` | Shob SMS code (sign-up, two-step, withdraw, address, password reset) `123456`. `NODE_ENV=development`/`test` chhara upekkha |
| `CRYPTO_PROVIDER=test`, `CRYPTO_WEBHOOK_SECRET` | Nokol crypto (BNB Chain `BEP20` shoho). Production-e chole na |

Admin diye wallet demo (`/docs`-e "Demo ar admin"):

1. `POST /api/admin/test/networks/open`
2. `POST /api/admin/test/investors/:id/fake-deposit` `{ "asset": "USDT", "network": "BEP20", "amountCents": 50000 }` (10 second-e completed)
3. Investor withdraw kore (code `123456`) → `POST /api/admin/crypto/withdrawals/:id/approve` → `POST /api/admin/test/withdrawals/:id/complete`

Email pathano hoy na: development-e server log-e `[EMAIL:console]` line (switch mene). **Asol user-er age `DEMO_OTP` ar test provider muche felo.** Ei database-e asol user thakle demo chalio na: je keu `123456` diye password reset korte parbe.

**Payout kivabe:** `SCHEDULER_INTERVAL_SEC` por por `modules/invest/payout.ts`. Timer shesh holeo sales data puro (ar flag chara) na hole investment `calculating`-e opekkha kore; kichu andaj kora hoy na. Local demo data-y notun ghontar sales row ashe na, tai test korte `pay-out-now` use koro.

#### Local-e website diye test (demo data, nokol crypto provider)

`.env`-e `CRYPTO_PROVIDER=test` ar `CRYPTO_WEBHOOK_SECRET` (min 32 character). **Database local hote hobe** (`DATABASE_URL` ar `DIRECT_URL`):

1. `npm run db:migrate`
2. `npm run browse:seed` (company, product, sales; test provider thakle shob coin pair khole)
3. `npm run dev:local`
4. App-er Deposit screen theke address niye: `npm run wallet:test-deposit -- <address> USDT TRC20 100`
5. Invest kore payout dekhte: ADMIN `POST /api/admin/test/investments/:id/pay-out-now`

Test provider-er address **asol na**: oi address-e kokhono asol coin pathano jabe na. `NODE_ENV=production`-e test provider chalu hoy na.

Identity check review (ADMIN, `/docs`-e "Admin: identity check"): `GET /api/admin/kyc`, `GET /api/admin/kyc/:investorId`, `POST .../approve`, `POST .../reject`, `GET /api/admin/kyc/reject-reasons`.

### Auth endpoint list

| Method | Path | Kon role |
|---|---|---|
| POST | `/api/auth/register` | public |
| POST | `/api/auth/otp/verify` | public |
| POST | `/api/auth/otp/resend` | public |
| POST | `/api/auth/login` | public (shob role) |
| POST | `/api/auth/refresh` | public (refresh token lage) |
| POST | `/api/auth/logout` | public (refresh token lage) |
| GET | `/api/me` | login kora je-kono role |
| GET | `/api/admin/users` | ADMIN, MODERATOR |
| GET | `/api/admin/users/:id` | ADMIN, MODERATOR (profile, wallet, company, stats, ledger) |
| POST | `/api/admin/staff` | ADMIN |
| PATCH | `/api/admin/users/:id/status` | ADMIN (suspend / reactivate) |
| PATCH | `/api/admin/users/:id` | ADMIN (username, mobile, role, mobileVerified, company info) |
| POST | `/api/admin/users/:id/reset-password` | ADMIN (user password reset) |
| POST | `/api/admin/users/:id/adjust-balance` | ADMIN (wallet balance CREDIT, DEBIT, SET) |

### Admin Company & Product Control API list

| Method | Path | Kon role | Biboron |
|---|---|---|---|
| GET | `/api/admin/companies` | ADMIN, MODERATOR | Company list + status/search filter |
| GET | `/api/admin/companies/:id` | ADMIN, MODERATOR | Full company profile, wallet, products stats & ledger |
| POST | `/api/admin/companies/:id/approve` | ADMIN | Approve company application |
| POST | `/api/admin/companies/:id/reject` | ADMIN | Reject company application |
| POST | `/api/admin/companies/:id/suspend` | ADMIN | Suspend company |
| POST | `/api/admin/companies/:id/reactivate` | ADMIN | Reactivate suspended company |
| PATCH | `/api/admin/companies/:id` | ADMIN | Company info & owner user account edit/update |
| POST | `/api/admin/companies/:id/reset-password` | ADMIN | Reset company owner password |
| POST | `/api/admin/companies/:id/adjust-balance` | ADMIN | Adjust company wallet balance (CREDIT, DEBIT, SET) |
| PATCH | `/api/admin/products/:id` | ADMIN | Edit/update any product details by admin |

### Admin Investment & Early Settlement API list

| Method | Path | Kon role | Biboron |
|---|---|---|---|
| GET | `/api/admin/investments` | ADMIN, MODERATOR | Shob investment-er list + status/product/user filter |
| GET | `/api/admin/investments/:id` | ADMIN, MODERATOR | Investment detail + early payout preview options |
| POST | `/api/admin/investments/:id/settle-early` | ADMIN | Early payout (FULL 7 days, ACCRUED elapsed days, PRINCIPAL only, CUSTOM) |
| PATCH | `/api/admin/investments/:id/reschedule` | ADMIN | Reschedule maturity date / durationDays |
| POST | `/api/admin/products/:id/settle-investments-early` | ADMIN | Product-er shob active investment bulk early settle |

Shob request/response example `/docs`-e (Scalar) ache, shekhan theke "Test Request" diye test kora jay. Protected API-te Scalar-er **Authentication** section-e `accessToken` boshao.

### Notun API-te role guard dewa

```ts
import { authenticate, requireRole } from '../../middleware/auth';

router.get('/company/dashboard', authenticate, requireRole('COMPANY'), handler);
router.get('/reports', authenticate, requireRole('ADMIN', 'MODERATOR'), handler);
// handler e login kora user: req.auth.id, req.auth.role, req.auth.username
```

---

## 1.2 Cloudinary (image hosting)

Image Supabase Storage-e na, **Cloudinary**-te jabe. `.env`-e ei 3 ta lagbe (ekhon khali, pore bosabe):

| Variable | Kothay pabe |
|---|---|
| `CLOUDINARY_CLOUD_NAME` | Cloudinary Console -> Dashboard (**Product Environment Credentials**) -> Cloud name |
| `CLOUDINARY_API_KEY` | Console -> **Settings -> API Keys** (ba Dashboard-e) |
| `CLOUDINARY_API_SECRET` | Ekhane-i, "reveal" korle dekha jay |

- `API_SECRET` **shudhu backend `.env`-e** thakbe. Kokhono frontend, GitHub ba chat-e dio na.
- Ekta URL-o dewa jay: `CLOUDINARY_URL=cloudinary://<API_KEY>:<API_SECRET>@<CLOUD_NAME>` (ei 3 ta-r bodole), amra upore-r 3 ta alada variable use kori.
- NID/KYC-r moto sensitive image-er jonno upload-e `type: "authenticated"` use korbo (public URL hobe na, shudhu signed URL), ar user-er normal photo public hote pare. Eta upload code lekhar somoy kora hobe.

---

## 2. Ki ki technology use hoyeche (ar keno)

| Technology | Kaj | Keno |
|---|---|---|
| **Node.js 22 + TypeScript** | Runtime ar language | Type safety, bug kom |
| **Express 5** | HTTP server/framework | Shohoj, async error auto-handle kore |
| **Prisma 6** | Database ORM | Type-safe query, migration, Supabase Postgres er shathe kaj kore |
| **Supabase** | Postgres database + Auth + API | Managed DB, connection pooler, Auth ready |
| **Zod** | Env ar input validation | Bhul input shurutei dhore |
| **Socket.IO** | Realtime (WebSocket) | Instant data update client-ke pathate |
| **Redis (ioredis)** *(optional)* | Cache, rate-limit, socket sync | Multi-instance e shared state |
| **rate-limiter-flexible** | Rate limiting | Ek IP theke beshi request thamay (DDoS/abuse protection) |
| **Helmet** | Security HTTP header | XSS, clickjacking etc. protection |
| **CORS** | Cross-origin control | Frontend theke access control |
| **compression** | Gzip response | Bandwidth kom |
| **pino + pino-http** | Fast structured logging | Production e JSON log, dev e sundor |
| **Scalar** | API documentation UI | Modern, test kora jay |
| **autocannon** | Load testing | Kotota request handle kore ta mapa |
| **tsx** | TS direct run + watch | Dev e fast reload |

---

## 3. Folder structure

```
backend/
├── prisma/
│   ├── schema.prisma              # Database table er definition (model)
│   └── migrations/
│       └── 0001_init/migration.sql   # Table + index + RLS banano SQL
├── scripts/
│   ├── create-admin.ts            # Prothom ADMIN account banay
│   └── loadtest.ts                # Load test script (autocannon)
├── src/
│   ├── server.ts                  # Entry point: HTTP server + socket + graceful shutdown
│   ├── app.ts                     # Express app: middleware ar route jora dewa
│   ├── config/
│   │   └── env.ts                 # .env read + Zod diye validate
│   ├── lib/                       # Shared infrastructure
│   │   ├── password.ts            # scrypt password hash/verify
│   │   ├── tokens.ts              # JWT access token + refresh token
│   │   ├── otp.ts                 # OTP generate/hash/verify + SMS (console)
│   │   ├── prisma.ts              # Prisma client (ekta-i instance)
│   │   ├── supabase.ts            # Supabase client + ping function
│   │   ├── cache.ts               # Redis/memory cache
│   │   ├── realtime.ts            # Socket.IO server
│   │   └── logger.ts              # pino logger
│   ├── middleware/
│   │   ├── rateLimit.ts           # makeLimiter() + general /api limiter
│   │   ├── auth.ts                # authenticate (JWT) + requireRole(...)
│   │   └── errors.ts              # 404 + central error handler
│   ├── modules/
│   │   ├── auth/                  # schema.ts (validation), service.ts (logic), routes.ts
│   │   ├── profile/routes.ts      # GET /api/me
│   │   └── admin/routes.ts        # users list, staff create, suspend
│   ├── routes/
│   │   └── health.ts              # /health ar /live
│   └── docs/
│       ├── openapi.ts             # OpenAPI spec (API er list)
│       └── router.ts              # Scalar UI + /openapi.json serve
├── .env                           # Secret/config (git e jabe na)
├── .env.example                   # .env er sample
├── tsconfig.json
└── package.json
```

---

## 4. Request ki bhabe cholche (flow)

```
Client
  │
  ▼
Express app (src/app.ts), ei order-e:
  1. helmet          -> security header
  2. cors            -> frontend allow/deny
  3. compression     -> response gzip
  4. express.json    -> JSON body parse (max 100kb)
  5. pino-http       -> request log (docs/health bad)
  6. docsRouter      -> /docs, /openapi.json
  7. healthRouter    -> /health, /live   (rate limit er baire)
  8. "/"             -> /docs e redirect
  9. rateLimit       -> shudhu /api/* er jonno
 10. (tomar notun /api routes ekhane ashbe)
 11. notFound        -> 404 JSON
 12. errorHandler    -> shob error ekhane, sundor JSON response
```

---

## 5. Protita file ki kore

### `src/server.ts`: Entry point
- HTTP server toiri kore, Socket.IO attach kore.
- `keepAliveTimeout=65s`: Load balancer (60s idle timeout) er cheye boro, tai random 502 error ashe na.
- **Graceful shutdown**: `SIGTERM/SIGINT` pele notun request nena bondho kore, cholte thaka request shesh kore, DB/Redis connection bondho kore, tarpor exit kore. Deploy-er somoy request hariye jay na.
- `unhandledRejection` / `uncaughtException` log kore.

### `src/config/env.ts`: Environment validation
`.env` Zod diye validate kore. Kono variable bhul/missing hole server **shurutei** clear error diye bondho hoy, runtime-e na. `dbConfigured` flag bole `DATABASE_URL` thikmoto set kora ache kina.

### `src/lib/prisma.ts`
Process-e **ekta-i** `PrismaClient` (connection pool share hoy). Ekadhik banale connection shesh hoye jay.

### `src/lib/supabase.ts`
- `supabase`: Supabase client (publishable key diye). Ekhon use hoy na, kintu Auth/Storage/Realtime-er jonno ready.
- `pingSupabase()`: `/auth/v1/health` call kore Supabase API reachable kina check kore (4s timeout).

### `src/lib/cache.ts`: Cache layer
- `REDIS_URL` thakle **Redis**, na thakle **in-memory Map** (max 10,000 entry).
- Functions: `cacheGet`, `cacheSet`, `cacheDel`, `cacheGetOrSet`, `cacheVersion/cacheBump`, `pingRedis`.
- **Soft-fail**: cache fail korle request fail hoy na, DB theke data ashe.
- **TTL jitter** (±10%): sob key ek shathe expire hoye DB-te spike hoy na.
- **Single-flight** (`cacheGetOrSet`): ek-i key-r jonno 1000 request ek shathe ashle DB-te shudhu **1ta** query jay (cache stampede protection).
- **Namespace version** (`cacheBump`): write hole version barao, tahole purono list cache auto-invalid hoy, `SCAN` lage na.

### `src/lib/realtime.ts`: Socket.IO
- WebSocket + polling support.
- `REDIS_URL` thakle `@socket.io/redis-adapter` use kore: ekadhik server instance-er moddhe event sync hoy.
- Client auto `items` room-e join kore. `subscribe:account` diye specific room-e join kora jay.
- `emit(room, event, payload)`: kono room-e event pathate (API theke call korbe).
- Chhoto message limit (100kb), compression off (CPU bachate).

### `src/lib/logger.ts`
- **Development**: `pino-pretty` diye color-e ek line: `WARN: GET /api/x 404 1ms`.
- **Production**: structured **JSON** log (monitoring tool-er jonno).

### `src/middleware/rateLimit.ts`
- Per-IP limit (default **2000 request/second**, `.env` theke bodlano jay).
- Redis thakle sob instance-er jonno shared counter. Redis down hole memory-te fallback.
- Limit cross korle `429` + `Retry-After` header.

### `src/middleware/errors.ts`
Central error handler. Error type onujayi response:

| Error | Status | Code |
|---|---|---|
| `AppError` (nijer toiri) | tomar deya | tomar deya |
| Zod validation | 422 | `VALIDATION_FAILED` (+ `details`: field-wise message list) |
| Request body onek boro | 413 | `PAYLOAD_TOO_LARGE` |
| Prisma unique constraint (P2002) | 409 | `CONFLICT` |
| Prisma record not found (P2025) | 404 | `NOT_FOUND` |
| Prisma transaction/pool timeout (P2028, P2024) | 503 | `BUSY` (+ `Retry-After`) |
| DB unreachable | 503 | `DB_UNAVAILABLE` |
| Invalid JSON body | 400 | `BAD_JSON` |
| Onno shob | 500 | `INTERNAL` (detail user-ke dekhay na, shudhu log-e) |

### `src/routes/health.ts`
- `GET /health`: ek shathe check kore **server, Supabase API, Postgres (`SELECT 1`), cache, socket** ar protitar response time. Shob thik hole `200`, kono ekta fail hole `503` (`degraded`).
- `GET /live`: shudhu `{"status":"alive"}`, kono DB/network touch kore na. Load balancer/Kubernetes liveness probe-er jonno.

### `src/docs/openapi.ts` ar `router.ts`: Scalar docs
- `openapi.ts`: API-r list (OpenAPI 3.1 format). Server URL request theke dynamic neya hoy.
- `router.ts`: `/openapi.json` serve kore ar `/docs`-e **Scalar UI** dekhay (dark theme, `deepSpace`).
- `/docs`-er jonno alada **CSP header** set kora ache, karon Scalar CDN theke script/font load kore. Baki shob route-e Helmet-er strict CSP.
- Developer toolbar hide kora (`showDeveloperTools: 'never'`).

---

## 6. Environment variables (`.env`)

| Variable | Kaj | Example |
|---|---|---|
| `NODE_ENV` | `development` / `production` | `development` |
| `PORT` | Server port | `4000` |
| `SUPABASE_URL` | Supabase project URL | `https://xxx.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Supabase publishable key (public, safe) | `sb_publishable_...` |
| `DATABASE_URL` | Postgres **session pooler** URL (port **5432**, runtime query) | `...pooler.supabase.com:5432/postgres?connection_limit=10` |
| `DIRECT_URL` | Postgres **session/direct** URL (port **5432**, migration) | `...pooler.supabase.com:5432/postgres` |
| `REDIS_URL` | Redis (optional). Khali = in-memory cache | `redis://localhost:6379` |
| `CORS_ORIGIN` | Allowed frontend origin (comma diye ekadhik) / `*` | `https://myapp.com` |
| `RATE_LIMIT_POINTS` | Per IP, per window koyta request | `2000` |
| `RATE_LIMIT_WINDOW_SEC` | Window (second) | `1` |
| `TRUST_PROXY_HOPS` | API-r samne koyta proxy `X-Forwarded-For` jog kore (rate limit-er IP) | `1` |
| `JWT_ACCESS_SECRET` | Access token sign korar secret (min 32 char, random). **Bodlale sobai logout hoye jabe** | auto-generated |
| `OTP_SECRET` | OTP hash-er secret (min 32 char, random) | auto-generated |
| `ACCESS_TOKEN_TTL_SEC` | Access token koto second valid | `900` |
| `REFRESH_TOKEN_TTL_DAYS` | Refresh token koto din valid | `30` |
| `OTP_TTL_SEC` | OTP koto second valid | `300` |
| `SMS_PROVIDER` | Ekhon shudhu `console` (OTP log-e print) | `console` |
| `CLOUDINARY_CLOUD_NAME` / `_API_KEY` / `_API_SECRET` | Image hosting (pore use hobe) | khali |

> **Password-e special character** (`@ # / : ? , %`) thakle URL-e **encode** korte hobe: `@` -> `%40`, `#` -> `%23`, `,` -> `%2C`. Na korle `invalid domain character` error ashe.

> **Kokhono GitHub-e push korbe na `.env`.** `.gitignore`-e ache. `service_role`/secret key ar DB password kokhono frontend-e ba chat-e dio na.

---

## 7. Database (Prisma + Supabase)

### Duto URL keno?
- `DATABASE_URL` (port **5432**): **Session pooler**, long-running server-er jonno. `6543?pgbouncer=true` (transaction pooler) e protita query ~5 round trip nay (mapa: 715 ms vs 145 ms); sudhu serverless/onek instance hole use koro. Session pooler-e connection limit ache: instance x `connection_limit` pool size-er moddhe rakho.
- `DIRECT_URL` (port **5432**): Migration-er jonno (pooler-e DDL/migration thik cholte pare na).

### Table (ekhon)
Table gulo (`prisma/schema.prisma`, migration `0001_init`, RLS on):

| Table | Kaj |
|---|---|
| `users` | Shob role-er account (`role`: USER/COMPANY/MODERATOR/ADMIN, `status`: PENDING_OTP/ACTIVE/SUSPENDED, `publicId` backend generate) |
| `otp_codes` | OTP (hash kora), expiry, attempt count |
| `refresh_tokens` | Login session (token hash kora), revoke kora jay |

Notun model likhe migration banale notun table toiri hobe.

> Notun table-er migration-e **RLS (Row Level Security) on** kore dio (`ALTER TABLE "x" ENABLE ROW LEVEL SECURITY;`), jate Supabase publishable key diye REST API theke keu table pore na. Backend Prisma (`postgres` role) RLS bypass kore, tai app-e problem hoy na.

### Notun table/model add korar niyom

```bash
# 1. prisma/schema.prisma e model likho
# 2. migration toiri (DIRECT_URL lage):
npx prisma migrate dev --name add_something
# 3. production e apply:
npm run db:migrate
```

### Indexing / performance niyom
- Foreign key-te `@@index` dao.
- Composite index: `WHERE a = ? ORDER BY b DESC` hole `@@index([a, b(sort: Desc)])`.
- **Cursor pagination** (`cursor` + `take`) use koro, `skip/offset` na (boro table-e slow).
- Shudhu dorkari field `select` koro.
- `EXPLAIN ANALYZE` diye slow query dhore tarpor index banao, andaje beshi index dio na (write slow hoy).
- Taka/hishab-e **`Decimal`** use koro, kokhono `Float` na.
- Ekadhik table-e ek shathe write hole `prisma.$transaction()`, ar race condition-e atomic update/row lock use koro.

---

## 8. Notun API kivabe add korbe

**Step 1:** `src/routes/hello.ts`

```ts
import { Router } from 'express';
import { z } from 'zod';

export const helloRouter = Router();

helloRouter.get('/', async (req, res) => {
  const { name } = z.object({ name: z.string().default('world') }).parse(req.query);
  res.json({ message: `Hello ${name}` });
});
```

**Step 2:** `src/app.ts`-e jog koro (rate limit-er pore):

```ts
import { helloRouter } from './routes/hello';
app.use('/api', rateLimit);
app.use('/api/hello', helloRouter);
```

**Step 3:** `src/docs/openapi.ts`-er `paths`-e likho, tahole `/docs`-e dekha jabe ar test kora jabe:

```ts
'/api/hello': {
  get: {
    tags: ['Hello'], summary: 'Say hello',
    parameters: [{ name: 'name', in: 'query', schema: { type: 'string' } }],
    responses: { '200': { description: 'OK' } },
  },
},
```

Async function-e `throw` korle Express 5 nijei error handler-e pathay, `try/catch` lage na. Nijer error dite: `throw new AppError(404, 'NOT_FOUND', 'Message')` (`src/middleware/errors.ts`).

---

## 9. Realtime (Socket.IO) kivabe use korbe

**Server theke event pathano** (kono route/service-e):

```ts
import { emit } from '../lib/realtime';
emit('items', 'item:created', item);          // "items" room er sobai pabe
emit(`account:${id}`, 'balance:updated', data); // shudhu oi account er subscriber
```

**Client-e (browser):**

```js
import { io } from 'socket.io-client';
const socket = io('http://localhost:4000', { transports: ['websocket'] });
socket.on('item:created', (item) => console.log(item));
socket.emit('subscribe:account', 'ACCOUNT_ID');
```

Ekadhik server instance chalale `REDIS_URL` set korte hobe, nahole ek server-er event onno server-er client pabe na.

---

## 10. Cache kivabe use korbe

```ts
import { cacheGetOrSet, cacheDel, cacheBump, cacheVersion } from '../lib/cache';

// Read: cache e thakle seta, nahole DB theke ene cache kore (TTL 60s)
const { data, cache } = await cacheGetOrSet(`user:${id}`, 60, () =>
  prisma.user.findUnique({ where: { id } }),
);
res.set('X-Cache', cache).json(data);   // header e "hit" ba "miss" dekha jay

// Write: purono cache muche dao
await cacheDel(`user:${id}`);

// List cache: version diye ekbar-e sob invalid
const ver = await cacheVersion('users');
const key = `users:list:v${ver}:${page}`;
// ... write hole:
await cacheBump('users');
```

---

## 11. Production-e chalano

```bash
npx prisma generate
npx tsc -p tsconfig.json      # ba: npm run build
NODE_ENV=production npm start
```

> **Windows-e note:** `npm run dev` chalu thakle `npm run build` fail korte pare (Prisma engine file lock, `EPERM`). Tokhon shudhu `npx tsc -p tsconfig.json` chalao ba dev server bondho kore build koro.

---

## 12. Load test

```bash
npm run loadtest                                            # default: 100 connection, 15s
CONNECTIONS=500 DURATION=30 npm run loadtest                # beshi load
TARGET=https://my-api.com npm run loadtest                  # onno server e
```

Ei script `/live` (pure Node speed) ar `/health` (DB + Supabase + cache path) test kore, req/s, latency (avg, p99) ar error dekhay.

> Ek IP theke test korle **rate limiter** 2000 req/s-er por `429` dibe. Eta protection kaj korar proman. Asol throughput dekhte `.env`-e `RATE_LIMIT_POINTS=1000000` kore test koro.

Amader test-er shomoy ei number peyechi (dev machine, Australia-r DB-te, ekta Node process): `/live` ~3.7k req/s, cached DB-backed list ~2.7k req/s, **0 error**. Production-e (server DB-r kachakachi, ekadhik instance, Redis) onek beshi hobe.

---

## 13. 500k user-er jonno scale korar dhap

Code ekhon-i **stateless**, tai instance barale scale hoy. Dhap gulo:

| Dhap | Kaj |
|---|---|
| **1. Redis dao** | `REDIS_URL` set koro: cache, rate-limit, socket sob instance-er moddhe share hobe |
| **2. Ekadhik instance** | Docker/PM2/Kubernetes-e 5-10+ instance, load balancer (Nginx/ALB) er pichone |
| **3. Cloudflare/CDN** | Public GET response cache + DDoS protection |
| **4. DB pooler ar plan** | `DATABASE_URL` pooler-e thakbe (instance onek hole connection limit hisab koro). Supabase compute upgrade, read replica |
| **5. Heavy kaj queue-e** | BullMQ + Redis diye email/notification/report background-e |
| **6. Socket alada fleet** | Beshi concurrent connection hole socket server API theke alada kora |
| **7. Monitoring** | Sentry (error), Prometheus/Grafana (metric), slow query alert |

Rule of thumb: **90%+ read request cache/CDN-e shesh hobe**, DB-te shudhu write ar cache-miss jabe. 1ta Node instance simple cached request-e ~2-5k req/s dey, tai 20k req/s-er jonno ~8-10 instance lagbe.

---

## 14. Security checklist

- [x] Helmet (security header), CORS control
- [x] Input validation (Zod), body size limit (100kb)
- [x] Rate limiting (per IP)
- [x] Secret `.env`-e, `.gitignore`-e
- [x] Table-e RLS on (publishable key diye direct access nai)
- [x] Error-e internal detail leak hoy na
- [x] Graceful shutdown
- [ ] Production-e `CORS_ORIGIN` nirdisto domain-e set koro (`*` na)
- [ ] DB password regular bodlao, kokhono chat/git-e dio na
- [ ] Auth lagle Supabase Auth token verify middleware add koro (`supabase.auth.getUser(token)`)

---

## 15. Somossha hole (Troubleshooting)

| Error | Karon | Fix |
|---|---|---|
| `P1013 invalid domain character in database URL` | URL-e `[REGION]`/`[ ]` placeholder ba password-e special char encode kora nai | Real region boshao, password encode koro (`@`->`%40`) |
| `P1001 Can't reach database server` | Network/pooler somossha ba vul host | Internet check, Supabase Dashboard theke URL abar copy koro. Kokhono transient hoy |
| `/health` e `database not configured` | `.env`-e placeholder (`YOUR_PASSWORD_HERE`) roye geche | Real password boshao, server **restart** koro |
| `.env` bodlalam kintu kaj korche na | `tsx watch` `.env` change e restart hoy na | `Ctrl+C` diye abar `npm run dev` |
| `EPERM ... query_engine-windows.dll.node` (build/generate-e) | Dev server Prisma engine lock kore rekhese (Windows) | Dev server bondho koro ba shudhu `npx tsc` chalao |
| `EADDRINUSE: port 4000` | Age-r server ekhono cholche | Purono terminal bondho koro ba `PORT=4100` dao |
| `429 RATE_LIMITED` | Ek IP theke limit cross | Normal. Test-e `RATE_LIMIT_POINTS` barao |
| `503 BUSY` | Transaction/pool timeout (beshi load) | Instance/pool size barao, round-trip kom koro |
| `/docs` e blank/style nai | CSP block kore (CDN) | `src/docs/router.ts`-er CSP-te Scalar-er CDN allowed ache kina dekho |
| Log-e `304` | Normal, browser cache theke serve hoyeche | Kono somossha na |

---

## 16. Command cheat-sheet

| Command | Kaj |
|---|---|
| `npm run dev` | Dev server (auto-reload) |
| `npm run typecheck` | TypeScript error check (file toiri kore na) |
| `npm run build` | Prisma generate + TypeScript compile -> `dist/` |
| `npm start` | Compiled server chalao (production) |
| `npm run db:migrate` | Migration apply (`DIRECT_URL` lage) |
| `npm run db:generate` | Prisma client abar generate |
| `npm run admin:create -- --username=x --mobile=01XXXXXXXXX` | Prothom ADMIN banao (`--password=` na dile random, print hoy) |
| `npm run loadtest` | Load test |

---

## Wallet, Deposit, Cash Out, Company (Phase 1-3)

Migration: `npm run db:migrate` (0002_wallet_company). Test: `npm test`. Docs: `/docs`.

- Shob taka **poisha (BigInt)**-te DB-te, API-te taka (max 2 decimal).
- Taka move hoy shudhu `modules/wallet/service.ts` `moveFunds()` diye (wallet + ledger ek transaction-e). Ledger append-only (DB trigger).
- Deposit: USER/COMPANY `POST /api/deposits` -> ADMIN `POST /api/admin/deposits/:id/approve` -> Available barbe.
- Cash out: `POST /api/withdrawals` (Available -> Pending lock) -> ADMIN `pay` ba `reject`; user `cancel` korte pare.
- Company: COMPANY `POST /api/company/apply` -> ADMIN approve/reject/suspend/reactivate.
- Admin: `GET /api/admin/finance/summary` (`balanced` check), `/finance/users/:id/wallet`, `/finance/audit`.
- MODERATOR shudhu list dekhte pare; approve/pay/reject shudhu ADMIN.

---

## Product, Invest, Daily accrual, Auto payout (Phase 4-8)

**Flow:** Company deposit -> `POST /api/company/products` -> `submit` (reserve = target-er total profit lock) -> ADMIN `approve` (OPEN) ->
USER `POST /api/legacy/products/:id/invest` (joto khushi, bar bar, onek product-e) -> ADMIN `release` (taka company wallet-e) ->
COMPANY `fund-repayment` (principal + profit escrow-te) -> maturity-te **auto payout** -> user-er Available -> cash out.

- Protita investment-er alada timer: `maturesAt = invest-er shomoy + durationDays`. Pura payable (1050) durationDays-e bhag (150/din), `GET /api/legacy/portfolio/summary` ar `/api/legacy/investments` e "ekhon porjonto koto jomeche" dekhay. Eta hold, cash out kora jay na.
- Auto payout: `src/jobs/settlement.ts`. Server chalu hole sathe sathe catch-up, tarpor protibar `SCHEDULER_INTERVAL_SEC` (30s). Idempotent. Escrow-te taka na thakle payout atke thake, product `atRisk`, taka ashle nijei pay hoy.
- Demo: ADMIN `POST /api/admin/demo/advance-time {"days":7}` (shomoy egiye auto payout ekhuni). `DEMO_MODE=false` hole bondho.
- Admin: `/api/admin/products` (review, release, freeze, close, cancel+refund), `/api/admin/finance/summary` (`balanced` escrow shoho), `/api/admin/finance/dashboard`.
- Test: `npm test` (unit), `npm run e2e` (puro flow, shudhu **local disposable** DB-te: `DATABASE_URL=postgresql://.../testdb`). Demo data: `npm run seed:test && npm run seed:demo`.
- Migration: `npm run db:migrate` (0002 + 0003).
