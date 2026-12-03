   # Backend-এর পূর্ণ Work Flow

   কোন কাজের পর কোন কাজ হয়, কোন API ডাকে, কোন file-এ logic আছে, আর database-এ কী বদলায়। পুরোটা বর্তমান code (admin Phase ০–৮ সহ) থেকে লেখা।

   ## সূচিপত্র

   1. [বড় ছবি](#১-বড়-ছবি)
   2. [Server চালু হওয়া আর request-এর পথ](#২-server-চালু-হওয়া-আর-request-এর-পথ)
   3. [পুরো ব্যবসার flow এক নজরে](#৩-পুরো-ব্যবসার-flow-এক-নজরে)
   4. [Flow A: প্রথম admin](#flow-a-প্রথম-admin-আর-staff-login)
   5. [Flow B: কোম্পানি যোগ হওয়া](#flow-b-কোম্পানি-যোগ-হওয়া)
   6. [Flow C: Product আর campaign](#flow-c-product-তৈরি-থেকে-publish)
   7. [Flow D: Sales data আর unit value](#flow-d-sales-data-আর-unit-value)
   8. [Flow E: Investor registration আর login](#flow-e-investor-registration-আর-login)
   9. [Flow F: KYC](#flow-f-kyc)
   10. [Flow G: Deposit](#flow-g-টাকা-জমা-deposit)
   11. [Flow H: Invest](#flow-h-product-দেখা-আর-invest)
   12. [Flow I: Payout](#flow-i-maturity-আর-payout)
   13. [Flow J: Withdraw](#flow-j-টাকা-তোলা-withdraw)
   14. [Flow K: Admin পরিচালনা](#flow-k-admin-এর-দৈনিক-পরিচালনা)
   15. [টাকার হিসাব](#৪-টাকার-হিসাব-wallet-history-ledger)
   16. [Background job](#৫-background-job)
   17. [`/v1` আর পুরনো system](#৬-v1-আর-পুরনো-system)
   18. [কোথায় কী পাবেন](#৭-কোথায়-কী-পাবেন)

   ---

   ## ১. বড় ছবি

   তিন ধরনের মানুষ এই backend ব্যবহার করে:

   | কে | কী করে | API-র শুরু | Login কোন ধরনের |
   |---|---|---|---|
   | **Investor** | account, KYC, টাকা জমা, invest, তোলা | `/api/...` | JWT access token + refresh token |
   | **Company user** (owner / member) | product, sales data, campaign | `/api/company/...` | আলাদা staff session |
   | **Admin** | যাচাই, অনুমোদন, টাকা আর setting | `/api/admin/...` | staff session + TOTP |

   একজনের token অন্য অংশে চলে না।

   এছাড়া একই server-এ আরও দুটো আলাদা অংশ আছে: `/v1` (Vestora ওয়েবসাইট) আর `/api/legacy/...` (পুরনো BDT marketplace)।

   **ব্যবহৃত প্রযুক্তি:** Node.js, Express 5, TypeScript, Prisma, PostgreSQL, zod (input যাচাই), Redis (ঐচ্ছিক cache), Socket.io (realtime)।

   ---

   ## ২. Server চালু হওয়া আর request-এর পথ

   ### চালু হওয়ার সময় — `src/server.ts`

   1. `createApp()` দিয়ে Express app তৈরি (`src/app.ts`)।
   2. HTTP server আর realtime (socket) চালু।
   3. `PORT`-এ listen।
   4. `startScheduler()` — নিয়মিত job (ডিফল্ট ৩০ সেকেন্ড পরপর)।
   5. `/v1` session cleanup আর withdraw hold cleanup চালু।
   6. Product catalog আগেভাগে cache করা।

   ### প্রতিটি request যে ধাপে যায় — `src/app.ts`

   ```
   Request
   → helmet (security header)
   → CORS
   → compression
   → (crypto webhook হলে কাঁচা body, এখানেই আলাদা)
   → JSON parser (সর্বোচ্চ 100kb)
   → request log (গোপন link ঢেকে)
   → rate limit (/api)
   → router (কোন module)
         → কে ডাকছে (auth middleware)
         → অনুমতি আছে কি (permit / step-up)
         → input ঠিক কি (zod)
         → কাজ: database transaction
   → JSON response
   → ভুল হলে error handler
   ```

   ### দুই ধরনের পাহারাদার

   **Investor** — `src/middleware/auth.ts`
   - `Bearer` token যাচাই করে।
   - User-এর status database থেকে পড়ে (৩০ সেকেন্ড cache), তাই suspend করলে দ্রুত কার্যকর হয়।
   - Session শেষ হয়ে থাকলে (logout, password বদল, device মোছা) আটকায়।

   **Staff** — `src/modules/staff/core.ts`
   - `staffAuth`: token, ৩০ মিনিট নিষ্ক্রিয়তা, সর্বোচ্চ ১২ ঘণ্টা।
   - `adminOnly`: `/api/admin/*`।
   - `companyContext`: `/api/company/*`-এ company id সবসময় session থেকে নেয়। Admin হলে `Act-As-Company` header লাগে। Suspended company শুধু পড়তে পারে।
   - `permit('...')`: নির্দিষ্ট অনুমতি।
   - `stepUp`: ঝুঁকির কাজে authenticator code আবার চাই (৫ মিনিট বৈধ), `Step-Up-Token` header-এ।
   - `record(...)`: কে কী বদলাল, audit log-এ।

   ---

   ## ৩. পুরো ব্যবসার flow এক নজরে

   ```
   [A] প্রথম admin তৈরি ─→ admin login (password + TOTP)
                                 │
   [B] কোম্পানি আবেদন ─→ admin approve ─→ owner invite ─→ company login
                                                            │
   [C] company product draft ─→ submit ─→ admin approve ─→ campaign live
                                                            │
   [D] company sales data দেয় ─→ unit value হিসাব হয় ◀──────┘
                                    │
   [E] investor register ─→ OTP ─→ login
   [F] KYC জমা ─→ admin approve
   [G] crypto deposit ─→ webhook ─→ wallet-এর Available
   [H] product বাছা ─→ estimate ─→ invest ─→ campaign pool বাড়ে
                                    │
   [I] সময় শেষ ─→ job unit value দেখে ─→ payout ─→ Available (বা auto-renew)
   [J] ঠিকানা ─→ quote ─→ অনুরোধ ─→ code ─→ admin approve ─→ provider পাঠায়
   [K] admin সবকিছু তদারকি করে: investor, deposit, treasury, setting
   ```

   **নির্ভরতা:** B ছাড়া C হয় না, C ছাড়া H হয় না, F আর G ছাড়া H হয় না, D ছাড়া I আটকে থাকে।

   ---

   ## Flow A: প্রথম admin আর staff login

   **File:** `src/modules/staff/auth.ts`, `src/modules/staff/admins.ts`, `scripts/create-first-admin.ts`

   1. প্রথম admin script দিয়ে তৈরি হয়:
      ```
      npm run admin:create-first
      ```
   2. `POST /api/staff/auth/login` — email আর password। উত্তরে একটা challenge।
   3. `POST /api/staff/auth/2fa` — authenticator code। এবার access ও refresh token।
   4. `GET /api/staff/me` — আমি কে, কী অনুমতি।
   5. ঝুঁকির কাজের আগে `POST /api/staff/auth/step-up`।
   6. `POST /api/staff/auth/refresh`, `POST /api/staff/auth/logout`।

   **অন্য staff যোগ:** `POST /api/admin/admins/invites` → email-এ link → `GET /api/staff/invites/:token` → `POST /api/staff/invites/:token/accept`।

   **Password ভুলে গেলে:** `POST /api/staff/auth/password-reset` → `.../confirm`।

   **অনুমতি:** admin সব পারে। Company **member**: product তৈরি, draft edit, sales লেখা, content। **Owner**: সাথে team, submit, campaign pause/request, audit আর funding দেখা।

   **Table:** `StaffUser`, `StaffSession`, `StaffToken`, `StaffChallenge`, `StaffLoginAttempt`।

   ---

   ## Flow B: কোম্পানি যোগ হওয়া

   **File:** `src/modules/vestora/company/applications.ts`, `src/modules/staff/companies.ts`

   1. **আবেদন:** `POST /v1/companies/applications` (login লাগে না)।
      - Captcha যাচাই (key দেওয়া থাকলে), ঘণ্টায় সীমিত সংখ্যা।
      - একই registration number ৩০ দিনের মধ্যে আবার এলে `409`।
      - Reference তৈরি হয়, যেমন `APP-2026-0001`।
   2. **Admin দেখে:** `/api/admin/applications`।
   3. **সিদ্ধান্ত:**
      - `:id/approve` → `ListedCompany` তৈরি + owner invite + email।
      - `:id/request-info` → কোম্পানি একই email থেকে আবার জমা দিলে আগের আবেদনটাই হালনাগাদ হয়।
      - `:id/reject` বা `:id/mark-duplicate`।
   4. **Owner invite গ্রহণ** → password ও TOTP বসায় → company login।
   5. **Profile আর team:** `/api/company/profile`, `/api/company/team`।

   Admin সরাসরিও company তৈরি, edit, suspend আর owner বদল করতে পারে (`/api/admin/companies`)।

   **অবস্থা:** `received → waiting_for_company → received → approved / rejected / duplicate`

   ---

   ## Flow C: Product তৈরি থেকে publish

   **File:** `src/modules/staff/products.ts`, `src/modules/staff/requests.ts`, `src/modules/browse/campaign.ts`

   1. **ছবি/document upload:** `POST /api/company/files`।
   2. **Draft তৈরি:** `POST /api/company/products` — শুরুতে শুধু নাম লাগে।
   3. **পূরণ:** `PATCH /api/company/products/:id` — বর্ণনা, plan, investor-এর অংশ, min/max, target, তারিখ, ঝুঁকি।
   4. **Submit (owner):** `POST .../:id/submit` — সব তথ্য ঠিক আছে কিনা যাচাই, তারপর `in_review`।
   5. **Admin review:** `GET /api/admin/products`
      - `:id/request-changes` → comment সহ ফেরত → company ঠিক করে আবার submit।
      - `:id/approve` → একই transaction-এ:
      - product publish
      - নতুন `Campaign` (শুরুর সময় ভবিষ্যতে হলে `scheduled`, না হলে `live`)
      - unit value formula বসে
      - audit, owner-দের email

   **Product-এর অবস্থা:** `draft → in_review → changes_requested → in_review → approved`

   **Campaign-এর অবস্থা:** `scheduled → live ⇄ paused`, pool ভরলে `fully_funded`, সময় শেষে `closed`, সব payout হলে `completed`। অবস্থা পড়ার সময়ই সময় আর pool দেখে হিসাব হয় (`effectiveStatus`)।

   ### Publish হওয়ার পর পরিবর্তন

   | কাজ | Company owner | Admin |
   |---|---|---|
   | Pause | সরাসরি (`/campaign/pause`) | সরাসরি |
   | Resume, close | request যায় (`202`) | সরাসরি (close-এ step-up) |
   | শর্ত বদল, ঝুঁকি সরানো | `POST .../:id/requests` | সরাসরি edit (কারণ লিখতে হয়) |
   | পুরনো sales সংশোধন | `correction` request | preview দেখে apply |

   Admin `/api/admin/requests` থেকে approve বা reject করে। একই product-এ একই ধরনের একটাই pending request থাকতে পারে।

   ---

   ## Flow D: Sales data আর unit value

   **File:** `src/modules/staff/sales.ts`, `src/lib/unitValue.ts`, `src/modules/browse/series.ts`

   1. Company প্রতি period (ঘণ্টা বা দিন) এর তথ্য দেয়:
      - একটা একটা: `PUT /api/company/products/:id/sales/:period`
      - CSV: `POST .../sales/import` (preview) → `.../import/:importId/commit`
   2. প্রতিটা লেখা `SalesRow`-তে যায়, audit হয়।
   3. Unit value হিসাব:

   ```
   পরিবর্তন = (লাভ × investor-এর অংশ%) ÷ pool
   নতুন value = আগের value × (1 + পরিবর্তন)
   ```
      - পরিবর্তন প্রতি period-এ সর্বোচ্চ সীমার বাইরে যায় না।
      - Formula তিন রকম: `profit_based`, `revenue_based` (revenue × margin), `manual`।
   4. Admin formula আর candle বদলাতে পারে: `unit-value-formula/preview` → `PUT unit-value-formula`, `PUT candles/:t`, `unit-value/recalculate`।
   5. Data দেরি হলে job company-কে email করে।
   6. যে period দিয়ে payout হয়ে গেছে সেটা **lock** — আর সরাসরি বদলানো যায় না (`409 period_locked`), শুধু correction।

   Company update আর investor-এর প্রশ্নের উত্তরও এই অংশে: `staff/content.ts`।

   ---

   ## Flow E: Investor registration আর login

   **File:** `src/modules/auth/routes.ts`, `service.ts`, `sessions.ts`, `codes.ts`

   ### Registration
   1. `POST /api/auth/register` — username, mobile, password।
      - Password hash হয়, `User` তৈরি (`PENDING_OTP`)।
      - আগের অসমাপ্ত registration থাকলে মুছে যায়।
      - OTP পাঠানো হয় (এখন SMS provider `console`, মানে server log-এ)।
   2. `POST /api/auth/otp/verify` — সীমিত সংখ্যক চেষ্টা। ঠিক হলে `ACTIVE`, সাথে সাথে login।
   3. `POST /api/auth/otp/resend`।

   ### Login
   1. `POST /api/auth/login`।
   2. Two-step চালু থাকলে token না দিয়ে `challengeId` → `POST /api/auth/login/2fa`।
   3. পাওয়া যায় access token (ছোট মেয়াদ) আর refresh token (লম্বা মেয়াদ)।
   4. `POST /api/auth/refresh`, `POST /api/auth/logout`।

   ### Password
   `password/forgot` → `password/reset` (সব device থেকে logout)।

   ### Login-এর পর
   - `GET /api/me` — profile, platform notice।
   - `/api/me/devices`, `/api/me/2fa...`, `/api/me/password`, `/api/me/notification-settings` (`account/routes.ts`)।

   ---

   ## Flow F: KYC

   **File:** `src/modules/kyc/routes.ts`, `service.ts`, `admin.ts`, `photos.ts`

   1. `GET /api/kyc` — কোন ধাপে আছি।
   2. `PUT /api/kyc/personal`
   3. `PUT /api/kyc/address`
   4. `POST /api/kyc/document`
   5. `POST /api/kyc/selfie`
   6. `POST /api/kyc/submit` → admin-এর অপেক্ষা।
   7. Admin: `GET /api/admin/kyc` → `GET .../:investorId` (ছবি দেখা audit হয়)।
      - `approve` → notification, এখন invest করা যায়।
      - `reject` → কারণ আর কোন ধাপ আবার করতে হবে → investor ঠিক করে আবার submit।
      - `revoke` → আগে approve করা কিন্তু ভুল প্রমাণিত: KYC rejected + account **frozen**।

   **অবস্থা:** `not_started → pending → approved / rejected` (rejected হলে আবার জমা দেওয়া যায়)

   ---

   ## Flow G: টাকা জমা (Deposit)

   **File:** `src/modules/investor-wallet/routes.ts`, `provider.ts`, `events.ts`, `core.ts`

   1. `GET /api/wallet/deposit-options` → কোন coin আর network খোলা। তারপর `GET /api/wallet/deposit-address` → নিজের ঠিকানা (KYC approved লাগে, frozen বা deposit pause হলে বন্ধ)। ইতিহাস: `GET /api/wallet/transactions`।
   2. বাইরে থেকে সেই ঠিকানায় USDT/USDC পাঠায়।
   3. Provider `POST /api/webhooks/crypto`-তে খবর দেয় (signature যাচাই হয়)।
   4. `processEvent` → `deposit`:

   | পরিস্থিতি | কী হয় |
   |---|---|
   | ঠিকানা কারও না | `UnmatchedDeposit`-এ জমা, admin পরে মেলায় |
   | ভুল network বা minimum-এর কম | `failed` |
   | Confirmation বাকি | wallet-এর **Pending** বাড়ে |
   | Confirmed | Pending → **Available**, notification |
   | পরে fail | Pending থেকে বাদ |

   - একই payment-এর খবর বারবার এলেও টাকা একবারই যোগ হয় (`chainKey` + lock)।

   **Admin:** `GET /api/admin/deposits`, `POST .../match`, `POST .../:id/reverse`।

   > `.env`-এ `CRYPTO_PROVIDER=none` হলে deposit/withdraw বন্ধ। `test` হলে নকল provider (শুধু development)। আসল provider এখনো যুক্ত হয়নি।

   ---

   ## Flow H: Product দেখা আর invest

   **File:** `src/modules/browse/routes.ts`, `catalog.ts`, `src/modules/invest/routes.ts`, `service.ts`

   ### দেখা
   `GET /api/home` → `/api/products` → `/api/products/:slug` → `.../unit-value`, `.../sales`, `.../updates`, `.../questions`, `.../documents/:id`; `/api/companies/:slug`; watchlist।

   ### Invest
   1. `GET /api/products/:slug/estimate` — সম্ভাব্য ফল (নিশ্চয়তা না)।
   2. `POST /api/investments` — plan, lock-এর দিন, amount, auto-renew।

   | Plan | মেয়াদ | লোকসান |
   |---|---|---|
   | `high_risk` | ২৪ ঘণ্টা | investor বহন করে |
   | `low_risk` | ৭ বা ১৫ দিন | আসল টাকা সুরক্ষিত |

   3. একটা transaction-এ পরপর যাচাই:
      - KYC approved?
      - account frozen না?
      - investment pause করা নেই তো?
      - product publish করা?
      - campaign row lock করে অবস্থা `live`?
      - plan, min, max, বাকি জায়গা ঠিক?
   4. সব ঠিক হলে (`openInvestment`):
      - wallet: Available কমে, invested বাড়ে
      - `ListedInvestment` (শুরুর unit value, fee%, maturity সময়, cancel-এর শেষ সময়)
      - campaign-এর pool আর investor সংখ্যা বাড়ে
      - history + ledger entry
   5. ইচ্ছা হলে:
      - `POST /api/investments/:id/cancel` — সাধারণত ১৫ মিনিটের মধ্যে, পুরো টাকা ফেরত।
      - `PATCH /api/investments/:id` — auto-renew চালু/বন্ধ।
   6. দেখা: `/api/portfolio/summary`, `/api/investments`, `/api/investments/:id/events`।

   ---

   ## Flow I: Maturity আর payout

   **File:** `src/jobs/settlement.ts`, `src/modules/invest/payout.ts`, `src/lib/payout.ts`

   কেউ কোনো API ডাকে না; job নিজে চালায় (`runPayoutTick`)।

   1. যে campaign-এর সময় শেষ, সেটা `closed`।
   2. যে investment-এর সময় শেষ, তার period-গুলোর sales data খোঁজে।
   3. **Data নেই বা সন্দেহজনক** → `calculating`, অপেক্ষা। ২ ঘণ্টার বেশি আটকালে "stuck": company-কে email, admin দেখে `/api/admin/payouts/stuck`।
   4. **Data পুরো** → হিসাব:

   ```
   gross  = amount × শেষ unit value ÷ শুরু unit value
   profit = gross − amount          (low risk-এ ঋণাত্মক হলে 0)
   fee    = profit > 0 হলে profit × fee%   (ডিফল্ট 2.5%)
   payout = amount + profit − fee
   ```

   5. `settleInvestment` এক transaction-এ:
      - status `paid_out` (একবারই সম্ভব)
      - Available-এ payout
      - history আর ledger (লাভ reserve fund থেকে, fee platform revenue-তে, লোকসান reserve-এ)
      - ব্যবহৃত sales period lock
      - notification
   6. **Auto-renew** চালু আর campaign `live`, জায়গা আছে → নতুন investment; না হলে টাকা wallet-এই থাকে, জানানো হয়।
   7. সব investment শেষ → campaign `completed`।

   **Admin হাতে করতে পারে:** payout, cancel, adjust (`/api/admin/investments/:id/...`), আটকে থাকা sales period release।

   ---

   ## Flow J: টাকা তোলা (Withdraw)

   **File:** `src/modules/investor-wallet/addresses.ts`, `withdrawals.ts`, `admin.ts`

   1. `POST /api/withdrawal-addresses` → code আসে।
   2. `.../:id/confirm` → ঠিকানা নিশ্চিত। নতুন ঠিকানায় অপেক্ষার সময় (ডিফল্ট ২৪ ঘণ্টা)।
   3. `GET /api/wallet/withdrawals/quote` → fee আর network fee দেখা।
   4. `POST /api/wallet/withdrawals` (`Idempotency-Key` সহ):
      - frozen না, quote বৈধ, হিসাব বদলায়নি
      - Available → **Pending** (টাকা আটকে রাখা)
      - SMS code
   5. `POST /api/wallet/withdrawals/:id/confirm` → `awaiting_review`, history-তে দেখা যায়। ভুল বেশি হলে বা মেয়াদ শেষ হলে টাকা ফেরত।
   6. **Admin** (`/api/admin/withdrawals`):
      - `approve` (step-up) বা `approve-batch`
      - `reject` → টাকা ফেরত, investor কারণ দেখে
      - `hold` / `release-hold`
   7. Approve **database-এ লেখার পর** provider-কে পাঠানো হয়।
   8. Provider webhook: `broadcast` → `sent`; `completed` → টাকা বেরিয়ে গেল, fee revenue-তে; `failed` → ফেরত।

   ```
   awaiting_code → awaiting_review ⇄ on_hold → approved → sent → completed
         ↓               ↓                         ↓
      expired         rejected                   failed        (তিন ক্ষেত্রেই টাকা ফেরত)
   ```

   ---

   ## Flow K: Admin-এর দৈনিক পরিচালনা

   | কাজ | API | File (`src/modules/staff/`) |
   |---|---|---|
   | Dashboard, কাজের inbox | `/api/admin/dashboard`, `/inbox` | `settings.ts` |
   | Investor দেখা, edit, note | `/api/admin/investors` | `investors.ts` |
   | Freeze / unfreeze / close | `/investors/:id/...` | `investors.ts` |
   | 2FA reset, password link, device মোছা | `/investors/:id/...` | `investors.ts` |
   | Balance adjustment (step-up) | `/investors/:id/adjustments` | `investors.ts` |
   | Investment list ও detail | `/api/admin/investments` | `investments.ts` |
   | Reserve, revenue, ledger | `/api/admin/treasury` | `treasury.ts` |
   | Company-কে টাকা পাঠানো/ফেরত লেখা | `/companies/:id/funding` | `treasury.ts` |
   | Fee, rule | `/api/admin/settings` | `settings.ts` |
   | জরুরি বন্ধ | `/api/admin/emergency` | `settings.ts` |
   | বার্তা পাঠানো | `/api/admin/messages` | `../notifications/admin.ts` |
   | Audit log | `/api/admin/audit-log` | `routes.ts` |
   | Network setting | `/api/admin/settings/networks` | `../investor-wallet/admin.ts` |

   Company নিজের দিক দেখে: `/api/company/dashboard`, `/funding`, `/audit-log`।

   ### Act-As-Investor (investor-এর হয়ে কাজ)
   1. `POST /api/admin/investors/:id/act-as` (step-up) → একটা link/token।
   2. `POST /api/auth/act-as/exchange` → সীমিত সময়ের investor session।
   3. এই অবস্থায় করা কাজে admin-এর নাম থেকে যায়; code-এর বদলে admin-এর authenticator লাগে।
   4. `GET /api/admin/act-as`, `DELETE .../:sessionId` দিয়ে বন্ধ।

   File: `src/modules/auth/actAs.ts`, `src/lib/actAs.ts`।

   ### বদলানো যায় এমন rule (ডিফল্ট)

   | Rule | মান |
   |---|---|
   | Cancel করার সময় | ১৫ মিনিট |
   | নতুন ঠিকানার অপেক্ষা | ২৪ ঘণ্টা |
   | Data "দেরি" ধরা হয় | ৬০ মিনিট পর |
   | অস্বাভাবিক মান | ৩ গুণ |
   | Company payment-এর সময় | ৭ দিন |
   | Reserve সতর্কতা | $10,000-এর নিচে |

   জরুরি switch: investment, deposit, withdrawal আলাদা করে pause, আর platform notice।

   ---

   ## ৪. টাকার হিসাব: wallet, history, ledger

   সব টাকা **cent**-এ পূর্ণসংখ্যা হিসেবে রাখা হয়।

   | স্তর | Table | কাজ |
   |---|---|---|
   | Wallet | `InvestorWallet` | এখনকার balance: Available, Pending, plan অনুযায়ী invested |
   | History | `WalletTransaction` | investor যা দেখে |
   | Ledger | `PlatformLedgerEntry` | কোন account থেকে কোন account-এ গেল |

   তিনটাই **একই transaction**-এ লেখা হয়।

   ```
   বাইরে ─deposit→ pending ─→ investor_available ─invest→ product_pool
                                 ▲                            │
                                 └──── payout (আসল) ──────────┘
                     reserve_fund ─── লাভ ──→ investor_available
            investor_available ─── fee ──→ platform_revenue
   ```

   **ডবল হওয়া ঠেকানোর উপায়**
   - `Idempotency-Key`: একই request দুবার এলে একবারই কাজ (`src/lib/idempotency.ts`)।
   - Row lock: campaign-এর pool বেশি ভরে না।
   - অবস্থা "claim" করা: একই investment দুবার payout হয় না।

   প্রতি ঘণ্টায় ledger আর wallet মিলিয়ে দেখা হয়; গরমিল হলে admin-দের email।

   ---

   ## ৫. Background job

   `src/jobs/settlement.ts` প্রতি `SCHEDULER_INTERVAL_SEC` (৩০ সেকেন্ড) পরপর এই ক্রমে চালায়। আগেরটা শেষ না হলে নতুনটা শুরু হয় না, আর একটা fail করলে বাকিগুলো থামে না।

   | ক্রম | Job | কাজ |
   |---|---|---|
   | ১ | `runSettlementTick` | পুরনো BDT marketplace |
   | ২ | `runLifecycleTick` | campaign আর request-এর অবস্থা |
   | ৩ | `runPayoutTick` | investor payout |
   | ৪ | `sendClosingSoon` | "শিগগির বন্ধ হবে" notification |
   | ৫ | `runDataLateTick` | data দেরি, আটকে থাকা payout |
   | ৬ | `runLedgerCheckTick` | হিসাব মেলানো |
   | ৭ | `sendPendingEmails` | জমা email (এখন console-এ) |

   আলাদা: `vestora/cleanup.ts` (পুরনো session), `investor-wallet/cleanup.ts` (code না দেওয়া withdraw-এর টাকা ফেরত)।

   ---

   ## ৬. `/v1` আর পুরনো system

   ### `/v1` — Vestora ওয়েবসাইট (`src/modules/vestora/`)
   আলাদা user table, cookie session, নিজের error format।
   - `/v1/auth/register` → OTP → `login`; `/v1/me`
   - `/v1/opportunities` — সুযোগের তালিকা ও detail
   - `/v1/live`, `/stats`, `/platform`
   - `/v1/companies/applications` → invite → `/v1/company/application`, `documents`, `round`

   শুধু company application অংশটা নতুন admin app-এর সাথে যুক্ত (Flow B)।

   ### `/api/legacy/...` — পুরনো BDT marketplace
   নতুন flow-র `/api/wallet/...` path-এর পাশাপাশি পুরনো module-ও `/api/wallet`, `/api/deposits`, `/api/withdrawals`-এ আছে, গুলিয়ে ফেলবেন না। Module: `company`, `products`, `investments`, `deposits`, `withdrawals`, `wallet`, `admin`। নিজস্ব wallet ও ledger। নতুন flow-র সাথে টাকা মেশে না।

   ---

   ## ৭. কোথায় কী পাবেন

   ```
   src/
   server.ts          চালু আর বন্ধ
   app.ts             কোন URL কোন module-এ
   config/env.ts      .env পড়া ও যাচাই
   middleware/        auth, error, rate limit
   lib/               সাধারণ টুল: payout, unitValue, settings, audit, idempotency, cache
   jobs/              scheduler
   docs/              OpenAPI (চালু অবস্থায় /docs)
   modules/
      auth, profile, account, kyc     investor-এর পরিচয়
      browse, public                  দেখার পাতা
      investor-wallet                 deposit, withdraw
      invest                          investment, payout, ledger
      staff                           admin + company app
      notifications, statements
      vestora                         /v1
      বাকিগুলো                          পুরনো BDT
   prisma/schema.prisma  সব table
   scripts/              seed, test, admin তৈরি
   ```

   ### কোনো কিছু খুঁজতে হলে
   1. URL-এর শুরু দেখে `src/app.ts`-এ router খুঁজুন।
   2. Admin/company হলে `src/modules/staff/routes.ts`।
   3. সেই module-এর `routes.ts` → আসল logic `service.ts` বা পাশের file।
   4. Table দেখতে `prisma/schema.prisma`।

   ### Local-এ পুরো flow পরীক্ষা
   `npm run dev`, তারপর `http://localhost:4000/docs`। স্বয়ংক্রিয় test: `npm run e2e:api`।

   > **সাবধান:** `.env`-এর database আসল Supabase হলে test বা seed script চালাবেন না; আলাদা local database ব্যবহার করুন। আর migration `0012`, `0013` না চালানো database-এ admin অংশ কাজ করবে না।
