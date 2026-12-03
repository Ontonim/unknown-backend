# Backend-এর সম্পূর্ণ প্রসেস: রেজিস্ট্রেশন থেকে টাকা তোলা পর্যন্ত

এই ডকুমেন্টে ধাপে ধাপে লেখা আছে কোন API কখন কল হয়, কী পাঠাতে হয়, সার্ভার ভেতরে কী করে, আর এরপর কোন ধাপ আসে।

> কোড পড়ে লেখা হয়েছে। API চালিয়ে যাচাই করা হয়নি।

## সূচিপত্র

- [০. শুরুর আগে জানা দরকার](#০-শুরুর-আগে-জানা-দরকার)
- [১. পুরো যাত্রা এক নজরে](#১-পুরো-যাত্রা-এক-নজরে)
- [২. রেজিস্ট্রেশন](#২-রেজিস্ট্রেশন)
- [৩. OTP যাচাই](#৩-otp-যাচাই)
- [৪. লগইন, টোকেন, লগআউট](#৪-লগইন-টোকেন-লগআউট)
- [৫. অ্যাপের প্রথম স্ক্রিন](#৫-অ্যাপের-প্রথম-স্ক্রিন)
- [৬. KYC (পরিচয় যাচাই)](#৬-kyc-পরিচয়-যাচাই)
- [৭. প্রোডাক্ট দেখা](#৭-প্রোডাক্ট-দেখা)
- [৮. টাকা জমা (Deposit)](#৮-টাকা-জমা-deposit)
- [৯. বিনিয়োগ (Invest)](#৯-বিনিয়োগ-invest)
- [১০. পোর্টফোলিও](#১০-পোর্টফোলিও)
- [১১. স্বয়ংক্রিয় Payout](#১১-স্বয়ংক্রিয়-payout)
- [১২. টাকা তোলা (Withdraw)](#১২-টাকা-তোলা-withdraw)
- [১৩. নোটিফিকেশন, স্টেটমেন্ট, নিরাপত্তা](#১৩-নোটিফিকেশন-স্টেটমেন্ট-নিরাপত্তা)
- [১৪. অ্যাডমিনের কাজ](#১৪-অ্যাডমিনের-কাজ)
- [১৫. Vestora ওয়েবসাইট (/v1)](#১৫-vestora-ওয়েবসাইট-v1)
- [১৬. পুরনো BDT মার্কেটপ্লেস](#১৬-পুরনো-bdt-মার্কেটপ্লেস)
- [১৭. লোকালি পুরো ফ্লো টেস্ট করা](#১৭-লোকালি-পুরো-ফ্লো-টেস্ট-করা)

---

## ০. শুরুর আগে জানা দরকার

### তিনটি আলাদা সিস্টেম

| সিস্টেম | Path | টাকা | লগইন পদ্ধতি |
|---|---|---|---|
| Investor অ্যাপ (মূল) | `/api` | USD (সেন্টে) | Bearer token |
| Vestora ওয়েবসাইট | `/v1` | USD (সেন্টে) | Cookie session |
| পুরনো মার্কেটপ্লেস | `/api/deposits`, `/api/legacy/...` | BDT (পয়সায়) | Bearer token |

অধ্যায় ২ থেকে ১৪ পর্যন্ত মূল Investor অ্যাপের কথা।

### প্রতিটি রিকোয়েস্ট যে পথে যায়

```
Request
  → helmet (নিরাপত্তা header)
  → CORS
  → compression
  → JSON পড়া
  → log
  → rate limit (অতিরিক্ত রিকোয়েস্ট আটকানো)
  → authenticate (token ঠিক আছে কি)
  → requireRole (অনুমতি আছে কি)
  → zod (ইনপুট ঠিক আছে কি)
  → আসল কাজ (database)
  → Response (সমস্যা হলে error handler)
```

### কিছু সাধারণ নিয়ম

- **টাকা** সবসময় পূর্ণ সংখ্যায়: `$100` = `10000` সেন্ট।
- **Authorization header:** লগইনের পর প্রতিটি রিকোয়েস্টে `Authorization: Bearer <accessToken>`।
- **Idempotency-Key header:** টাকা-সংক্রান্ত কিছু POST-এ একটি UUID দিতে হয়। একই key দিয়ে আবার পাঠালে কাজ দুইবার হয় না, আগের উত্তরই ফেরত আসে।
- **লম্বা তালিকা:** `?limit=20&cursor=...`। উত্তরের `nextCursor` দিয়ে পরের পাতা আনা হয়।

---

## ১. পুরো যাত্রা এক নজরে

```
রেজিস্ট্রেশন → OTP যাচাই → (অটো লগইন)
      ↓
KYC জমা → অ্যাডমিন অনুমোদন
      ↓
প্রোডাক্ট দেখা → টাকা জমা → বিনিয়োগ
      ↓
মেয়াদ শেষ → স্বয়ংক্রিয় payout → Available balance
      ↓
ঠিকানা যোগ → ২৪ ঘণ্টা অপেক্ষা → withdraw → অ্যাডমিন অনুমোদন → টাকা পৌঁছানো
```

---

## ২. রেজিস্ট্রেশন

### `POST /api/auth/register`

```json
{
  "username": "rahim_01",
  "password": "secret123",
  "confirmPassword": "secret123",
  "mobile": "01712345678",
  "role": "USER"
}
```

**ইনপুটের নিয়ম**

| ফিল্ড | নিয়ম |
|---|---|
| `username` | ৩–৩০ অক্ষর; অক্ষর, সংখ্যা, `_`, `.`; ছোট হাতে রূপান্তর হয় |
| `password` | ৮–১২৮ অক্ষর; অন্তত একটি অক্ষর ও একটি সংখ্যা |
| `mobile` | `01712345678` হলে `+8801712345678` হয়ে যায় |
| `role` | শুধু `USER` বা `COMPANY`; না দিলে `USER` |

**সার্ভার যা করে**

1. Rate limit দেখে: এক IP থেকে ঘণ্টায় ১০টি, এক নম্বরে ৫টি।
2. পাসওয়ার্ড `scrypt` দিয়ে hash করে। আসল পাসওয়ার্ড কোথাও রাখা হয় না।
3. username বা mobile আগে থেকে আছে কি দেখে:
   - যাচাই করা account হলে error: `USERNAME_TAKEN` বা `MOBILE_TAKEN`
   - OTP যাচাই না করা পুরনো account হলে সেটি মুছে নতুন করে বানায়
4. ১০ সংখ্যার এলোমেলো `publicId` দিয়ে user বানায়, অবস্থা `PENDING_OTP`।
5. ৬ সংখ্যার OTP বানিয়ে SMS পাঠায় (এখন SMS মানে server console)।

**উত্তর (201):** `publicId`, `username`, `role`, আড়াল করা `mobile`, `otpExpiresInSec`, `resendAfterSec`, `devOtp`

> `devOtp`-তে আসল কোড আসে শুধু `NODE_ENV=development` হলে।

**পরের ধাপ:** OTP যাচাই।

---

## ৩. OTP যাচাই

### `POST /api/auth/otp/verify`

```json
{ "mobile": "01712345678", "code": "123456" }
```

**সার্ভার যা করে**

1. `PENDING_OTP` অবস্থার user খোঁজে।
2. সর্বশেষ OTP-র মেয়াদ আছে কি দেখে (ডিফল্ট ৫ মিনিট)।
3. কোড মেলানোর **আগেই** চেষ্টার সংখ্যা বাড়ায় (সর্বোচ্চ ৫ বার)। ফলে একসাথে অনেক রিকোয়েস্ট পাঠিয়েও বেশি অনুমান করা যায় না।
4. কোড ভুল হলে `INVALID_OTP` ও বাকি চেষ্টার সংখ্যা জানায়।
5. ঠিক হলে একই transaction-এ OTP বাতিল করে ও user-কে `ACTIVE` করে।
6. **অটো লগইন:** `accessToken` ও `refreshToken` দেয়।

### `POST /api/auth/otp/resend`

```json
{ "mobile": "01712345678" }
```

৬০ সেকেন্ড পর পর, ঘণ্টায় সর্বোচ্চ ৫ বার। নতুন কোড এলে পুরনোটি বাতিল। নম্বরটি আছে কি না তা বাইরে জানানো হয় না।

---

## ৪. লগইন, টোকেন, লগআউট

### `POST /api/auth/login`

```json
{ "username": "rahim_01", "password": "secret123", "role": "USER" }
```

**সার্ভার যা করে**

1. username দিয়ে user খোঁজে। না পেলেও নকল password যাচাই চালায়, যাতে সময় দেখে বোঝা না যায় account আছে কি না।
2. পাসওয়ার্ড বা role না মিললে একই error: `INVALID_CREDENTIALS`।
3. `SUSPENDED` হলে আটকায়; `PENDING_OTP` হলে `OTP_REQUIRED`।
4. **Two-step চালু থাকলে** token না দিয়ে SMS কোড পাঠায় ও `challengeId` দেয়।
5. নাহলে session বানায়। নতুন ডিভাইস হলে "New sign-in" নোটিফিকেশন যায়।

### `POST /api/auth/login/2fa` (শুধু two-step থাকলে)

```json
{ "challengeId": "...", "code": "123456" }
```

### দুই ধরনের টোকেন

| টোকেন | মেয়াদ | কাজ |
|---|---|---|
| `accessToken` | ১৫ মিনিট | প্রতিটি API কলে পাঠানো হয় |
| `refreshToken` | ৩০ দিন | নতুন access token আনা |

### `POST /api/auth/refresh`

`{ "refreshToken": "..." }` পাঠালে নতুন জোড়া টোকেন আসে এবং পুরনো refresh token বাতিল হয়। বাতিল হওয়া টোকেন **আবার** ব্যবহার করলে সার্ভার ধরে নেয় টোকেন চুরি হয়েছে এবং **সব session বন্ধ** করে দেয়।

### `POST /api/auth/logout`

`{ "refreshToken": "..." }` — ওই ডিভাইসের session শেষ হয়।

### পাসওয়ার্ড ভুলে গেলে

1. `POST /api/auth/password/forgot` → `{ "mobile" }`। account থাকুক বা না থাকুক উত্তর একই (204)।
2. `POST /api/auth/password/reset` → `{ "mobile", "code", "password" }`। পাসওয়ার্ড বদলায় ও সব ডিভাইস sign out হয়।

> Admin ও Moderator account SMS দিয়ে reset করা যায় না।

---

## ৫. অ্যাপের প্রথম স্ক্রিন

লগইনের পর অ্যাপ সাধারণত এগুলো কল করে:

| ক্রম | API | কী দেয় |
|---|---|---|
| ১ | `GET /api/me` | প্রোফাইল, `kycStatus`, `accountStatus` |
| ২ | `GET /api/wallet/summary` | Available, আটকানো, pending, লাভ, পরবর্তী payout সময় |
| ৩ | `GET /api/home` | শিগগির ফেরত আসা ২টি বিনিয়োগ ও ৬টি পর্যন্ত প্রস্তাবিত প্রোডাক্ট |
| ৪ | `GET /api/notifications/unread-count` | না-পড়া নোটিফিকেশনের সংখ্যা |

---

## ৬. KYC (পরিচয় যাচাই)

KYC অনুমোদন ছাড়া **deposit, invest, estimate, প্রশ্ন করা** যায় না।

### ধাপগুলো

| ক্রম | API | কী পাঠাতে হয় |
|---|---|---|
| ১ | `GET /api/kyc` | বর্তমান অবস্থা দেখা |
| ২ | `PUT /api/kyc/personal` | `fullName`, `dateOfBirth` (YYYY-MM-DD, ১৮+), `nationality` |
| ৩ | `PUT /api/kyc/address` | `line1`, `line2`, `city`, `postcode`, `country` |
| ৪ | `POST /api/kyc/document` | multipart: `type`, `front`, `back` (passport হলে back লাগে না) |
| ৫ | `POST /api/kyc/selfie` | multipart: `selfie` |
| ৬ | `POST /api/kyc/submit` | ইচ্ছা হলে `returnProductSlug` |

**সার্ভার যা করে**

- Photo প্রতিটি সর্বোচ্চ ১০ MB; JPEG, PNG, WebP, HEIC। ফাইলের ভেতরের প্রথম byte দেখে ধরন যাচাই করে।
- Submit করার সময় চারটি ধাপই পূর্ণ কি না দেখে।
- এরপর `kycStatus = pending`; তখন আর তথ্য বদলানো যায় না।

### অ্যাডমিন অংশ

1. `GET /api/admin/kyc` — অপেক্ষমাণ তালিকা
2. `GET /api/admin/kyc/:investorId` — তথ্য ও ছবি (কে দেখল তা audit log-এ থাকে)
3. `POST /api/admin/kyc/:investorId/approve` অথবা `/reject`

```
not_started → pending → approved
                     ↘ rejected → (সংশোধন করে আবার submit) → pending
```

---

## ৭. প্রোডাক্ট দেখা

লগইন ছাড়াও দেখা যায়।

| API | কী হয় |
|---|---|
| `GET /api/products` | তালিকা; `q`, `category`, `country`, `plan`, `sort` |
| `GET /api/products/:slug` | বিস্তারিত, সীমা, ঝুঁকি, ডকুমেন্ট তালিকা |
| `GET /api/products/:slug/unit-value?range=1M` | চার্ট (1D, 7D, 1M, 6M, ALL) |
| `GET /api/products/:slug/sales?range=30D` | বিক্রির হিসাব (30D, 6M, 12M) |
| `GET /api/products/:slug/updates` | কোম্পানির খবর |
| `GET /api/products/:slug/questions` | প্রশ্নোত্তর |
| `GET /api/companies/:slug` | কোম্পানি ও আগের রাউন্ডের ফলাফল |

লগইন লাগে: `PUT` / `DELETE /api/watchlist/:slug`, `GET /api/watchlist`, `GET /api/products/:slug/documents/:id`, `POST /api/products/:slug/questions` (KYC-ও লাগে)।

### Unit value কীভাবে হিসাব হয়

```
আজকের মান = আগের মান × (১ + g)
g = (লাভ × investor share) ÷ pool
```

`g` একটি সর্বোচ্চ সীমার মধ্যে থাকে। লাভের বদলে revenue-ভিত্তিক বা হাতে দেওয়া (manual) মানও হতে পারে।

### Campaign-এর অবস্থা

| অবস্থা | অর্থ |
|---|---|
| `scheduled` | এখনো শুরু হয়নি |
| `live` | বিনিয়োগ নেওয়া হচ্ছে |
| `paused` | অ্যাডমিন থামিয়েছে |
| `fully_funded` | লক্ষ্য পূরণ |
| `closed` | সময় শেষ |
| `completed` | সবাই payout পেয়ে গেছে |

---

## ৮. টাকা জমা (Deposit)

**শর্ত:** KYC approved, account frozen নয়, ওই network খোলা, payment provider চালু।

### ধাপ

1. `GET /api/wallet/deposit-options` — কোন coin (USDT, USDC) ও network (TRC20, ERC20, BEP20) খোলা, minimum কত।
2. `GET /api/wallet/deposit-address?asset=USDT&network=TRC20` — প্রথমবার ঠিকানা তৈরি হয়, পরে একই ঠিকানা।
3. ব্যবহারকারী ওই ঠিকানায় coin পাঠান (অ্যাপের বাইরে)।
4. Provider আমাদের জানায়: `POST /api/webhooks/crypto`
5. `GET /api/wallet/transactions` — অবস্থা দেখা।

### Webhook এলে সার্ভার যা করে

1. Signature যাচাই (ভুল হলে বাতিল)।
2. একই event আগে এসেছে কি দেখে (এলে `duplicate`)।
3. ঠিকানা দেখে মালিক খোঁজে।
4. Minimum-এর কম বা ভুল network হলে `failed`।
5. অবস্থা অনুযায়ী balance বদলায়:

```
pending   → Pending balance-এ যোগ
confirmed → Pending থেকে Available-এ + "Deposit received" নোটিফিকেশন
failed    → Pending থেকে বাদ
```

> এখন শুধু **নকল `test` provider** আছে। আসল crypto provider যুক্ত হয়নি।

---

## ৯. বিনিয়োগ (Invest)

### দুই ধরনের plan

| Plan | মেয়াদ | ক্ষতি হলে |
|---|---|---|
| `high_risk` | ১ দিন | ক্ষতি বিনিয়োগকারীর |
| `low_risk` | ৭ বা ১৫ দিন | আসল টাকা ফেরত |

### ধাপ ১: আনুমানিক ফলাফল

`GET /api/products/:slug/estimate?plan=low_risk&lockDays=7&amountCents=10000`

উত্তরে ভালো, প্রত্যাশিত ও খারাপ — তিনটি সম্ভাবনা। এটি অনুমান, নিশ্চয়তা নয়।

### ধাপ ২: বিনিয়োগ

`POST /api/investments` (header: `Idempotency-Key`)

```json
{
  "productSlug": "example-product",
  "plan": "low_risk",
  "lockDays": 7,
  "amountCents": 10000,
  "autoRenew": false,
  "acceptedRisk": true
}
```

**সার্ভার এক transaction-এ যা করে**

1. KYC approved ও account frozen নয় কি না।
2. Campaign row **lock** করে (একসাথে অনেকে বিনিয়োগ করলেও লক্ষ্য ছাড়ায় না)।
3. Campaign খোলা কি না, plan আছে কি না।
4. Minimum, maximum ও বাকি জায়গা।
5. Available থেকে টাকা কেটে plan অনুযায়ী আটকানো ঘরে রাখে।
6. Investment তৈরি করে (`maturesAt` = এখন + মেয়াদ)।
7. Campaign pool ও investor সংখ্যা বাড়ায়।
8. Transaction history ও platform ledger-এ লেখে।

যেকোনো একটি ব্যর্থ হলে **কিছুই** বদলায় না।

### ধাপ ৩: ইচ্ছা হলে

- `POST /api/investments/:id/cancel` (header: `Idempotency-Key`) — **১৫ মিনিটের** মধ্যে, কোনো fee ছাড়া পুরো টাকা ফেরত।
- `PATCH /api/investments/:id` → `{ "autoRenew": true }`

---

## ১০. পোর্টফোলিও

| API | কী দেয় |
|---|---|
| `GET /api/portfolio/summary` | এখন কত বিনিয়োগে, বর্তমান মূল্য, মোট লাভ |
| `GET /api/investments?status=active` | চলমান |
| `GET /api/investments?status=completed` | শেষ হওয়া |
| `GET /api/investments?status=cancelled` | বাতিল |
| `GET /api/investments/:id` | একটির বিস্তারিত |
| `GET /api/investments/:id/events` | টাইমলাইন: invested → started → calculating → paid_out |

---

## ১১. স্বয়ংক্রিয় Payout

এখানে ব্যবহারকারীকে কোনো API কল করতে হয় না। সার্ভারের **scheduler** প্রতি ৩০ সেকেন্ডে চলে।

```
১. সময় শেষ হওয়া campaign বন্ধ করে
২. মেয়াদ শেষ হওয়া investment খোঁজে
৩. ওই সময়ের sales data সম্পূর্ণ?
      না  → অবস্থা "calculating", অপেক্ষা
      হ্যাঁ → payout
৪. autoRenew থাকলে ও জায়গা থাকলে নতুন investment
৫. সবার payout শেষ হলে campaign "completed"
```

### হিসাবের সূত্র

```
gross  = বিনিয়োগ × (শেষের unit value ÷ শুরুর unit value)
profit = gross − বিনিয়োগ
fee    = profit-এর ২.৫% (শুধু লাভ হলে)
payout = বিনিয়োগ + profit − fee
```

**উদাহরণ:** $100 বিনিয়োগ, unit value 1.00 → 1.05

- profit = $5.00
- fee = $0.12
- payout = **$104.88**

Payout-এর টাকা Available balance-এ যায় এবং নোটিফিকেশন আসে। একই investment দুইবার payout হয় না, কারণ অবস্থা বদলের "claim" একবারই সফল হয়।

Data অনুপস্থিত বা সন্দেহজনক হলে অ্যাডমিন:

- `GET /api/admin/payouts/stuck`
- `POST /api/admin/products/:id/sales/:period/release`
- `POST /api/admin/investments/:id/payout`

---

## ১২. টাকা তোলা (Withdraw)

### ধাপ ১: ঠিকানা যোগ

`POST /api/withdrawal-addresses` (header: `Idempotency-Key`)

```json
{ "label": "My wallet", "asset": "USDT", "network": "TRC20", "address": "T..." }
```

ঠিকানার format যাচাই হয়, তারপর SMS কোড যায়।

### ধাপ ২: ঠিকানা নিশ্চিত

`POST /api/withdrawal-addresses/:id/confirm` → `{ "code": "123456" }`

নিশ্চিত করার পর **২৪ ঘণ্টা** অপেক্ষা (নিরাপত্তার জন্য)।

### ধাপ ৩: Fee দেখা

`GET /api/wallet/withdrawals/quote?amountCents=5000&addressId=...`

উত্তরে `quoteId` (১৫ মিনিট কার্যকর), `feeCents`, `networkFeeCents`, `receiveCents`।

- Fee: তোলা টাকার মধ্যে যতটুকু **লাভ**, তার ২.৫%
- সাথে network fee

### ধাপ ৪: অনুরোধ

`POST /api/wallet/withdrawals` (header: `Idempotency-Key`)

```json
{ "amountCents": 5000, "addressId": "...", "quoteId": "..." }
```

টাকা Available থেকে Pending-এ যায় এবং SMS কোড আসে।

### ধাপ ৫: কোড দিয়ে নিশ্চিত

`POST /api/wallet/withdrawals/:id/confirm` → `{ "code": "123456" }`

৫ মিনিটে নিশ্চিত না করলে টাকা নিজে থেকে ফেরত আসে।

### ধাপ ৬: অ্যাডমিন যাচাই

| API | কাজ |
|---|---|
| `GET /api/admin/crypto/withdrawals` | অপেক্ষমাণ তালিকা, ঝুঁকির সতর্কতা সহ |
| `POST /api/admin/crypto/withdrawals/:id/approve` | অনুমোদন ও provider-এ পাঠানো |
| `POST .../:id/reject` | বাতিল, টাকা ফেরত |
| `POST .../:id/hold`, `.../release-hold` | সাময়িক আটকানো ও ছাড়া |

### ধাপ ৭: Provider-এর খবর

Webhook-এ `broadcast` → `completed` বা `failed`।

```
awaiting_code → awaiting_review → approved → sent → completed
     ↓            ↓    ↕ on_hold      ↓        ↓
  expired      rejected             failed   failed
```

`expired`, `rejected`, `failed` — তিন ক্ষেত্রেই পুরো টাকা ফেরত।

---

## ১৩. নোটিফিকেশন, স্টেটমেন্ট, নিরাপত্তা

### নোটিফিকেশন

- `GET /api/notifications`
- `POST /api/notifications/read` → `{ "all": true }` অথবা `{ "ids": [...] }`
- `GET` / `PUT /api/me/notification-settings`

### স্টেটমেন্ট (PDF)

1. `GET /api/statements` — মাসিক ও বার্ষিক তালিকা
2. `GET /api/statements/:id/download` — ৫ মিনিটের লিংক
3. `GET /api/statement-files/:token/:name` — PDF তখনই তৈরি হয়

### নিরাপত্তা

| API | কাজ |
|---|---|
| `GET /api/me/devices` | লগইন থাকা ডিভাইস |
| `DELETE /api/me/devices/:id` | অন্য ডিভাইস বের করা |
| `POST /api/me/2fa/setup` | কোড পাঠায়, `id` দেয় |
| `POST /api/me/2fa/disable` | বন্ধের জন্য কোড পাঠায় |
| `POST /api/me/2fa/confirm` | `{ id, code }` দিয়ে নিশ্চিত |
| `PUT /api/me/password` | `{ currentPassword, newPassword }`; অন্য ডিভাইস sign out |

---

## ১৪. অ্যাডমিনের কাজ

Public রেজিস্ট্রেশন দিয়ে অ্যাডমিন হওয়া যায় না। প্রথম অ্যাডমিন বানাতে `npm run admin:create`। পরে `POST /api/admin/staff` দিয়ে অন্য staff।

| বিষয় | API (সবই `/api/admin`-এর নিচে) |
|---|---|
| User দেখা | `GET /users`, `/users/:id`, `/stats` |
| User নিয়ন্ত্রণ | `PATCH /users/:id`, `/users/:id/status`; `POST /users/:id/reset-password`, `/adjust-balance` (BDT wallet) |
| KYC | `/kyc` |
| Crypto withdraw ও network | `/crypto/withdrawals`, `/settings/networks` |
| Campaign | `POST /products/:id/campaign/pause`, `/resume` |
| কোম্পানির খবর | `POST /products/:id/updates` |
| বার্তা পাঠানো | `GET` / `POST /messages` |
| Investment | `POST /investments/:id/payout`, `/cancel`, `/adjust` |
| হিসাব | `GET /finance/summary`, `/dashboard`, `/audit` (BDT অংশ) |

---

## ১৫. Vestora ওয়েবসাইট (/v1)

মূল অ্যাপ থেকে সম্পূর্ণ আলাদা user ও table।

### Investor

1. `POST /v1/auth/register` (email, phone, দেশ ইত্যাদি) → `registrationId`
2. `POST /v1/auth/register/:registrationId/otp/verify` → account তৈরি, cookie সেট
3. `POST /v1/auth/login` → `GET /v1/me`
4. `GET /v1/opportunities` → `/:slug` → `/:slug/documents/:documentId` (KYC লাগে)

### কোম্পানি

```
১. POST /v1/companies/applications           আবেদন (reference: APP-2026-0001)
২. বিশ্লেষক CLI দিয়ে invite পাঠান              npm run vestora:admin
৩. GET  /v1/company-invitations/:token       invite যাচাই
৪. POST /v1/company-invitations/:token/accept
৫. OTP যাচাই                                 account তৈরি
৬. POST /v1/company/documents                ৭ ধরনের ডকুমেন্ট
৭. GET  /v1/company/application              অগ্রগতি
৮. GET  /v1/company/round                    রাউন্ডের অবস্থা
```

অগ্রগতির ধাপ: Application → Documents → Diligence → Committee → Live round → Funds released

---

## ১৬. পুরনো BDT মার্কেটপ্লেস

### কোম্পানির দিক

1. `role: "COMPANY"` দিয়ে রেজিস্ট্রেশন
2. `POST /api/company/apply` → অ্যাডমিন `POST /api/admin/companies/:id/approve`
3. `POST /api/company/products` (DRAFT)
4. `POST /api/company/products/:id/submit` — সম্ভাব্য লাভের সমান টাকা reserve হিসেবে আটকায়
5. অ্যাডমিন `POST /api/admin/products/:id/approve` → OPEN

### বিনিয়োগকারীর দিক

1. `POST /api/deposits` (bKash, Nagad, Rocket, Bank ও `trxId`)
2. অ্যাডমিন `POST /api/admin/deposits/:id/approve` → wallet-এ টাকা
3. `GET /api/legacy/products` → `POST /api/legacy/products/:id/invest`
4. টাকা প্রোডাক্টের escrow-তে যায়

### টাকা ফেরত

1. অ্যাডমিন `POST /api/admin/products/:id/release` → কোম্পানি টাকা পায়
2. কোম্পানি `POST /api/company/products/:id/fund-repayment`
3. মেয়াদ শেষে scheduler নিজে payout করে
4. `POST /api/withdrawals` → অ্যাডমিন `/pay` বা `/reject`

---

## ১৭. লোকালি পুরো ফ্লো টেস্ট করা

`.env`-এ লাগবে: `CRYPTO_PROVIDER=test`, `CRYPTO_WEBHOOK_SECRET` (৩২+ অক্ষর), development mode।

| ক্রম | কাজ | API |
|---|---|---|
| ১ | রেজিস্ট্রেশন ও OTP (`devOtp` ব্যবহার) | অধ্যায় ২–৩ |
| ২ | KYC জমা | অধ্যায় ৬ |
| ৩ | অ্যাডমিন KYC অনুমোদন | `POST /api/admin/kyc/:investorId/approve` |
| ৪ | Network খোলা | `POST /api/admin/test/networks/open` |
| ৫ | নকল টাকা জমা | `POST /api/admin/test/investors/:id/fake-deposit` |
| ৬ | বিনিয়োগ | `POST /api/investments` |
| ৭ | সাথে সাথে payout | `POST /api/admin/test/investments/:id/pay-out-now` |
| ৮ | Withdraw অনুরোধ | অধ্যায় ১২ (নতুন ঠিকানায় ২৪ ঘণ্টার অপেক্ষা থাকে) |
| ৯ | অনুমোদন ও সম্পন্ন | `.../approve`, তারপর `POST /api/admin/test/withdrawals/:id/complete` |

প্রোডাক্টের data আগে seed করা থাকতে হবে। সব API ব্রাউজারে দেখতে: `/docs`
