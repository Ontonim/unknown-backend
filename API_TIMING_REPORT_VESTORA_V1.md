# Vestora v1 — Live API Timing Report

- **Server:** `https://unknown-backend-avdg.onrender.com/v1` (Render)
- **Date:** 2026-12-22
- **Method:** Browser (docs page) theke `fetch`, sequential call, `performance.now()` diye client-side total time (network + server). Service age wake kora hoyechilo, tai cold start count kora hoy ni.
- **Baseline:** Unknown route (`GET /v1/__nope` → 404), kono DB query nei → **~250ms**. Eta shudhu browser ↔ Render network RTT + Express overhead.
- **DB RTT:** Render server ↔ DB ~235ms (ager perf review theke). Tai `(p50 − 250) / 235` ≈ ekta request-e koyta DB round trip hocche, tar rough estimate.

## Result table (p50 er bhitti te sort kora, slowest age)

| # | API | Status | n | Avg (ms) | p50 (ms) | Min–Max (ms) | Est. DB round trips |
|---|-----|--------|---|---------:|---------:|-------------:|--------------------:|
| 4 | `POST /auth/login` | 200 | 5 | **5306** | 4699 | 4571–6830 | ~19 (+ password hash) |
| 1 | `POST /auth/register` | 201 | 6 | **4139** | 3753 | 3664–4965 | ~15 (+ password hash) |
| 3 | `POST /auth/register/{id}/otp/resend` | 200 | 1 | **3300** | 3300 | — | ~13 |
| 2 | `POST /auth/register/{id}/otp/verify` | 200 | 5 | **3083** | 2844 | 2625–4030 | ~11 |
| 3 | `POST .../otp/resend` (cooldown) | 429 | 2 | 1432 | 1434 | 1429–1434 | ~5 |
| 5 | `POST /auth/logout` | 204 | 1 | 1182 | 1182 | — | ~4 |
| 8 | `POST /auth/password/reset` (bad token) | 400 | 3 | 1176 | 947 | 939–1643 | ~3 |
| 6 | `GET /me` | 200 | 10 | 860 | 745 | 707–1200 | ~2 |
| 18 | `GET /company/application` (investor) | 403 | 5 | 724 | 724 | 705–753 | ~2 |
| 19 | `GET /company/documents` (investor) | 403 | 5 | 725 | 710 | 704–755 | ~2 |
| 20 | `GET /company/round` (investor) | 403 | 5 | 711 | 711 | 703–714 | ~2 |
| 17 | `POST /company-invitations/{token}/accept` (bad token) | 404 | 3 | 490 | 489 | 482–499 | ~1 |
| 16 | `GET /company-invitations/{token}` (bad token) | 404 | 3 | 558 | 473 | 472–728 | ~1 |
| 12 | `GET /live` | 200 | 6 | 358 | 254 | 226–954 | 0 (cache hit) |
| 9 | `GET /opportunities` | 200 | 6 | 289 | 250 | 228–488 | 0 (cache hit) |
| 13 | `GET /stats` | 200 | 6 | 248 | 246 | 232–270 | 0 (cache hit) |
| 14 | `GET /platform` | 200 | 6 | 247 | 250 | 240–254 | 0 (cache hit) |
| 7 | `POST /auth/password/forgot` | 202 / 429 | 5 | 257 | 249 | 233–296 | 0 (response age, kaj pore) |
| — | baseline 404 route | 404 | 6 | 250 | 248 | 236–277 | 0 |

Public GET (`/opportunities`, `/live`, `/stats`, `/platform`) gulo `cache: 'no-store'` diye mapa. Browser cache theke 3–10ms ashe (`Cache-Control: public, max-age=5 / 3600 / 86400`). Ekhane cache-er bairer number dewa.

## Ja dekha gelo

1. **Auth write path sobcheye slow (3–5 second).** `login`, `register`, `verify`, `resend`: protita request-e ~11–19-ta sequential DB round trip (protita ~235ms). Login sobcheye kharap (~4.7s p50). Ekhane password hash compare + session create + rate-limit check + audit/log write shob alada alada round trip-e hocche bole mone hocche.
2. **Rate-limit / cooldown check-o bhari.** `resend` 429 (cooldown) ferot dite-o ~1.4s lage (~5 round trip). Reject kora request-e eto query howar kotha na.
3. **Session-wala GET ~2 round trip.** `/me` ar `/company/*` (403): session lookup + user load alada query. Ek query-te (session `include` user) korle ~235ms kombe.
4. **Public read endpoint gulo thik ache.** Server-side cache hit korche, baseline-er shoman (~250ms), DB-te jacche na.
5. **`logout` ~4 round trip.** Shudhu session delete + cookie clear-e 1–2 round trip-ei hoye jawar kotha.

## Server ↔ DB latency (`/health`, 5 bar)

`/health` server-er bhitore ekta `SELECT 1` chalay. Tar `database.ms` aslo **233 / 234 / 234 / 466 / 700ms**, mane protibar 233ms-er gunitok (1, 2 ba 3 round trip). Local `.env`-e DB `aws-1-ap-southeast-1` (Singapore). Server ar DB dutoi Singapore-e thakle ekta round trip 1–3ms howar kotha, 233ms na. 233ms holo Singapore ↔ US-West (Oregon)-er moto latency. Browser theke baseline ~250ms-o server Asia-r baire thakar sathe mile. **Render service-er Region ashole Singapore kina check kora dorkar.** Shathe `/health` bolche `env: "development"`.

## Test kora jay ni / limitation

- `GET /opportunities/{slug}` ar `GET /opportunities/{slug}/documents/{documentId}`: DB-te kono opportunity nei (`data: []`), tai slug pawa jay ni.
- `POST /companies/applications`: call kora hoy ni. Eta real application banay, staff review queue-te junk dhuke jeto.
- `GET/POST /company/*` er success path: company user/invite token nei. Shudhu investor session-e 403 path mapa hoyeche.
- `POST /company/documents` (upload): test kora hoy ni.
- `reset`, `invitations`: shudhu invalid-token (error) path mapa.
- Sample choto (1–10 call). Number gulo browser-er network-o dhore, tai server-only time protita row theke ~250ms kom.
- Round trip count gulo estimate, query log diye confirm kora hoy ni.

## Test data ja toiri holo

- `perf.test<digits>@example.com` / `claude.test<digits>@example.com` email-e 7-ta investor user ar 1-ta pending registration (phone `+8801…`). Demo OTP `123456` diye verify kora. Dorkar hole DB theke muche felun.
