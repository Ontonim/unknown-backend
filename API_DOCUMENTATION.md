# সম্পূর্ণ ব্যাকএন্ড এপিআই রেফারেন্স ডকুমেন্টেশন (Complete Backend API Reference)

> **সর্বমোট এপিআই সংখ্যা:** ১২০টি  
> **প্রযুক্তি:** Node.js, Express, TypeScript, Prisma ORM, PostgreSQL (Supabase), Redis Cache, WebSocket (Socket.io)  
> **লাইভ ডকস UI:** `http://localhost:4000/docs` (Scalar UI)  
> **OpenAPI JSON:** `http://localhost:4000/openapi.json`  

---

## 📑 সূচিপত্র ও ক্যাটাগরিভিত্তিক সামারি

| নং | ক্যাটাগরি | এপিআই সংখ্যা | মূল কাজ |
|---|---|:---:|---|
| ১ | [Health, Monitoring & Docs](#১-health-monitoring--docs) | ৪টি | সার্ভার হেলথ, ডাটাবেস ও লাইভ ডকস |
| ২ | [Authentication & Security](#২-authentication--security) | ৬টি | রেজিস্ট্রেশন, ওটিপি, লগইন ও টোকেন রিফ্রেশ |
| ৩ | [User Profile](#৩-user-profile) | ১টি | লগইন করা ইউজারের প্রোফাইল তথ্য |
| ৪ | [Wallet & Ledger](#৪-wallet--ledger) | ২টি | ওয়ালেট ব্যালেন্স ও সম্পূর্ণ লেজার হিসাব |
| ৫ | [Deposits (Cash In)](#৫-deposits-cash-in) | ২টি | ইউজার ডিপোজিট রিকোয়েস্ট ও হিস্ট্রি |
| ৬ | [Withdrawals (Cash Out)](#৬-withdrawals-cash-out) | ৩টি | ইউজার উইথড্রয়াল রিকোয়েস্ট ও বাতিল |
| ৭ | [Company Profile](#৭-company-profile) | ২টি | কোম্পানি অ্যাপ্লিকেশন ও প্রোফাইল |
| ৮ | [Company Products Portal](#৮-company-products-portal) | ৮টি | কোম্পানির পণ্য তৈরি, এডিট, সাবমিট ও রি-পেমেন্ট |
| ৯ | [Public Marketplace](#৯-public-marketplace) | ৩টি | পণ্য ব্রাউজ ও ইনভেস্টমেন্ট |
| ১০ | [User Investments & Portfolio](#১০-user-investments--portfolio) | ৪টি | ইউজারের ইনভেস্টমেন্ট, সিডিউল ও পোর্টফোলিও |
| ১১ | [Admin - User Management](#১১-admin---user-management) | ৮টি | ইউজার তথ্য এডিট, ব্যালেন্স অ্যাডজাস্ট ও পাসওয়ার্ড রিসেট |
| ১২ | [Admin - Deposits Review](#১২-admin---deposits-review) | ৩টি | ডিপোজিট অনুমোদন ও প্রত্যাখ্যান |
| ১৩ | [Admin - Withdrawals Review](#১৩-admin---withdrawals-review) | ৩টি | ক্যাশআউট পে করা ও রিজেক্ট করা |
| ১৪ | [Admin - Company Management](#১৪-admin---company-management) | ৯টি | কোম্পানি ও ওনার অ্যাকাউন্ট এডিট, ব্যালেন্স ও পাসওয়ার্ড |
| ১৫ | [Admin - Products Control](#১৫-admin---products-control) | ১২টি | পণ্য অনুমোদন, ফ্রিজ, ক্লোজ, ফান্ড রিলিজ ও বাল্ক আর্লি সেটেল |
| ১৬ | [Admin - Investments & Early Settle](#১৬-admin---investments--early-settle) | ৪টি | সব ইনভেস্টমেন্ট তালিকা, আর্লি সেটেলমেন্ট ও রি-শিডিউল |
| ১৭ | [Admin - Finance & Audit](#১৭-admin---finance--audit) | ৪টি | ডাবল এন্ট্রি ব্যালেন্সিং চেক, অডিট লগ ও ড্যাশবোর্ড |
| ১৮ | [Admin - Settlement & Demo Clock](#১৮-admin---settlement--demo-clock) | ৪টি | অটোমেটিক সেটেলমেন্ট চালনা ও ডেমো টাইম ফাস্ট-ফরওয়ার্ড |
| ১৯ | [Investor - Invest ও Portfolio (USD)](#১৯-investor---invest-ও-portfolio-usd) | ১৫টি | নতুন ইনভেস্ট, পোর্টফোলিও ও পেআউট ইঞ্জিন |
| ২০ | [Investor - Notification ও Account Security](#২০-investor---notification-ও-account-security) | ১৪টি | নোটিফিকেশন, স্টেটমেন্ট, ডিভাইস, টু-স্টেপ ও পাসওয়ার্ড |
| ২১ | [Demo mode, পাসওয়ার্ড রিসেট ও Admin মেসেজ](#২১-demo-mode-পাসওয়ার্ড-রিসেট-ও-admin-মেসেজ) | ৯টি | রিসেট কোড, নকল কয়েন, ক্যাম্পেইন পজ ও মেসেজ |
| **মোট** | **সকল ক্যাটাগরি মিলিয়ে** | **১২০টি** | **সম্পূর্ণ এন্টারপ্রাইজ ইনভেস্টমেন্ট ব্যাকএন্ড** |

---

## ১. Health, Monitoring & Docs

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/health` | Public | সার্ভার, Supabase Postgres, Redis ও Socket.io কানেকশন রেডি কিনা চেক করে। |
| `GET` | `/live` | Public | লাইটওয়েট পিং (Load Balancer চেক করার জন্য)। |
| `GET` | `/openapi.json` | Public | OpenAPI 3.1 স্পেসিফিকেশন JSON রিটার্ন করে। |
| `GET` | `/docs` | Public | ইন্টারেক্টিভ Scalar API ডকুমেন্টেশন ইউজার ইন্টারফেস। |

---

## ২. Authentication & Security

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public | নতুন অ্যাকাউন্ট তৈরি (ইউজারনেম, পাসওয়ার্ড ও বাংলাদেশি মোবাইল নম্বর)। ওটিপি পাঠানো হয়। |
| `POST` | `/api/auth/otp/verify` | Public | ৬ সংখ্যার ওটিপি দিয়ে মোবাইল ভেরিফাই ও প্রথম সেশন টোকেন গ্রহণ। |
| `POST` | `/api/auth/otp/resend` | Public | ওটিপি না পেলে পুনরায় ওটিপি পাঠানোর রিকোয়েস্ট (রেট লিমিটেড)। |
| `POST` | `/api/auth/login` | Public | পাসওয়ার্ড দিয়ে লগইন (ব্রুট-ফোর্স প্রটেক্টেড, অ্যাক্সেস ও রিফ্রেশ টোকেন রিটার্ন করে)। |
| `POST` | `/api/auth/refresh` | Public | অ্যাক্সেস টোকেন মেয়াদোত্তীর্ণ হলে নতুন অ্যাক্সেস টোকেন ইস্যু করা। |
| `POST` | `/api/auth/logout` | Public | রিফ্রেশ টোকেন রিভোক করে সেশন বন্ধ করা। |

---

## ৩. User Profile

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/me` | Authenticated | বর্তমানে লগইন করা ইউজারের পাবলিক আইডি, ইউজারনেম, মোবাইল ও রোল প্রদর্শন। |

---

## ৪. Wallet & Ledger

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/wallet` | USER, COMPANY | বর্তমান ওয়ালেট ব্যালেন্স: `available` (খরচযোগ্য), `pendingCashOut` (লকড) ও `total`। |
| `GET` | `/api/wallet/ledger` | USER, COMPANY | সম্পূর্ণ ডাবল-এন্ট্রি হিসাবের খাতা (প্রতিটি পাই-টু-পাই ক্রেডিট/ডেবিট ট্রানজেকশন)। |

---

## ৫. Deposits (Cash In)

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `POST` | `/api/deposits` | USER, COMPANY | bKash, Nagad, Rocket বা Bank দিয়ে টাকা জমার রিকোয়েস্ট (TrxID সহ)। |
| `GET` | `/api/deposits` | USER, COMPANY | ইউজারের পূর্ববর্তী সব ডিপোজিট রিকোয়েস্ট ও সেগুলোর স্ট্যাটাস। |

---

## ৬. Withdrawals (Cash Out)

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `POST` | `/api/withdrawals` | USER, COMPANY | ওয়ালেট থেকে টাকা ক্যাশআউটের আবেদন। টাকা সাথে সাথে লক হয়ে যায়। |
| `GET` | `/api/withdrawals` | USER, COMPANY | ইউজারের ক্যাশআউট আবেদনের তালিকা ও স্ট্যাটাস। |
| `POST` | `/api/withdrawals/:id/cancel` | USER, COMPANY | অ্যাডমিন অ্যাপ্রুভ করার পূর্বে ইউজার নিজে আবেদন বাতিল করলে টাকা আবার ওয়ালেটে ফেরত আসে। |

---

## ৭. Company Profile

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `POST` | `/api/company/apply` | COMPANY | কোম্পানি হিসেবে প্ল্যাটফর্মে ভেরিফিকেশনের জন্য কাগজপত্র, ট্রেড লাইসেন্স ও ঠিকানা সাবমিট। |
| `GET` | `/api/company/me` | COMPANY | নিজের কোম্পানির প্রোফাইল ও বর্তমান স্ট্যাটাস দেখা। |

---

## ৮. Company Products Portal

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `POST` | `/api/company/products` | COMPANY | নতুন ইনভেস্টমেন্ট পণ্যের ড্রাফট তৈরি (টার্গেট, লাভ %, মেয়াদ ও ছবি)। |
| `GET` | `/api/company/products` | COMPANY | নিজের কোম্পানির তৈরি করা সব ক্যাম্পেইনের তালিকা। |
| `GET` | `/api/company/products/:id` | COMPANY | ক্যাম্পেইনের সম্পূর্ণ ফাইন্যান্সিয়াল স্ট্যাটাস (Escrow, Shortfall, Releasable)। |
| `GET` | `/api/company/products/:id/investors` | COMPANY | এই পণ্যে কোন কোন সাধারণ ইউজার কত টাকা ইনভেস্ট করেছে তার তালিকা। |
| `PATCH` | `/api/company/products/:id` | COMPANY | ড্রাফট বা রিজেক্টেড পণ্য এডিট ও সংশোধন করা। |
| `POST` | `/api/company/products/:id/submit` | COMPANY | অ্যাডমিনের অনুমোদনের জন্য সাবমিট (কোম্পানি ওয়ালেট থেকে রিজার্ভ লক হয়)। |
| `POST` | `/api/company/products/:id/cancel-submission` | COMPANY | সাবমিশন প্রত্যাহার করে পুনরায় ড্রাফটে নিয়ে আসা ও রিজার্ভ ফেরত পাওয়া। |
| `POST` | `/api/company/products/:id/fund-repayment` | COMPANY | ইনভেস্টরদের লাভসহ টাকা ফেরত দেওয়ার জন্য পণ্য এসক্রোতে টাকা জমা দেওয়া। |

---

## ৯. Public Marketplace

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/legacy/products` | Public | সাধারণ মানুষের জন্য উন্মুক্ত মার্কেটপ্লেস (চলমান ইনভেস্টমেন্ট ক্যাম্পেইনের তালিকা)। |
| `GET` | `/api/legacy/products/:id` | Public | যেকোনো পণ্যের বিস্তারিত বিবরণ ও লাভ-মেয়াদের শর্তাবলী। |
| `POST` | `/api/legacy/products/:id/invest` | USER | পণ্যটিতে টাকা ইনভেস্ট করা (ওয়ালেট থেকে টাকা এসক্রোতে স্থানান্তরিত হয়)। |

---

## ১০. User Investments & Portfolio

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/legacy/investments` | USER | ইউজারের করা সব সক্রিয় ও সম্পন্ন ইনভেস্টমেন্টের তালিকা। |
| `GET` | `/api/legacy/investments/:id` | USER | নির্দিষ্ট ইনভেস্টমেন্ট চুক্তির বিস্তারিত বিবরণ। |
| `GET` | `/api/legacy/investments/:id/schedule` | USER | প্রতিদিন কত লাভ জমছে এবং কোন দিন কত পাওয়া যাবে তার দিনভিত্তিক সিডিউল। |
| `GET` | `/api/legacy/portfolio/summary` | USER | ইউজারের সম্পূর্ণ সম্পদ চিত্র (Hold Accrued, Projected Total, Lifetime Return)। |

---

## ১১. Admin - User Management

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/admin/users` | ADMIN, MODERATOR | সব ইউজারের সার্চ, রোল ও স্ট্যাটাসভিত্তিক তালিকা। |
| `GET` | `/api/admin/stats` | ADMIN, MODERATOR | ক্যাশড পরিসংখ্যান (মোট ইউজার, অ্যাক্টিভ ও রোল সংখ্যা)। |
| `POST` | `/api/admin/staff` | ADMIN | নতুন Moderator বা Admin তৈরি করার এপিআই। |
| `PATCH` | `/api/admin/users/:id/status` | ADMIN | ইউজারকে সাসপেন্ড বা রি-অ্যাক্টিভেট করা (সাসপেন্ড করলে লাইভ সকেট কেটে যায়)। |
| `GET` | `/api/admin/users/:id` | ADMIN, MODERATOR | ইউজারের সম্পূর্ণ ডাটা, ওয়ালেট, লিঙ্কড কোম্পানি, ডিপোজিট-উইথড্র স্ট্যাটাস ও লেজার। |
| `PATCH` | `/api/admin/users/:id` | ADMIN | ইউজারের নাম, মোবাইল, রোল, স্ট্যাটাস, মোবাইল ভেরিফিকেশন ও কোম্পানি তথ্য এডিট। |
| `POST` | `/api/admin/users/:id/reset-password` | ADMIN | ইউজারের পাসওয়ার্ড রিসেট বা অটো-জেনারেট করা এবং সেশন রিভোক করা। |
| `POST` | `/api/admin/users/:id/adjust-balance` | ADMIN | ইউজারের ওয়ালেটে টাকা যোগ (CREDIT), কর্তন (DEBIT) বা নির্দিষ্ট ব্যালেন্স সেট (SET) করা। |

---

## ১২. Admin - Deposits Review

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/admin/deposits` | ADMIN, MODERATOR | পেন্ডিং এবং পর্যালোচিত ডিপোজিট রিকোয়েস্টের তালিকা ও সার্চ। |
| `POST` | `/api/admin/deposits/:id/approve` | ADMIN | ডিপোজিট অনুমোদন (টাকা সাথে সাথে ইউজারের ওয়ালেটে যুক্ত হয়)। |
| `POST` | `/api/admin/deposits/:id/reject` | ADMIN | ভুল ট্রানজেকশনের ডিপোজিট কারণ দর্শিয়ে বাতিল করা। |

---

## ১৩. Admin - Withdrawals Review

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/admin/withdrawals` | ADMIN, MODERATOR | সব ক্যাশআউট আবেদনের তালিকা ও ফিল্টার। |
| `POST` | `/api/admin/withdrawals/:id/pay` | ADMIN | বিকাশ/নগদে টাকা পাঠিয়ে পেআউট TrxID প্রদান (লকড টাকা সিস্টেম থেকে রিলিজ হয়)। |
| `POST` | `/api/admin/withdrawals/:id/reject` | ADMIN | ক্যাশআউট রিজেক্ট করা (লকড টাকা ইউজারের এভেইলেবল ওয়ালেটে ফেরত যায়)। |

---

## ১৪. Admin - Company Management

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/admin/companies` | ADMIN, MODERATOR | কোম্পানি অ্যাপ্লিকেশন ও নিবন্ধিত কোম্পানির তালিকা। |
| `GET` | `/api/admin/companies/:id` | ADMIN, MODERATOR | কোম্পানির প্রোফাইল, ওয়ালেট, ক্যাম্পেইন পরিসংখ্যান ও রিসেন্ট লেজার। |
| `POST` | `/api/admin/companies/:id/approve` | ADMIN | কোম্পানি আবেদন অনুমোদন করা (কোম্পানি পণ্য লিস্টিংয়ের অনুমতি পায়)। |
| `POST` | `/api/admin/companies/:id/reject` | ADMIN | আবেদন রিজেক্ট করা (কোম্পানি কারণ দেখতে পায় ও রি-এপ্লাই করতে পারে)। |
| `POST` | `/api/admin/companies/:id/suspend` | ADMIN | সন্দেহজনক বা প্রতারণামূলক কোম্পানি সাসপেন্ড করা। |
| `POST` | `/api/admin/companies/:id/reactivate` | ADMIN | সাসপেন্ডেড কোম্পানি পুনরায় সচল করা। |
| `PATCH` | `/api/admin/companies/:id` | ADMIN | কোম্পানির সব তথ্য এবং ওনার ইউজারের অ্যাকাউন্ট ডাটা সংশোধন। |
| `POST` | `/api/admin/companies/:id/reset-password` | ADMIN | কোম্পানি ওনারের পাসওয়ার্ড রিসেট বা অটো-জেনারেট করা। |
| `POST` | `/api/admin/companies/:id/adjust-balance` | ADMIN | কোম্পানির ওয়ালেট ব্যালেন্সে ক্রেডিট, ডেবিট বা সেট করা। |

---

## ১৫. Admin - Products Control

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/admin/products` | ADMIN, MODERATOR | সব ক্যাম্পেইনের বিস্তারিত তালিকা, ফিল্টার ও ঝুঁকি পর্যবেক্ষণ। |
| `GET` | `/api/admin/products/:id` | ADMIN, MODERATOR | পণ্যের সম্পূর্ণ ফাইন্যান্সিয়াল অডিট ডাটা। |
| `GET` | `/api/admin/products/:id/investors` | ADMIN, MODERATOR | এই পণ্যের সমস্ত ইনভেস্টরদের তালিকা। |
| `PATCH` | `/api/admin/products/:id` | ADMIN | পণ্যের টাইটেল, ডেসক্রিপশন, লাভ %, মেয়াদ ও লিমিট সংশোধন। |
| `POST` | `/api/admin/products/:id/approve` | ADMIN | পণ্য অনুমোদন করা (মার্কেটপ্লেসে ওপেন হয়ে যায়)। |
| `POST` | `/api/admin/products/:id/reject` | ADMIN | পণ্য রিজেক্ট করা (কোম্পানির জমা দেওয়া রিজার্ভ ওয়ালেটে ফেরত যায়)। |
| `POST` | `/api/admin/products/:id/freeze` | ADMIN | সাময়িক ফ্রিজ করা (নতুন ইনভেস্ট ও অটো-পেআউট বন্ধ থাকে)। |
| `POST` | `/api/admin/products/:id/unfreeze` | ADMIN | ফ্রিজ তুলে নিয়ে আবার চালু করা। |
| `POST` | `/api/admin/products/:id/close` | ADMIN | ফান্ডিং শেষ না হতেই সময়ের পূর্বে ফান্ডিং বন্ধ করা। |
| `POST` | `/api/admin/products/:id/release` | ADMIN | ইনভেস্টরদের তোষাখানা (Escrow) থেকে কাজের জন্য কোম্পানিকে টাকা ছাড় করা। |
| `POST` | `/api/admin/products/:id/cancel` | ADMIN | ক্যাম্পেইন বাতিল করে ইনভেস্টরদের আসল টাকা রিফান্ড দেওয়া। |
| `POST` | `/api/admin/products/:id/settle-investments-early` | ADMIN | ক্যাম্পেইনের সব ইনভেস্টরদের মেয়াদ শেষের আগেই সম্পূর্ণ বা আনুপাতিক লাভসহ টাকা বুঝিয়ে দেওয়া। |

---

## ১৬. Admin - Investments & Early Settle

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/admin/investments` | ADMIN, MODERATOR | প্ল্যাটফর্মের সব ইউজারের সব ইনভেস্টমেন্ট চুক্তি তালিকা ও সার্চ। |
| `GET` | `/api/admin/investments/:id` | ADMIN, MODERATOR | ইনভেস্টমেন্ট ডিটেইলস ও আর্লি পেআউট ক্যালকুলেশন প্রিভিউ (FULL, ACCRUED, PRINCIPAL)। |
| `POST` | `/api/admin/investments/:id/settle-early` | ADMIN | মেয়াদ শেষের আগেই নির্দিষ্ট ইনভেস্টমেন্টের টাকা লাভসহ বা আসল ফেরত দেওয়া। |
| `PATCH` | `/api/admin/investments/:id/reschedule` | ADMIN | মেয়াদ শেষের তারিখ (`maturesAt`) বা দিন সংখ্যা পরিবর্তন করা। |

---

## ১৭. Admin - Finance & Audit

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/admin/finance/summary` | ADMIN, MODERATOR | প্ল্যাটফর্মের ব্যালেন্স শিট চেক: `ডিপোজিট - উইথড্র == ওয়ালেট ব্যালেন্স + এসক্রো`। |
| `GET` | `/api/admin/finance/users/:id/wallet` | ADMIN, MODERATOR | যেকোনো নির্দিষ্ট ইউজারের ওয়ালেট ও লেজার হিসাব পর্যবেক্ষণ। |
| `GET` | `/api/admin/finance/audit` | ADMIN | অডিট লগ (কোন অ্যাডমিন কখন কী পরিবর্তন করেছেন)। |
| `GET` | `/api/admin/finance/dashboard` | ADMIN, MODERATOR | প্ল্যাটফর্মের আয়-ব্যয়, ঝুঁকিপূর্ণ পণ্য ও শীর্ষ ইনভেস্টমেন্ট ড্যাশবোর্ড। |

---

## ১৮. Admin - Settlement & Demo Clock

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `POST` | `/api/admin/settlement/run` | ADMIN | মেয়াদোত্তীর্ণ ইনভেস্টমেন্টের অটো-পেআউট ক্রন জব তাৎক্ষণিক রান করা। |
| `GET` | `/api/admin/demo/clock` | ADMIN | বর্তমান ডেমো বিজনেস ক্লক ও অফসেট দেখা। |
| `POST` | `/api/admin/demo/advance-time` | ADMIN | ডেমো টাইম ফাস্ট-ফরওয়ার্ড করা (৭ দিন এগিয়ে সাথে সাথে পেআউট টেস্ট করা)। |
| `POST` | `/api/admin/demo/reset-time` | ADMIN | ডেমো ঘড়ি রিয়েল টাইমে রিসেট করা। |

---

## ১৯. Investor - Invest ও Portfolio (USD)

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/products/:slug/estimate` | USER | Invest করার আগে ভালো, প্রত্যাশিত ও খারাপ তিনটি ফলাফল (ফি বাদে)। |
| `POST` | `/api/investments` | USER | নতুন ইনভেস্টমেন্ট (Approved KYC ও Idempotency-Key লাগে)। |
| `POST` | `/api/investments/:id/cancel` | USER | ১৫ মিনিটের মধ্যে ফি ছাড়া বাতিল, পুরো টাকা ফেরত। |
| `PATCH` | `/api/investments/:id` | USER | Auto-renew চালু বা বন্ধ করা। |
| `GET` | `/api/portfolio/summary` | USER | এখন ইনভেস্ট করা টাকা, বর্তমান মূল্য ও সর্বমোট লাভ (USD cents)। |
| `GET` | `/api/investments?status=` | USER | Active, completed বা cancelled তালিকা। |
| `GET` | `/api/investments/:id` | USER | একটি ইনভেস্টমেন্টের বিস্তারিত। |
| `GET` | `/api/investments/:id/events` | USER | ইনভেস্টমেন্টের টাইমলাইন। |
| `GET` | `/api/admin/payouts/stuck` | ADMIN | ২ ঘণ্টার বেশি আটকে থাকা পেআউট ও কারণ। |
| `POST` | `/api/admin/investments/:id/payout` | ADMIN | আটকে থাকা পেআউট হাতে চালানো (dryRun দিয়ে প্রিভিউ)। |
| `POST` | `/api/admin/investments/:id/cancel` | ADMIN | যেকোনো সময় active ইনভেস্টমেন্ট বাতিল। |
| `POST` | `/api/admin/investments/:id/adjust` | ADMIN | পেআউট হওয়া ইনভেস্টমেন্ট সংশোধন (payout_adjustment)। |
| `POST` | `/api/admin/products/:id/sales/:period/release` | ADMIN | Flag করা sales period ছেড়ে দেওয়া। |
| `POST` | `/api/admin/test/investments/:id/mature` | ADMIN | শুধু টেস্ট: টাইমার এখনই শেষ করা। |
| `POST` | `/api/admin/test/investments/:id/pay-out-now` | ADMIN | শুধু টেস্ট: এখনই পেআউট। |

---

## ২০. Investor - Notification ও Account Security

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `GET` | `/api/notifications` | USER | নোটিফিকেশন তালিকা (নতুন আগে)। |
| `POST` | `/api/notifications/read` | USER | নোটিফিকেশন পড়া হিসেবে চিহ্নিত করা। |
| `GET` | `/api/me/notification-settings` | USER | কোন ইমেইল চান তার সেটিং। |
| `PUT` | `/api/me/notification-settings` | USER | ইমেইল সেটিং সংরক্ষণ। |
| `GET` | `/api/statements` | USER | মাসিক ও বার্ষিক স্টেটমেন্টের তালিকা। |
| `GET` | `/api/statements/:id/download` | USER | ৫ মিনিটের সাইন করা PDF লিংক। |
| `GET` | `/api/me/devices` | Authenticated | লগইন থাকা ডিভাইসের তালিকা। |
| `DELETE` | `/api/me/devices/:id` | Authenticated | অন্য ডিভাইস সাইন আউট করা। |
| `POST` | `/api/me/2fa/setup` | Authenticated | টু-স্টেপ চালু করার SMS কোড। |
| `POST` | `/api/me/2fa/disable` | Authenticated | টু-স্টেপ বন্ধ করার SMS কোড। |
| `POST` | `/api/me/2fa/confirm` | Authenticated | কোড দিয়ে টু-স্টেপ নিশ্চিত করা। |
| `PUT` | `/api/me/password` | Authenticated | পাসওয়ার্ড পরিবর্তন (অন্য সব সেশন বন্ধ হয়)। |
| `POST` | `/api/auth/login/2fa` | Public | টু-স্টেপ সাইন-ইনের কোড। |
| `POST` | `/api/admin/products/:id/updates` | ADMIN | কোম্পানির আপডেট পোস্ট ও নোটিফিকেশন পাঠানো। |

---

## ২১. Demo mode, পাসওয়ার্ড রিসেট ও Admin মেসেজ

| মেথড | এন্ডপয়েন্ট | পারমিশন | কাজের বিবরণ |
|---|---|---|---|
| `POST` | `/api/auth/password/forgot` | Public | মোবাইলে পাসওয়ার্ড রিসেট কোড পাঠানো। |
| `POST` | `/api/auth/password/reset` | Public | কোড দিয়ে নতুন পাসওয়ার্ড সেট করা। |
| `POST` | `/api/admin/test/networks/open` | ADMIN | শুধু টেস্ট: সব কয়েন ও নেটওয়ার্ক খোলা। |
| `POST` | `/api/admin/test/investors/:id/fake-deposit` | ADMIN | শুধু টেস্ট: নকল ডিপোজিট। |
| `POST` | `/api/admin/test/withdrawals/:id/complete` | ADMIN | শুধু টেস্ট: অনুমোদিত উইথড্র শেষ করা। |
| `POST` | `/api/admin/products/:id/campaign/pause` | ADMIN | ক্যাম্পেইন সাময়িক বন্ধ করা। |
| `POST` | `/api/admin/products/:id/campaign/resume` | ADMIN | ক্যাম্পেইন আবার চালু করা। |
| `GET` | `/api/admin/messages` | ADMIN | পাঠানো মেসেজের তালিকা। |
| `POST` | `/api/admin/messages` | ADMIN | ইনভেস্টরদের মেসেজ পাঠানো। |

---

> 💡 **নোট:** সবগুলো এপিআই-তে ব্যাংকিং গ্রেড ডাবল-এন্ট্রি একাউন্টিং, পিউরিটি ট্রানজেকশন (`prisma.$transaction`), আইপি ট্র্যাকিং, রেট লিমিটিং এবং লাইভ সকেট ব্রডকাস্ট নিশ্চিত করা রয়েছে।

