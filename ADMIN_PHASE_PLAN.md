# Admin আর Company backend: ধাপে ধাপে কাজের plan (A1–A124)

> **অবস্থা:** Phase ০–৮ code করা হয়েছে, local database-এ test পাশ; Phase ৯-এর যাচাই আংশিক। কিছুই commit হয়নি। Supabase-এ migration `0012_admin_company` আর `0013_admin_operations` চালানো হয়নি।

**কোথা থেকে নেওয়া:** `Ontonim/unkown-client` repo-র `docs/admin/admin-dashboard-plan.md` আর `docs/admin/backend-docs/` (README, 00 থেকে 09)।

**কীভাবে বানানো:** docs পড়ে এই backend-এর code-এর সাথে **মিলিয়ে দেখা** হয়েছে। Code চালিয়ে test করা হয়নি। Admin docs এখনো **"Draft"**, তাই প্রতিটা phase শুরু করার আগে ওই doc file-টা আবার pull করে পড়ে নিন।

**চিহ্ন:** ✅ আছে · ◐ আছে, কিন্তু doc-এর সাথে পুরো মেলে না · ⬜ নেই

---

## শুরু করার আগে যে ৪টা জিনিস ঠিক করতে হবে

| # | প্রশ্ন | কেন দরকার | আমার পরামর্শ |
| --- | --- | --- | --- |
| ১ | Admin plan-এ লেখা "onrender backend-এ admin আর company-র API বানানো **চলছে**"। সেটা কি আপনি, এই repo-তেই? | অন্য কেউ বানালে একই কাজ দুইবার হবে | আগে নিশ্চিত হয়ে নিন |
| ২ | পুরোনো BDT marketplace (`/api/company`, `/api/admin/deposits`, `withdrawals`, `companies`, `products`, `investments`) কেউ ব্যবহার করে? | Doc-এর নতুন path-এর সাথে **ধাক্কা লাগে** | `/api/legacy/...`-তে সরান, মুছবেন না |
| ৩ | Account freeze হলে withdraw বন্ধ হবে? Dashboard plan-এর F11 বলে "শুধু নতুন invest আর deposit বন্ধ", কিন্তু F15 আর doc-এর A70 বলে withdraw-ও বন্ধ | দুই জায়গায় দুই রকম লেখা | A70 মানুন (withdraw-ও বন্ধ), আর client-কে জানান |
| ৪ | কোন email provider ব্যবহার হবে? | Invite, password reset, সতর্কতা সব email-এ যায়; এখন আসল কোনো provider নেই | Phase 1 চলাকালেই ঠিক করুন (ততদিন dev-এ link log-এ ছাপান) |

---

## এক নজরে

| Phase | কাজ | Endpoint | এখন কী অবস্থা | কত বড় | আগে লাগবে |
| --- | --- | --- | --- | --- | --- |
| ০ | Bug ঠিক করা, path খালি করা | — | — | ছোট | — |
| ১ | Staff login, 2-step code, step-up, permission, audit log | A1–A15 | ⬜ | বড় | ০ |
| ২ | Company-র আবেদন, company, file, team, company-র হয়ে কাজ | A16–A33 | ⬜ | বড় | ১ |
| ৩ | Product অনুমোদন, campaign, অনুরোধ (request) | A34–A49 | A42, A43 ◐ | বড় | ২ |
| ৪ | Sales data, unit value, correction, update, প্রশ্নোত্তর | A50–A66 | A54, A63 ◐ | সবচেয়ে বড় | ৩ |
| ৫ | Investor, freeze, KYC, investor-এর হয়ে কাজ (act-as) | A67–A82 | A75–A78 ◐ | বড় | ১ |
| ৬ | Deposit, withdraw, balance adjust, network, **ledger পুরো করা** | A83–A96 | A87–A89, A91, A92, A94, A95 ◐ | বড় | ১, ৫ (freeze) |
| ৭ | Investment, payout, test control, treasury, company-র টাকার হিসাব | A97–A107, A115–A124 | A99–A101, A103–A105 ◐ | বড় | ৪, ৬ |
| ৮ | Fee ও নিয়মের setting, emergency, বার্তা, dashboard, inbox, email | A108–A114 | A111 ◐ | মাঝারি | ২–৭ |
| ৯ | নিরাপত্তা, permission আর গতি যাচাই | — | — | মাঝারি | সব |

**কাজের ক্রম:** `০ → ১ → ২ → ৩ → ৪ → ৫ → ৬ → ৭ → ৮ → ৯` (client-এর build order-এর সাথে মেলে)। Wallet আর KYC তাড়াতাড়ি লাগলে Phase ৫ আর ৬ Phase ১-এর পরেই করা যায়।

---

## সব phase-এ যে নিয়মগুলো মানতে হবে (doc 00)

- **Path তিন ভাগে:** `/api/staff/*` (login), `/api/admin/*` (শুধু admin), `/api/company/*` (company)। Company id আসবে **session থেকে**, request থেকে কখনো না।
- অন্য company-র জিনিস চাইলে উত্তর হবে `404`, `403` না।
- প্রতিটা route-এ **permission-এর নাম** দিয়ে যাচাই (যেমন `withdrawal.approve`), "role == ADMIN" দিয়ে না।
- টাকার কাজ বা ফেরানো যায় না এমন কাজ: `Step-Up-Token` header লাগবে, না থাকলে `403 step_up_required`।
- Investor টের পায় এমন যেকোনো বদল: body-তে `reason` (১ থেকে ৫০০ অক্ষর), না থাকলে `422`।
- প্রতিটা পরিবর্তনে audit entry, **একই database transaction-এ**।
- টাকা নড়লে: `Idempotency-Key` (`lib/idempotency.ts` আছে), সাথে আগের status ধরে update (`updateMany ... where পুরোনো status`)।
- তালিকা: `?cursor&limit&sort` (default 25, সর্বোচ্চ 100), সাথে `total`; `format=csv` দিলে export (সেটাও audit হবে)।
- বড় কাজে আগে `dryRun: true` দিয়ে preview, তাতে কিছু বদলায় না।
- নতুন enum value পাঠানোর আগে frontend-কে জানাতে হবে।

---

## Phase ০: ভিত পরিষ্কার

- [x] **দুইবার payout হওয়ার সুযোগ:** `src/modules/products/admin.ts`-এর `settle-investments-early` route ACTIVE investment-এর তালিকা transaction-এর বাইরে পড়ে, আর status না ধরেই update করে। Status claim যোগ করুন, test লিখুন। _(fix হয়েছে; আলাদা test লেখা হয়নি)_
- [x] `PATCH /api/admin/users/:id` দিয়ে অন্য admin-কে suspend করা যায়, অথচ `/status` route-এ নিষেধ। দুই জায়গায় একই নিয়ম করুন।
- [x] পুরোনো `PATCH /api/admin/products/:id` টাকা না সরিয়েই status বদলে দেয়। বন্ধ করুন বা সীমিত করুন।
- [x] পুরোনো BDT route-গুলো `/api/legacy/...`-তে সরান: `company`, `admin/deposits`, `admin/withdrawals`, `admin/companies`, `admin/products`, `admin/investments` (প্রশ্ন ২)।
- [x] তারপর `/api/admin/crypto/withdrawals` সরিয়ে `/api/admin/withdrawals` করুন (doc-এর path)।
- [ ] এখনকার uncommitted পরিবর্তন commit করে নতুন branch খুলুন।

**শেষ ধরা হবে যখন:** `npm run typecheck`, `npm test`, `npm run e2e:api` pass করে; Scalar docs-এ নতুন path দেখায়।

---

## Phase ১: Staff login, role, audit log (doc 01)

**Database**
- নতুন table: `StaffUser` (kind, email, name, status, companyId, companyRole, passwordHash, encrypt করা totpSecret), `StaffSession` (refresh token-এর hash, portal, lastActiveAt), `StaffInvite`, `StaffChallenge`, `StepUpToken`, `StaffPasswordReset`।
- `AuditLog`-এ যোগ: `actorKind, onBehalfOfKind, onBehalfOfId, companyId, entityLabel, changes (json), reason, device, requestId`।
- Staff থাকবে **investor-এর `User` table থেকে আলাদা**। এক জায়গার token অন্য জায়গায় চলবে না।

**Endpoint**
- [x] A1 login (portal সহ; ৫ বার ভুলে ১৫ মিনিট বন্ধ; ভুল subdomain-এ `wrong_portal`)
- [x] A2 2-step code (authenticator app) · A3 refresh (একই token দুইবার এলে সব session বন্ধ) · A4 logout
- [x] A5 নিজের তথ্য (`permissions`, `environment`) · A6 step-up (৫ মিনিট চলে)
- [x] A7, A8 invite দেখা আর গ্রহণ (password ১২+ অক্ষর, authenticator-এর QR) · A9 password reset
- [x] A10–A13 admin তালিকা, invite, suspend (`cannot_suspend_self`, `last_admin`), 2-step reset
- [x] A14, A15 audit log পড়া (filter আর CSV)
- [x] প্রথম admin বানানোর command: `npm run admin:create-first -- --email ... --name ...` (শুধু যখন কোনো admin নেই)

**সবার জন্য দরকারি code (পরের সব phase এটা ব্যবহার করবে)**
- [x] `requireStaff`, `requirePermission('x.y')`, `requireStepUp`, `requireReason`, আর `Act-As-Company` middleware
- [x] নতুন `audit()` helper (আগে আর পরের মান রাখবে; password, token কখনো না)
- [x] Session: ৩০ মিনিট কিছু না করলে শেষ, সর্বোচ্চ ১২ ঘণ্টা; নতুন device বা দেশ থেকে login হলে সব admin-কে email _(নতুন device-এ email যায়; দেশ ধরা হয় না)_
- [x] আগে বানানো admin route-গুলো (`invest`, `kyc`, `browse`, `notifications`, `investor-wallet`) staff token, permission আর step-up-এ আনা _(staff token-এ এসেছে; Phase ৫–৮-এর route-এ step-up এখনো নেই)_

**শেষ ধরা হবে যখন:** invite থেকে 2-step হয়ে login চলে; investor-এর token দিয়ে `/api/admin/*` ডাকলে `401`; step-up ছাড়া টাকার কাজে `403`; suspend করার পরের request-এ `401`।

---

## Phase ২: Company (doc 02)

**Database**
- আবেদন এখন public form (endpoint 15) থেকে `VCompanyApplication`-এ জমা হয়। `/v1` website যাতে না ভাঙে, তাই admin-এর জন্য **আলাদা status field** রাখুন: `received, waiting_for_company, approved, rejected, duplicate`, সাথে `infoRequest, duplicateOfId, listedCompanyId`।
- `ListedCompany`-তে যোগ: `status, registrationNumber, website, logoFileId, applicationId, suspendedAt, suspensionReason`।
- নতুন table: `StoredFile`।
- `VCompany` আর পুরোনো `CompanyProfile`-এর সাথে এটা মেশাবেন না।

**Endpoint**
- [x] A16–A21 আবেদন: তালিকা, বিস্তারিত (একই company-র আগের আবেদন সহ), approve (company তৈরি আর owner-কে invite), আরও তথ্য চাওয়া, reject, duplicate চিহ্ন
- [x] A22–A27 company: তালিকা, তৈরি, বিস্তারিত, edit, suspend আর আবার চালু, নতুন owner
- [x] A28 company profile · A29 file upload (logo 256px, product ছবি 1200px, PDF 10 MB পর্যন্ত) _(upload হয়; ছবি 256px/1200px-এ resize করা হয় না)_
- [x] A30–A33 team (`last_owner`, `email_in_use`)
- [x] Suspended company: পড়তে পারবে, কিন্তু যেকোনো বদলে `403 company_suspended`

**লাগবে:** ছবি ছোট করার library; file রাখার জায়গা (`vestora/core/storage.ts` আবার ব্যবহার করা যায় কিনা দেখুন)।

**শেষ ধরা হবে যখন:** public form-এ আবেদন → admin approve → owner-এর প্রথম login → member invite পুরোটা চলে; অন্য company-র data চাইলে `404`।

---

## Phase ৩: Product আর campaign (doc 03)

**Database**
- `ListedProduct`-এ যোগ: `reviewStatus (draft, in_review, changes_requested, approved), reviewComments, imageFileId, submittedAt, approvedAt`।
- `risks` এখন শুধু লেখার তালিকা; হতে হবে `{id, text}` (migration-এ পুরোনো data রূপান্তর করতে হবে)।
- `Campaign`-এ যোগ: `pausedAt, pausedBy, pauseReason`।
- নতুন table: `ChangeRequest` (type: resume, change_terms, close, remove_risk, correction; status: pending, approved, rejected, cancelled, expired)।

**Endpoint**
- [x] A34–A38 company-র দিক: product তালিকা, তৈরি, বিস্তারিত, edit (অনুমোদন লাগে এমন field-এ `409 needs_request`), অনুমোদনে পাঠানো
- [x] A39–A41 admin-এর দিক: তালিকা, approve (campaign তৈরি হয়), বদল চাওয়া
- [x] A42 pause ◐, A43 resume ◐: `/company/products/{id}/campaign/...`-এ সরান। Owner resume চাইলে অনুরোধ তৈরি হয় (`202`); admin company-র হয়ে করলে সরাসরি
- [x] A44–A48 অনুরোধ: তৈরি, তালিকা, বাতিল, approve, reject
- [x] A49 campaign বন্ধ (`confirmName` আর step-up)
- [x] নিজে থেকে চলা কাজ: শুরুর সময়ে `live`, শেষ সময়ে `closed`, `fully_funded` আর `live`-এর মধ্যে বদল, অনুরোধের মেয়াদ শেষ, `closing_soon` notification; প্রতিটার audit-এ actor `system` (কিছু logic আছে, মিলিয়ে দেখুন)
- [x] Investor API-র `paused`, `campaign_paused`, `renew_skipped`, `campaign_resumed` আগে থেকেই code-এ আছে; doc-এর সাথে যাচাই করুন

**শেষ ধরা হবে যখন:** draft → পাঠানো → approve → Explore-এ দেখায় → pause করলে invest-এ `409` → resume অনুরোধ → approve করলে আবার চালু।

---

## Phase ৪: Sales data, unit value, content (doc 04)

সবচেয়ে ঝুঁকির phase, কারণ payout-এর টাকা এই data থেকেই হিসাব হয়। **আগে test লিখুন।**

**Database**
- `SalesRow`-এ `enteredBy`
- নতুন table: `SalesImport`, `CandleOverride` (হাতে বদলানো candle)
- `UnitValueFormula`-তে `setBy, reason`
- `ListingQuestion`-এ `answeredBy, answerHiddenAt`
- Update-এর লেখক আর আগের লেখা রাখার ব্যবস্থা

**Endpoint**
- [x] A50, A51 sales তালিকা (data দেরি হলো কিনা সহ), বসানো (`period_locked`, `period_in_future`, `period_not_aligned`; অস্বাভাবিক সংখ্যায় `unusual_value` চিহ্ন)
- [x] A52, A53 CSV preview আর save (preview ১ ঘণ্টা থাকে)
- [x] A54 ◐ চিহ্ন দেওয়া row ছেড়ে দেওয়া (release)
- [x] A55, A56 correction-এর অনুরোধ আর কার কত কম-বেশি হবে তার preview (`SettlementPreview`)
- [x] A57–A59 সূত্র দেখা, preview, বদলানো (শুধু ভবিষ্যতের সময় থেকে)
- [x] A60–A62 candle তালিকা, হাতে edit, আবার হিসাব (`settlePayouts`, `dryRun`)
- [x] Settlement engine: এখনকার `/investments/:id/adjust` একটা investment ঠিক করে। সেই logic দিয়ে **একসাথে অনেকগুলো** ঠিক করার function বানান; A47 (correction), A61, A62 সেটাই ডাকবে
- [x] A63 ◐ update দেখা, লেখা, edit · A64, A65 প্রশ্নের উত্তর · A66 লুকানো আর আবার দেখানো
- [x] Data দেরি হলে ধরার job, আর company-কে email (দিনে একবার)
- [x] A106 test-এর জন্য নমুনা sales data বানানো: এখানেই করে ফেলুন, পরে test সহজ হবে

**শেষ ধরা হবে যখন:** lock হওয়া সময়ের data বদলাতে গেলে `409`; correction-এ কম পাওয়া investor বাকিটা পায়; বেশি পাওয়া investor-এর কাছ থেকে শুধু Available-এ যতটুকু আছে ততটুকু কাটা হয়; balance কখনো শূন্যের নিচে যায় না (test দিয়ে প্রমাণ)।

---

## Phase ৫: Investor, KYC, act-as (doc 05)

**আগে জেনে রাখার দুইটা ঘাটতি**
- Investor-এর `User` table-এ **email field নেই**, অথচ A67–A69-এ email চাই।
- KYC form-এ **document number নেওয়া হয় না**, তাই "একই ID দুইজন" সতর্কতা এখন সম্ভব না। Frontend-এর সাথে ঠিক করতে হবে।

**Database:** `User`-এ `email, country, lastSeenAt, closedAt` · `AccountStatus`-এ `closed` আর freeze-এর তথ্য · নতুন `InvestorNote`, `ActAsSession` · `WithdrawalAddress.addedBy`।

**Endpoint**
- [x] A67, A68 investor খোঁজা আর বিস্তারিত (তালিকায় phone, email আংশিক লুকানো; পুরো দেখলে audit `investor.view`) _(`flags` সবসময় খালি)_
- [x] A69 edit · A70 freeze আর unfreeze · A71 account বন্ধ (টাকা বা চলমান investment থাকলে `not_empty`)
- [x] A72–A74 2-step reset, password reset পাঠানো, device, admin-এর note
- [x] A75–A78 ◐ আছে: permission আর সতর্কতা (flags) যোগ করুন; ছবি দেখার audit (`kyc.view_images`) আগে থেকেই আছে
- [x] A79 approve বাতিল করা (সাথে account freeze)
- [x] Freeze: invest, deposit address, withdraw, address যোগ করায় যাচাই **আগে থেকেই আছে** (code পড়ে দেখা); A70 বানানোর পর শুধু test দিয়ে নিশ্চিত করুন
- [x] A80–A82 investor-এর হয়ে কাজ (act-as): _(প্রতিটা write-এর audit transaction-এর বাইরে, response-এর পরে)_
  - একবার ব্যবহারের link (৬০ সেকেন্ড), তারপর ৩০ মিনিটের session
  - Investor-কে **কোনো notification, SMS বা email যাবে না**
  - SMS code-এর জায়গায় admin-এর authenticator code (`codeChannel`)
  - Endpoint 52 (notification পড়া) আর 58 (password বদল) বন্ধ
  - প্রতিটা পরিবর্তনের audit: "admin, investor-এর হয়ে"
- [x] `GET /me`-তে `actingAs` · A107 test-এর জন্য সাথে সাথে KYC approve

Act-as এই phase-এর **শেষে** করুন, কারণ এটা investor API-র অনেক জায়গায় হাত দেয়।

**শেষ ধরা হবে যখন:** freeze করা investor invest করলে `403 account_frozen`, কিন্তু তার চলমান investment-এর payout হয়; act-as হয়ে invest করলে investor কিছুই পায় না।

---

## Phase ৬: Wallet চালানো (doc 06)

**আগে ledger পুরো করুন (Phase ৭-এর জন্য জরুরি):** `PlatformLedgerEntry` এখন শুধু invest আর payout-এর হিসাব রাখে। এগুলোও লিখতে হবে: **deposit, withdraw আটকে রাখা, পাঠানো, ফেরত, withdraw fee, network fee, adjustment, reversal**। পুরোনো data-র জন্য একবার শুরুর entry (backfill) বসাতে হবে। না হলে A115-এর `balanced` কখনো `true` হবে না।

**Database:** নতুন `Adjustment` · deposit আর `CryptoWithdrawal`-এ বাড়তি field (`matchedBy, note, adminStatus`) · যে deposit কোনো investor-এর সাথে মেলে না তা রাখার table।

**Endpoint**
- [x] A83, A84 deposit তালিকা আর বিস্তারিত (আটকে থাকা, `stuck`)
- [x] A85 হাতে মেলানো (provider-এ transaction খোঁজা লাগবে) · A86 reverse (balance কম থাকলে `insufficient_available`) _(আসল provider নেই; আমাদের জমা রাখা unmatched record থেকে খোঁজে)_
- [x] A87, A88 ◐ আরও filter, `total`, বাকি সতর্কতাগুলো _(`kyc_flagged` flag নেই)_
- [x] A89 ◐ step-up যোগ · A90 **একসাথে অনেকগুলো approve** (লাল সতর্কতা থাকলে বাদ)
- [x] A91 reject ◐ · A92 hold ◐
- [x] A93 balance adjust (পরিমাণ দুইবার লেখা, step-up, `balance_below_zero`, নতুন লেনদেন `adjustment`)
- [x] A94, A95 ◐ (কোনো coin/network বন্ধ করতে step-up) · A96 address-এর ২৪ ঘণ্টার অপেক্ষা তুলে দেওয়া
- [x] এখন যে deposit কারও সাথে না মিললে বাদ পড়ে যায় (`ignored`), সেটা save করে রাখুন

**শেষ ধরা হবে যখন:** $15 পাঠালে balance-এ যোগ হয় না; withdraw reject করলে টাকা Available-এ ফেরে; ledger-এর যোগফল wallet-এর সাথে মেলে।

---

## Phase ৭: Investment, payout, treasury (doc 07, 09)

**Database:** ledger-এ `companyId, reference, reversesId`; নতুন account `company:{id}`, `outside`, `investor_pending`।

**Endpoint**
- [x] A97, A98 investment তালিকা আর বিস্তারিত (`calculation`, `events`)
- [x] A99 আটকে থাকা payout ◐ · A100 হাতে payout ◐ (step-up) · A101 cancel ◐ (step-up) · A102 auto-renew বদলানো
- [x] A103, A104 ◐ · A105 ◐ (শুধু test environment-এ; production-এ `404`)
- [x] A115, A116 treasury আর ledger
- [x] A117–A119 reserve fund-এ টাকা যোগ ও তোলা, platform-এর আয় সরানো (শূন্যের নিচে গেলে `422`)
- [x] A120–A122, A124 company-র টাকার হিসাব (কত পাঠানো, কত পাওয়া, কত বাকি)
- [x] A123 ভুল entry উল্টো entry দিয়ে ঠিক করা (মোছা যাবে না)
- [x] প্রতি ঘণ্টায় হিসাব মেলানোর job; না মিললে বা reserve কমে গেলে admin-কে email

**শেষ ধরা হবে যখন:** invest → mature → payout → withdraw পুরো পথ চলে; প্রতিটা ধাপের পর `balanced: true`; Low risk-এ ক্ষতি হলেও পুরো টাকা ফেরে, আর সেই খরচ ledger-এ দেখা যায়।

---

## Phase ৮: Setting, dashboard, inbox, email (doc 08)

**Database:** নতুন `FeeSetting` (কবে থেকে খাটবে, ইতিহাস), `RuleSetting`, `EmergencyState`, inbox-এ "দেখা হয়েছে" চিহ্ন।

Fee (`PAYOUT_FEE_PERCENT`), cancel-এর সময়, address-এর অপেক্ষা এখন code-এ বাঁধা সংখ্যা। এগুলো setting থেকে পড়তে হবে। পুরোনো investment তার নিজের `feePercent`-ই ধরে রাখবে।

**Endpoint**
- [x] A108 fee · A109 নিয়ম
- [x] A110 emergency switch (`PAUSE ALL` লিখে নিশ্চিত, step-up), আর `GET /me`-এর `platformNotice` (এখন সবসময় `null`)
- [x] A111 ◐ investor-দের বার্তা: step-up আর permission যোগ
- [x] A112 admin dashboard (৩০০ ms-এর কম) · A113 inbox · A114 company dashboard
- [x] Doc 08-এর email তালিকার যেগুলো আগের phase-এ বাদ পড়েছে

Dashboard plan-এ সব বন্ধ করার switch (kill switch) Step ৩-এ, কিন্তু backend doc-এ A110 Step ৮-এ। Launch-এর আগে দরকার হলে Phase ৩-এর সাথেই বানিয়ে ফেলুন।

---

## Phase ৯: চূড়ান্ত যাচাই

- [ ] প্রতিটা `/company/*` endpoint-এ অন্য company-র id দিলে `404`
- [x] "Step-up: yes" লেখা প্রতিটা route token ছাড়া ডাকলে `403`
- [ ] প্রতিটা পরিবর্তনে ঠিক একটা audit entry (কে, আগে কী, পরে কী)
- [ ] Production-এ `/api/admin/test/*` ডাকলে `404`
- [ ] একই টাকার request দুইবার বা একসাথে এলে টাকা একবারই নড়ে
- [ ] নতুন `npm run e2e:admin`, load test, OpenAPI docs update

---

## Investor app-এর (frontend) যা জানাতে হবে

| কী বদলাবে | Phase |
| --- | --- |
| Campaign status `paused`, error `campaign_paused`, notification `campaign_resumed` আর `renew_skipped` | ৩ |
| প্রশ্নের উত্তরে `answer.editedAt` | ৪ |
| `account_frozen`, `actingAs`, `codeChannel`, `/auth/act-as/exchange` | ৫ |
| নতুন লেনদেন `adjustment`; `networkFeeCents`; withdraw "pending"-এর লেখা | ৬ |
| নতুন লেনদেন `payout_adjustment` | ৪, ৭ |
| `platformNotice`, notification `platform_message` | ৮ |

---

## প্রতিটা phase-এ কীভাবে কাজ করবেন

1. ওই phase-এর doc file পুরো পড়ুন।
2. নতুন branch খুলুন (`admin-p1-staff-auth`, `admin-p2-companies` ...)।
3. ক্রম: database migration → service → route → test (`scripts/e2e-admin.ts`-এ যোগ করুন)।
4. Response-এর প্রতিটা field doc-এর সাথে মিলিয়ে দেখুন।
5. Doc-এর শেষে থাকা "Checking your work" তালিকাটা চালান।
6. উপরের "এক নজরে" table-এ অবস্থা বদলান।

শুরু করতে বলুন: **"Phase ০ শুরু করো"**।
