# Segment 6 Implement Guide

> Report: [PERF_SEGMENT_6_REMAINING.md](PERF_SEGMENT_6_REMAINING.md). 1 DB RTT ≈ 235ms. **Implement hoyechhe** (L2, ⚠️ cache, 🔒 chhara). Guide theke parthokko report er "Implement status" e.
> 🔒 = schema/config change, permission lagbe. ⚠️ = behaviour change, apnar decision lagbe.

## Summary

| # | Kaj | Ekhon method | Notun method | RTT | Big O |
|---|---|---|---|---|---|
| H1 | 2FA / reset code milano | read → claim → read/mark | ek `updateManyAndReturn` (claim + row) | thik 3→2, bhul 3→1 | O(1), same |
| H2 | Deposit start/submit | `chainMismatch` protibar DB + 5 sequential check | 60s "ok" cache + `Promise.all` | start 5→1, baki −1 | O(1) |
| H3 | BEP20 tx lookup | 3 sequential RPC; loop e `await blockTime` | receipt ‖ blockNumber; block time parallel | RPC 3→1–2 | same, depth B→⌈B/10⌉ |
| M1 | Legacy admin finance | full table aggregate + sequential findMany | raw JOIN, `Promise.all`, ⚠️ 30s cache | 3→2 (hit 0) | O(L+I) → O(1) hit |
| M2 | Legacy company products | company → product, groupBy sob userId | relation filter, `COUNT(DISTINCT)`, `Promise.all` | 4→1, 3→1, 4→2 | transfer O(U)→O(1) |
| M3 | Legacy company admin | sequential count/clash/refetch | parallel, `include` in update | 4→3, ~13→~9, 5→4 | same |
| M4 | BDT deposit approve/reject | `updateMany` + `findUnique` | `updateManyAndReturn` | 7→6, 5→4 | same |
| L1–L3 | Choto | `select *`, sequential, sob link porha | `select`, `Promise.all`, `findUnique` | −0 to −2 | O(L)→O(1) |
| 🔒 | Index, relationJoins | seq scan / nested query | index / join | — | O(N)→O(log N) |

**Order:** H1 → H2 → H3. Egulo live, ar schema change lage na. Legacy ekhono use hole: M2 → M1 → M3 → M4. Tarpor Low, ar shesh e 🔒.

---

## H1. `auth/codes.ts` `redeemCode`

**Ekhon (3 RTT):** `findFirst` → `updateMany` (attempts+1) → bhul hole `findUniqueOrThrow` (attemptsLeft er jonno) / thik hole `updateMany` (usedAt).

**Notun:** sob shorto ek ta conditional UPDATE e, ar row ta RETURNING diye ferot ashe. Ei pattern already codebase e use hoy (`auth/sessions.ts`, `kyc/service.ts`), tai raw SQL ar `sqlUtc` lagbe na.

```ts
export async function redeemCode(id, code, purposes, errors, userId?) {
  const now = new Date();
  const scope = { id, purpose: { in: purposes }, ...(userId ? { userId } : {}) };
  // Claim + porha ek query te: id/purpose/user mile, bebohar hoy ni, batil na, chesta baki, somoy ache
  const [row] = await prisma.securityCode.updateManyAndReturn({
    where: { ...scope, usedAt: null, voidedAt: null, attempts: { lt: CODE_MAX_ATTEMPTS }, expiresAt: { gt: now } },
    data: { attempts: { increment: 1 } },
  });
  if (!row) throw await redeemFailure(scope, errors, now);

  const admin = acting();
  if (admin ? !verifyTotp(decryptSecret(admin.totpSecret), code) : !otpMatches(row.codeHash, id, row.purpose, code)) {
    if (admin) await wrongActingCode(admin.id);
    throw new AppError(422, 'invalid_otp', "That code isn't right. Check the text message and try again.", {
      attemptsLeft: Math.max(0, CODE_MAX_ATTEMPTS - row.attempts), // RETURNING er man, alada porha lage na
    });
  }
  const used = await prisma.securityCode.updateMany({ where: { id, usedAt: null }, data: { usedAt: new Date() } });
  if (used.count !== 1) throw errors.gone();
  return row;
}

/** Claim hoy ni: keno, sheta bujhte ekbar porha (shudhu failure path e) */
async function redeemFailure(scope: Prisma.SecurityCodeWhereInput, errors: { gone: () => AppError; expired: () => AppError }, now: Date) {
  const row = await prisma.securityCode.findFirst({ where: scope, select: { usedAt: true, voidedAt: true, attempts: true, expiresAt: true } });
  if (!row || row.usedAt) return errors.gone();
  if (row.voidedAt || row.attempts >= CODE_MAX_ATTEMPTS) return codeDead();
  if (row.expiresAt <= now) return errors.expired();
  return codeDead(); // ei muhurte onno request bodle diyeche
}
```
`codeDead()` ekhon `dead` closure. Eta file e ekta choto function hishebe tule ante hobe.

`sendSecurityCode`: `findMany` e `take: limit` jog korun. `recent[limit - 1]` er jonno er beshi row lage na.

**Fol:** sothik code **2 RTT** (−470ms), bhul code **1 RTT** (−470ms), expired/used **2 RTT** (ekhon 1).
**Jhuki / check:**
- Returned `row.attempts` ekhon +1 kora man. Duijon caller (`auth/service.ts:316` `loginTwoFactor`, `account/routes.ts:100`) shudhu `userId` ar `purpose` use kore, tai kono shomossa nai.
- Expired code e attempts bare na, eta age o barto na. Behaviour same thake.
- Test: 2-step login e sothik code, bhul code 5 bar (attemptsLeft 4..0, tarpor `otp_expired`), expired code (`challenge_expired`), password reset, 2FA chalu/bondho.

> Same `updateManyAndReturn` pattern Segment 5 guide er H3 (`vRegistration`) e o `$queryRaw` er bodole use kora jay.

---

## H2. Deposit: `chainMismatch` cache + parallel check

### H2a. `chain/stamp.ts`
**Ekhon:** protibar `appSetting.findUnique` (1 RTT). Value ta process cholakalin bodlay na.
**Notun:** "match" hole 60s memory te mone rakha. Mismatch hole cache hobe na, protibar check hobe.

```ts
const OK_TTL_MS = 60_000;
let okUntil = 0;

export async function chainMismatch(): Promise<string | null> {
  if (Date.now() < okUntil) return null;
  const mine = serverChain();
  let row = await prisma.appSetting.findUnique({ where: { key: STAMP_KEY } });
  if (!row) {
    await prisma.appSetting.createMany({ data: [{ key: STAMP_KEY, value: mine }], skipDuplicates: true });
    row = await prisma.appSetting.findUnique({ where: { key: STAMP_KEY } });
  }
  if (!row || row.value === mine) {
    okUntil = Date.now() + OK_TTL_MS;
    return null;
  }
  // ... baki same (warn + message)
}
```
**Keno forever na, 60s:** DB muche onno network er server age stamp likhle, ei server sorbochcho 60s er moddhe sheta dhorbe.

### H2b. `chain/deposits.ts` `assertCanDeposit` + `startDeposit`
**Ekhon:** `assertNotFrozen` → `getEmergency` → `chainMismatch` → `networkSetting` → `depositWallets` → `tokenUser`, sob ek er por ek (cache chhara 5 RTT).
**Notun:**
```ts
async function assertCanDeposit(userId: string, kycStatus: string, network: ChainNetwork) {
  if (kycStatus !== 'approved') throw new ApiError(403, 'kyc_required', 'Complete your identity check to deposit.');
  const [, emergency, wrongChain, setting] = await Promise.all([
    assertNotFrozen(userId), getEmergency(), chainMismatch(), networkSetting(ASSET, network),
  ]);
  if (emergency.pauseDeposits || wrongChain) throw depositsPaused();
  if (!setting || !openState(setting).depositsOpen) throw depositsPaused();
  return setting;
}

export async function startDeposit(userId: string, kycStatus: string, network: ChainNetwork) {
  const [setting, wallets, user] = await Promise.all([
    assertCanDeposit(userId, kycStatus, network), depositWallets(network), tokenUser(userId),
  ]);
  if (!wallets.length) throw depositsPaused();
  const { token, expiresAt } = issueToken(user, network);
  // ... baki same
}
```
**Fol:** deposit start 5 → **1 RTT** (~0.9s kombe). `submitTx`, `payoutProblem`, `autoSend` ar watcher e −1 RTT protibar.
**Jhuki:** error er order same thake. Frozen account e `assertNotFrozen` reject kore, tai age jei `accountFrozen` ashto sheta e ashbe. Shudhu frozen account er request e kichu query beshi chole (bad jay), kono data leak hoy na.
**Note:** `chain/deposits.ts` Segment 4 e cite hoyechhilo. Ei fix ta notun, ar file ta ei list er bahire.

---

## H3. `chain/bsc.ts`: RPC parallel

### H3a. `lookupBscTx` (BEP20 deposit submit, reserve)
**Ekhon:** receipt → `confirmed` (`eth_blockNumber`) → `blockTime` (`eth_getBlockByNumber`) = 3 sequential RPC.
**Notun:**
```ts
export async function lookupBscTx(txHash: string): Promise<TxLookup> {
  // blockNumber receipt er upor nirbhor kore na: ekshathe chaowa
  const [receipt, head] = await Promise.all([
    bscRpc<Receipt>('eth_getTransactionReceipt', [txHash]),
    bscRpc<string>('eth_blockNumber', []),
  ]);
  if (!receipt) {
    const tx = await bscRpc<unknown>('eth_getTransactionByHash', [txHash]);
    return tx ? { state: 'pending' } : { state: 'not_found' };
  }
  if (receipt.status !== '0x1') return { state: 'failed', reason: 'The transaction was reverted on chain.' };
  const n = hexToBig(receipt.blockNumber);
  if (n > hexToBig(head) - BigInt(env.BSC_CONFIRMATIONS)) return { state: 'pending' };
  // Kichu RPC log-e blockTimestamp dey: thakle alada call lage na
  const stamp = receipt.logs.find((l) => l.blockTimestamp)?.blockTimestamp;
  const blockAt = stamp ? new Date(Number(hexToBig(stamp)) * 1000) : await blockTime(n);
  const list = await transfersFromLogs(receipt.logs.map((l) => ({ ...l, transactionHash: txHash, blockNumber: receipt.blockNumber })));
  return { state: 'ok', blockAt, transfers: list.map((t) => ({ ...t, blockAt })) };
}
```
`outcome()` e o eki: receipt ar `eth_blockNumber` `Promise.all` e.

### H3b. `transfersFromLogs` (watcher): RPC N+1
**Ekhon:** loop er bhitore `await blockTime(n)`, protita notun block er jonno ek ta RPC, ek er por ek.
**Notun:** age dorkari block gulo ber kore 10 ta kore parallel e cache e bhora. Tarpor loop shudhu cache theke pore.
```ts
const BLOCK_TIME_BATCH = 10; // public RPC rate limit er moddhe

async function warmBlockTimes(logs: RawLog[], contract: string) {
  const need = [...new Set(
    logs.filter((l) => !l.removed && !l.blockTimestamp && l.address.toLowerCase() === contract)
      .map((l) => hexToBig(l.blockNumber))
      .filter((n) => !blockTimes.has(n)),
  )];
  for (let i = 0; i < need.length; i += BLOCK_TIME_BATCH) {
    await Promise.all(need.slice(i, i + BLOCK_TIME_BATCH).map(blockTime));
  }
}
// transfersFromLogs er shurute: await warmBlockTimes(logs, contract);
```
**Fol:** `lookupBscTx` RPC depth 3 → **1–2** (~0.2–0.5s kombe protita BEP20 submit e). Watcher e B block → ⌈B/10⌉ round.
**Jhuki:**
- Receipt `null` hole `eth_blockNumber` call ta noshto hoy, tobe khub sosta.
- `BSC_RPC_URL` provider er rate limit dekhe batch size thik korte hobe.
- `bsc.ts` er test e `bscRpcHooks.call` parallel call o handle kore kina dekhte hobe.

> TRC20: `tron/client.ts` ei list e nai. Okhane o lookup ek er por ek chole kina alada kore dekhte hobe.

---

## M1. `admin/finance.ts` (legacy admin)

**`/dashboard` top products. Ekhon:** `investment.groupBy(productId)` → Promise.all shesh hole alada `product.findMany` → `topProducts.find`.
**Notun:** ek ta raw query, Promise.all er bhitore:
```ts
prisma.$queryRaw<{ id: string; title: string; invested: bigint; investments: bigint }[]>`
  SELECT p."id", p."title", SUM(i."amount")::bigint AS invested, COUNT(*)::bigint AS investments
  FROM "investments" i JOIN "products" p ON p."id" = i."productId"
  GROUP BY p."id", p."title"
  ORDER BY invested DESC
  LIMIT 5`,
// map: { id, title, investments: Number(x.investments), invested: t(x.invested) }
```
Depth 3 → **2**. `atRisk` er `select company` er jonno ekta level baki thake.

**⚠️ Cache (`/summary`, `/dashboard`):** response JSON e Date nai, tai `lib/cache` er `cacheGetOrSet` diye 30s rakha jay.
```ts
const FINANCE_TTL_SEC = 30;
adminFinanceRouter.get('/summary', requireRole('ADMIN', 'MODERATOR'), async (_req, res) => {
  res.json((await cacheGetOrSet('admin:finance:summary', FINANCE_TTL_SEC, loadSummary)).data);
});
```
Repeat load **0 RTT**, ar DB kaj O(L+W+P) → O(1). Tobe admin 30s purono number dekhbe, tai korbo kina apni bolben.

**`/users/:id/wallet`:**
```ts
const [user, wallet, ledger] = await Promise.all([
  prisma.user.findUnique({ where: { id }, select: { id: true, publicId: true, username: true, role: true } }),
  getWalletSummary(id),
  listLedger(id, q.limit, q.cursor),
]);
if (!user) throw new AppError(404, 'NOT_FOUND', 'User not found');
```
3 → **1 RTT**.

**🔒 `/audit` index:**
```sql
CREATE INDEX "audit_logs_action_createdAt_idx" ON "audit_logs"("action", "createdAt" DESC, "id" DESC);
```
Schema: `@@index([action, createdAt(sort: Desc), id(sort: Desc)])`.

---

## M2. `products/company.ts` + `shared.ts` (legacy)

**`ownProduct`, 2 → 1:**
```ts
async function ownProduct(userId: string, id: string) {
  const p = await prisma.product.findFirst({ where: { id, company: { userId } } });
  if (!p) throw new AppError(404, 'NOT_FOUND', 'Product not found');
  return p;
}
```

**`productFinance`: query ar hisab alada, investorCount `COUNT(DISTINCT)`:**
```ts
export const financeRows = (productId: string) =>
  Promise.all([
    prisma.investment.aggregate({ where: { productId, status: 'ACTIVE' }, _sum: { payableAmount: true, amount: true }, _count: { _all: true } }),
    prisma.investment.aggregate({ where: { productId, status: 'PAID' }, _sum: { payableAmount: true }, _count: { _all: true } }),
    prisma.investment.findFirst({ where: { productId, status: 'ACTIVE' }, orderBy: { maturesAt: 'asc' }, select: { maturesAt: true } }),
    // Shudhu shongkhya: sob userId memory te ana lage na
    prisma.$queryRaw<[{ n: bigint }]>`SELECT COUNT(DISTINCT "userId") AS n FROM "investments" WHERE "productId" = ${productId}`,
  ]);

export function financeOf(p: Product, [active, paid, next, [{ n }]]: Awaited<ReturnType<typeof financeRows>>) {
  // ... age-r return object, investorCount: Number(n)
}
export const productFinance = async (p: Product) => financeOf(p, await financeRows(p.id));
```

**Route gulo:**
- `GET /:id`: `const [p, rows] = await Promise.all([ownProduct(uid, id), financeRows(id)]); res.json(toOwnerProductDto(p, financeOf(p, rows)));` 4 → **1**.
- `POST /:id/submit`: `const [, p0] = await Promise.all([approvedCompany(uid), ownProduct(uid, id)]);` 3 → **1**.
- `PATCH /:id`: `updateMany` + `findUniqueOrThrow` → `const [row] = await prisma.product.updateManyAndReturn({ where: { id, status: p.status }, data }); if (!row) throw …`. 4 → **2**.
- `GET /`: company porha bad: `where: { company: { userId: req.auth!.id }, ...status }`. 2 → **1**.
- `fund-repayment`: shesher `findUniqueOrThrow` ar `productFinance` → `Promise.all([findUniqueOrThrow, financeRows(id)])`.

**Jhuki:** product onno company r hole `financeRows` er query o chole (bad jay), kintu tar result response e jay na. 404 same thake. Submit e age `COMPANY_NOT_APPROVED` ashto. Ekhon `Promise.all` e je age reject kore tar error ashbe. Tai company approved na ar product o nai, emon case e kon error ashe seta test korte hobe. Dorkar hole `Promise.allSettled` diye order thik rakhun.

---

## M3. `company/routes.ts` admin (legacy)
- `GET /:id`: `atRiskCount` er `product.count` ta age-r `Promise.all` er bhitore dhukano. 4 → **3**.
- `PATCH /:id`: tin ta clash check ek `Promise.all` e:
  ```ts
  const [regClash, nameClash, mobileClash] = await Promise.all([
    body.registrationNo && body.registrationNo !== target.registrationNo ? prisma.companyProfile.findUnique({ where: { registrationNo: body.registrationNo }, select: { id: true } }) : null,
    body.ownerUsername && body.ownerUsername !== target.user.username ? prisma.user.findUnique({ where: { username: body.ownerUsername }, select: { id: true } }) : null,
    body.ownerMobile && body.ownerMobile !== target.user.mobile ? prisma.user.findUnique({ where: { mobile: body.ownerMobile }, select: { id: true } }) : null,
  ]);
  ```
  Tx er bhitore `tx.companyProfile.update({ where: { id }, data: companyData, include: { user: userSelect } })` er result ferot din. Tahole shesher `findUniqueOrThrow` bad jay. Kintu user update er **pore** company update korte hobe, na hole `user` purono thakbe. ~13 → **~9**.
- `transition`: `updateMany` + `findUniqueOrThrow` → `updateManyAndReturn`. 5 → **4**.

---

## M4. `deposits/routes.ts` approve/reject
```ts
const [d] = await tx.depositRequest.updateManyAndReturn({
  where: { id, status: 'PENDING' },
  data: { status: 'APPROVED', reviewedById: adminId, reviewedAt: new Date(), note },
});
if (!d) {
  const exists = await tx.depositRequest.findUnique({ where: { id }, select: { status: true } });
  if (!exists) throw new AppError(404, 'NOT_FOUND', 'Deposit request not found');
  throw new AppError(409, 'ALREADY_REVIEWED', `Deposit is already ${exists.status}`);
}
```
Approve 7 → **6**, reject 5 → **4**. Double approve ekhono atke (conditional WHERE).

---

## Low
- **L1** `investments/routes.ts` portfolio: `findMany` e `select` dite hobe shudhu `accrualAt` ar loop er field e: `amount`, `payableAmount`, `durationDays`, `startedAt`, `maturesAt` (lagle `accrualAt` er `Inv` type theke nishchit korun). RTT same, data kome.
- **L2** `chain/reserve.ts` `claimReserveTx`: lock er por ek query:
  ```ts
  const [hit] = await tx.$queryRaw<{ credited: boolean; before: boolean; matched: string | null }[]>`
    SELECT EXISTS (SELECT 1 FROM "wallet_transactions" WHERE "chainKey" = ${r.chainKey}) AS credited,
           EXISTS (SELECT 1 FROM "platform_ledger" WHERE "type" = 'reserve_top_up' AND "reference" = ${r.chainKey}) AS before,
           (SELECT "matchedTxId" FROM "unmatched_deposits" WHERE "chainKey" = ${r.chainKey}) AS matched`;
  ```
  Table/column naam `schema.prisma` er `@@map` theke mile nite hobe. Caller ke `unmatched` row ferot dite hoy, tai third subquery puro row nite hobe, ba alada `findUnique` rakhte hobe. 4 → 2–3. Kom hoy, tai optional.
- **L3** `telegram/links.ts`: `redeemCode` e `const [staff, links] = await Promise.all([activeAdmin(found.staffId), allLinks()])` (−1). `linkOf` → `prisma.appSetting.findUnique({ where: { key: PREFIX + staffId } })` + JSON parse (O(L) → O(1)).

---

## 🔒 Permission lagbe
| Kaj | Ki change | Labh |
|---|---|---|
| Audit `action` index | migration + schema `@@index` | `/audit?action=` O(N) → O(log N + k) |
| `products.atRisk` partial index | migration only: `CREATE INDEX … ON "products"("companyId") WHERE "atRisk";` | O(P) → O(k), product table choto |
| `relationJoins` | `schema.prisma` generator `previewFeatures = ["relationJoins"]` + query te `relationLoadStrategy: 'join'` | Nested include e protita level −1 RTT, puro app e |
| ⚠️ M1 finance cache | code (behaviour: 30s purono) | Admin dashboard 0 RTT repeat |

## Perf er bahire (alada task, permission chhara chhui na)
- Company reset-password er auto password durbol (`Reset@` + 6 digit).
- Silent catch: `teams/routes.ts:182`, `chain/keys.ts:102`.
- Float money: `investments/routes.ts:91`.
- BDT deposit pending limit atomic na.

## Apni chalaben (ami chalabo na)
```powershell
npx tsc --noEmit
```
```powershell
npm test
```
- H1: 2-step login (thik/bhul/expired code), password reset, `/api/me` 2FA chalu/bondho.
- H2/H3: testnet e deposit start + BEP20 TXID submit. Shathe watcher log e deposit dhora porche kina.
- 🔒 index nile: `npx prisma migrate deploy`.
- Tarpor API client e time abar mapun (deposit start, 2FA verify).
