# নীলনকশা: Deposit Wallet ও Payout Wallet (Reserve fund)

তারিখ: ১৭ ডিসেম্বর ২০২৬। অবস্থা: শুধু নকশা, কোড এখনো বদলানো হয়নি।

## ১. নিয়ম

| | Deposit Wallet | Payout Wallet (Reserve fund) |
|---|---|---|
| কাজ | User-এর টাকা নেওয়া | User-কে টাকা দেওয়া |
| কয়টা | প্রতি নেটওয়ার্কে ৫০টা পর্যন্ত | প্রতি নেটওয়ার্কে একটা |
| Admin কী দেয় | শুধু public address | Private key (ঠিকানা key থেকে নিজে বের হয়) |
| টাকা কে ঢোকায় | User | Admin, আগে থেকে |
| User-কে ঠিকানা দেখানো হয়? | হ্যাঁ | কখনো না |
| Pause | প্রতিটা আলাদা করে | নেই। থামাতে হলে key সরানো বা withdraw pause |

কোম্পানির সাথে সব লেনদেন **cash**। সেটা ওয়ালেটের কোনো সংখ্যায় ঢোকে না, কোম্পানির নিজের খাতায় থাকে (এখন যেমন আছে)।

## ২. টাকার পথ

**ডিপোজিট**
1. User পরিমাণ লেখে, backend চালু Deposit Wallet-গুলোর মধ্যে ফাঁকা একটা দেয়, সময় ১০ মিনিট।
2. User USDT পাঠায়, TXID দেয় (না দিলেও backend নিজে খোঁজে)।
3. Backend blockchain-এ মেলায়: আসল USDT, ঠিক ঠিকানা, ঠিক পরিমাণ, ঠিক সময়, TXID আগে ব্যবহার হয়নি।
4. মিললে User-এর ব্যালেন্স বাড়ে। না মিললে "Needs review", admin দেখে।

**Withdraw**
1. User request করে ও নিজের code দেয়। টাকা তার ব্যালেন্স থেকে আটকে যায়।
2. Telegram ও ড্যাশবোর্ডে খবর আসে।
3. Admin Confirm চাপে ও authenticator code দেয়।
4. Backend আগে Payout Wallet দেখে (ধাপ ৪)। ঠিক থাকলে key খুলে সই করে পাঠায়।
5. Blockchain-এ দেখা গেলে Completed।

**Payout Wallet ভরা**
- Admin বাইরে থেকে USDT পাঠালে backend নিজে ধরে "Added by admin" লেখে। TXID দিতে হয় না।
- Deposit Wallet থেকে পাঠালে "Moved from deposit wallets" লেখে। নতুন টাকা হিসেবে গোনে না।

## ৩. Deposit Wallet-এর পেজ
- **Add addresses:** এক লাইনে একটা করে একসাথে অনেক ঠিকানা paste করা যায়, authenticator code একবার। ভুল, ডুপ্লিকেট, USDT contract বা Payout Wallet-এর ঠিকানা হলে কোন লাইনে ভুল তা দেখায়, তখন কিছুই সেভ হয় না।
- **Pause / Resume:** Pause করলে নতুন কেউ ঠিকানাটা পায় না। যার ১০ মিনিট চলছে তার ডিপোজিট ধরা হয় (এখন pause করলে তারটাও বাতিল হয়ে যায়, এটা বদলাবে)।
- **Remove:** যে ঠিকানায় কখনো টাকা বা request আসেনি শুধু সেটা মোছা যায়। বাকিগুলো Turn off হয়, হিসাব থেকে যায়।
- প্রতিটার পাশে: এখন কত আছে, মোট কত এসেছে, শেষ কবে এসেছে।
- সব pause থাকলে user ডিপোজিট করতে পারে না, ড্যাশবোর্ডে সতর্কতা আসে।

## ৪. Confirm-এর আগে যাচাই
নিচের কোনোটা না মিললে Confirm থেমে যায়, request **অপেক্ষাতেই থাকে**, কারণ Telegram বা ড্যাশবোর্ডে লেখা আসে:
- ওই নেটওয়ার্কে Payout Wallet ও key আছে।
- USDT যথেষ্ট (confirm হয়েছে কিন্তু এখনো যায়নি এমন টাকা বাদ দিয়ে)। কম হলে কত লাগবে তা বলে।
- ফি-র BNB/TRX যথেষ্ট।
- নিজে পাঠানোর সীমার মধ্যে: একবারে $5,000, ২৪ ঘণ্টায় $20,000। বেশি হলে ড্যাশবোর্ড থেকে "Approve and send by hand" করা যায়।

**আটকে থাকা request:** approve হয়েছে কিন্তু পাঠানো হয়নি (TXID নেই), এমন request ড্যাশবোর্ড থেকে বাতিল করলে টাকা User-এর ব্যালেন্সে ফেরে। এখন WD-92534314 এই অবস্থায় আছে।

## ৫. Overview-এর হিসাব

**Payout Wallet (Reserve fund)**
- এখন কত আছে (blockchain থেকে)
- Admin মোট কত ঢুকিয়েছে, Deposit Wallet থেকে কত সরানো হয়েছে
- Confirm হওয়া withdraw: মোট ও কয়টা
- অপেক্ষায় কত, সব দিলে কত বাকি থাকবে

**Deposit Wallet**
- সব মিলিয়ে এখন কত, সব সময়ের মোট ডিপোজিট, আজকের ডিপোজিট
- কোন ঠিকানায় কত

**তালিকা**
- কে, কত, কবে, কোন ঠিকানায় দিয়েছে, TXID সহ
- কাকে, কত, কবে দেওয়া হয়েছে, কোন admin confirm করেছে, Telegram না ড্যাশবোর্ড থেকে, TXID সহ
- User ধরে: মোট জমা, মোট তোলা, এখন ব্যালেন্স

**Company (cash):** আলাদা অংশ, ওয়ালেটের টাকার সাথে যোগ হয় না।

**নাম বদল:** এখন খাতায় "Reserve fund" নামে যে হিসাব আছে (লাভ, ক্ষতি ও কোম্পানির ঘাটতি যেখান থেকে যায়), তার নাম হবে "Own funds (books)"। হিসাব একই থাকবে, শুধু নাম।

## ৬. মনে রাখার বিষয়
1. **দুই ওয়ালেটের মধ্যে টাকা নিজে যায় না।** Deposit Wallet-এর key সাইটে নেই, admin MetaMask থেকে সরায়। যে ঠিকানা থেকে সরাবে, সেখানে ফি-র জন্য একটু BNB লাগে। তাই শুরুতে ২-৩টা ঠিকানাই যথেষ্ট।
2. **কোম্পানি cash-এ লাভ দিলেও User তোলে USDT-তে।** যেমন User-এর $1,000 বিনিয়োগে কোম্পানি $1,200 cash ফেরত দিল। User-এর $1,200 USDT লাগবে, কিন্তু ওয়ালেটে এসেছিল $1,000। বাকি $200 admin-কে cash দিয়ে USDT কিনে Payout Wallet-এ দিতে হবে।
3. **খরচ (Add expense) লিখলে ওয়ালেটের খাতা থেকে কমে।** খরচটা cash-এ হলে "Chain vs books" ওই পরিমাণ অমিল দেখাবে। এই নকশায় এটা বদলানো হচ্ছে না।
4. Private key encrypt হয়ে জমা থাকে (hash নয়, কারণ hash থেকে key ফেরত আসে না, তখন পাঠানো যেত না)।

## ৭. কোডের কাজ

| ধাপ | কী | কোথায় |
|---|---|---|
| ১ | ওয়ালেটের ধরন `payout` যোগ; Site ওয়ালেটকে `payout` করা। `kind` ঘরটা লেখা (String), তাই migration লাগে না | `src/modules/tron/admin.ts`, `src/modules/chain/{deposits,payout,watcher,reserve}.ts` |
| ২ | Pause ঠিক করা, একসাথে অনেক ঠিকানা, Remove | `src/modules/tron/admin.ts` |
| ৩ | Confirm-এর আগে যাচাই (ড্যাশবোর্ড, batch, Telegram একই নিয়ম), আটকে থাকা request ফেরত | `src/modules/chain/payout.ts`, `src/modules/investor-wallet/admin.ts`, `src/modules/telegram/bot.ts` |
| ৪ | Payout Wallet-এ আসা টাকা নিজে ধরা | `src/modules/chain/watcher.ts` |
| ৫ | হিসাবের API | `src/modules/staff/overview.ts` |
| ৬ | Wallet পেজ ও Overview, নাম বদল | ড্যাশবোর্ড: `components/wallet`, `components/overview`, `components/treasury` |

**ডাটাবেজ:** Mumbai-তে একটাই বদল, Site ওয়ালেটের ধরন `hot` থেকে `payout`। লাইভ Render একই ডাটাবেজ ব্যবহার করে কিন্তু পুরোনো কোডে চলে, তাই deploy না হওয়া পর্যন্ত **লাইভে BEP-20 ডিপোজিট বন্ধ থাকবে** (Deposit Wallet যোগ না করা পর্যন্ত)।

## ৮. পরীক্ষা

**আমি (local ডাটাবেজ, নকল blockchain ও নকল Telegram):**
- Payout Wallet-এর ঠিকানা কখনো User পায় না।
- Pause করা ঠিকানা নতুন কেউ পায় না, চলমান ডিপোজিট ধরা হয়। ২০টা ঠিকানা একসাথে চলে।
- USDT কম, BNB কম, key নেই, সীমার বেশি: প্রতিটায় Confirm থামে, request অপেক্ষায় থাকে।
- দুই জায়গা থেকে একসাথে Confirm: টাকা একবারই যায়।
- আটকে থাকা request ফেরত দিলে টাকা একবারই ফেরে, আর পরে পাঠানো যায় না।
- Admin-এর টাকা ও Deposit Wallet থেকে সরানো টাকা আলাদা গোনা হয়, "Chain vs books" $0 থাকে।

**একসাথে (BSC Testnet, নকল টাকা):** Deposit Wallet যোগ, ডিপোজিট, pause, withdraw Telegram ও ড্যাশবোর্ড থেকে, Payout Wallet ভরা, Overview মেলানো।
