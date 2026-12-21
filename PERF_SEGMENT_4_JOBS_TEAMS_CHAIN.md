# Segment 4 Report — Teams + background jobs + blockchain

Scope: `teams/*`, `invest/payout.ts`, `invest/settle.ts`, `notifications/{jobs,email,company}.ts`, `chain/*`, `tron/client.ts`, `telegram/*`, `investor-wallet/cleanup.ts`, `vestora/cleanup.ts`. Scheduler: [src/jobs/settlement.ts:178](src/jobs/settlement.ts:178) (Segment 1 H3).
Shudhu code pore analysis. Kono code change hoyni, kono test/script chalano hoyni. Line number grep diye verify kora.

Mul kotha: job gulo API-r **ek-i pool** (15 connection) use kore. Ar shob job ek `safeTick`-e **ekta-r por ekta** chole (protি 30s). Ekta job slow hole porer job gulo dheri kore: payout dheri, team cycle dheri, email dheri. Job gulo lomba transaction-e lock (campaign row, wallet, advisory) dhore rakhe, tai investor-er invest/withdraw-o opekkha kore.

Notun job-er lekha **API delay** hoy tin bhabe:
1. **Lock contention:** job-er tx campaign/wallet row lock dhore rakhe, ar investor-er invest oi row-e opekkha kore.
2. **Pool use:** job-er lomba tx connection dhore rakhe.
3. **Result dheri:** payout, deposit credit, notification dheri-te ashe, user-er kache "slow" mone hoy.

---

## 🔴 High

### H1. Payout tick: investment proti ~25 RTT transaction, sequential, campaign lock soho

- Kothay:
  - [invest/payout.ts:374](src/modules/invest/payout.ts:374) `runPayoutTick`: due investment loop ([:406](src/modules/invest/payout.ts:406)). Protita investment-er jonno alada `$transaction`, **sequential**.
  - [settleInvestment :103](src/modules/invest/payout.ts:103) transaction-er bhitore:
    - findUnique, round hole `lockCampaign` + `coverShortfall` (accountNet 2 aggregate + aggregate)
    - claim updateMany, findUniqueOrThrow, latest campaign findFirst
    - [lockCampaign loop :150](src/modules/invest/payout.ts:150), campaign findUnique, `closeIfEnded`, campaign update
    - `adjustWallet`, `moveUnwithdrawnProfit`
    - [recordCommissions :163](src/modules/invest/payout.ts:163): `getTeamRules(tx)` cache bypass + user + leader + users, ~5 query
    - walletTxn ×1–2, ledger `createMany`, salesRow updateMany, event create, `notify` (+ teamsMuted)
    - auto-renew hole `openInvestment` (~9)
    - [completeCampaign :244](src/modules/invest/payout.ts:244): **protita investment-e** abar lockCampaign + findFirst running (+ aggregate)
    - shesh-e findUniqueOrThrow
  - Mot ≈ **22–35 RTT** proti investment, ar puro shomoy **campaign row `FOR UPDATE`** lock thake.
- Effect:
  - High-risk slot (24h) ba low-risk round-er `payoutAt` ek shathe shobar maturity ane. Ekta campaign-e 500 investment = 500 × ~25 RTT ≈ 12,500 RTT. 30ms hole ~6 minute.
  - Oi shomoy campaign row barbar lock hoy, tai oi product-e **investor-er invest/cancel opekkha kore** (Segment 2 H1-er shathe jog hoy).
  - Ek tick-e shesh na hole `safeTick`-er baki job (team, email, ledger) dheri hoy.
- Complexity: **O(N × 25 × RTT)** sequential. Campaign proti `completeCampaign` **O(N)** bar, kintu dorkar ekbar.
- Onno:
  - Calculating investment (data nai) protita tick-e abar ashe. Product proti `loadProduct` ([:38](src/modules/invest/payout.ts:38)) puro series load kore (**O(F)**) **protি 30s**, data na asha porjonto.
  - [:418](src/modules/invest/payout.ts:418) `markCalculating(i).catch(() => undefined)`: silent catch (CLAUDE.md rule 5).
- Fix:
  1. Campaign-dhore group kore **batch settle**: ek tx-e campaign ekbar lock, 50–100 investment-er claim `updateMany ... RETURNING`, wallet update `UPDATE ... FROM unnest(...)`, walletTxn/ledger/event/notification `createMany`, pool `decrement` ekbar jog kore. **O(N) RTT → O(N/batch) RTT**.
  2. `completeCampaign` batch-er sheshe ekbar.
  3. `recordCommissions`: rules ekbar (cache), referrer/leader batch `IN` diye.
  4. Calculating investment-e `nextCheckAt` rakho, ba sales row ashle tobe abar dekho. Series cache (Segment 2 H3).
  5. Commission-er moto non-critical kaj (notification) tx-er baire.

### H2. Team commission batch: 100 ta (admin release 200) sequential, ek tx-e, timeout hole loop

- Kothay: [teams/commission.ts:97](src/modules/teams/commission.ts:97) `payBatch`. Job batch `BATCH = 100` ([:34](src/modules/teams/commission.ts:34)), admin release 200 porjonto ([:396](src/modules/teams/commission.ts:396)). Ek transaction-e `lockReserve` (advisory lock), tarpor [loop :107](src/modules/teams/commission.ts:107)-e commission proti `payOne`: `adjustWallet` + walletTxn create + ledger `post` (~4 RTT).
- Effect:
  - Job: 100 commission = ~400 RTT, kintu tx `timeout: 30_000`. RTT ~75ms-er beshi hole 30s par hoy, tai **timeout, rollback**. Admin release (200) = ~800 RTT, RTT ~37ms-er beshi holei timeout.
  - Row gulo `due`-i theke jay, porer tick-e abar ek-i 100 → **protibar fail (livelock)**. Commission kokhono pay hoy na, ar protি 30s-e ~30s connection atka thake.
  - DB RTT kom hole (ek-i region) ekhon kaj kore, kintu kono margin nai. API server-er region (open question) janle nishchit bola jabe.
- Complexity: **O(N × 4 × RTT)** ek tx-e.
- Fix:
  - Batch choto koro (50).
  - User dhore jog kore: wallet `UPDATE ... FROM (VALUES ...)` ek query, walletTxn ar ledger `createMany`. **O(N) RTT → O(1) RTT** proti batch.
  - Reserve check SQL-e (running sum).

### H3. Team tick: investment proti alada tx + member proti notification loop

- Kothay:
  - [teams/cycles.ts:242](src/modules/teams/cycles.ts:242) due query: `teamId not null, teamCountedAt null, cancellableUntil < now`. Ei column gulo-r **index nai**, tai **protি 30s-e puro `listed_investments` scan, O(I)**.
  - [:250](src/modules/teams/cycles.ts:250) protita investment-e `countInvestment` tx, sequential: claim, find, team lock, team, member, cycle, upsert, update ×2 (~10 RTT).
  - Tarpor [settleCycle :148](src/modules/teams/cycles.ts:148): `getTeamRules(tx)` (cache bypass), seats, members.
  - Cycle complete/alert hole **member proti `say` (notify)** loop ([:167](src/modules/teams/cycles.ts:167), [:183](src/modules/teams/cycles.ts:183), [:193](src/modules/teams/cycles.ts:193)), team row lock dhore.
  - Ek-i pattern:
    - [benefits.ts:72](src/modules/teams/benefits.ts:72): benefit bodlale member proti `notify`.
    - [checkTopTen :316](src/modules/teams/cycles.ts:316): top-10 bodlale team member proti `say`.
    - [commission.ts:198](src/modules/teams/commission.ts:198) `tellReferrals`: 500 porjonto person proti `notify`.
    - [notifyDaily :148](src/modules/teams/commission.ts:148): user proti alada tx.
  - [:261](src/modules/teams/cycles.ts:261): touched team proti `teamMember.findMany` (N+1).
  - [runBenefitTick benefits.ts:140](src/modules/teams/benefits.ts:140): 200 porjonto team proti alada tx, sequential.
- Complexity: count **O(K × 10 RTT)** + notification **O(M) RTT** proti team event (M = member). Team lock-e investor-er team join/leave opekkha kore.
- Fix:
  - Partial index `listed_investments("cancellableUntil") WHERE "teamCountedAt" IS NULL AND "teamId" IS NOT NULL` (**permission**). **O(I) → O(log I + K)**.
  - Team dhore group: ek team-er shob due investment ek tx-e, `upsert`-er bodole `INSERT ... ON CONFLICT` batch.
  - Shob member notification: `sendToMany` (`createMany`, age thekei ache, [notifications/jobs.ts:18](src/modules/notifications/jobs.ts:18)) diye, **O(M) RTT → O(M/500) RTT**. `teamsMuted` ekbar batch-e.
  - Touched team-er member `findMany teamId IN` ekbar.

## 🟠 Medium

| # | Kothay | Problem | Fix |
|---|---|---|---|
| M1 | [chain/watcher.ts:238](src/modules/chain/watcher.ts:238), [:209](src/modules/chain/watcher.ts:209), [:171](src/modules/chain/watcher.ts:171) | Chain tick: wallet proti in/out scan **sequential RPC** (BSC-te scan proti 20 ta `eth_getLogs` chunk sequential + `safeBlock`), balance refresh wallet proti sequential, `checkSent` withdrawal proti sequential RPC. Tick time ≈ W × 2 × RPC. **Deposit credit-er dheri = tick time + interval** | Wallet ar network parallel `mapLimit` (3–4). `safeBlock` network proti ekbar. Getlogs-e onek address ek call-e (topic OR) |
| M2 | [chain/watcher.ts:84](src/modules/chain/watcher.ts:84) | Incoming transfer proti `platformLedgerEntry.findFirst({ type, reference })`. `reference`-e index **nai**, tai tx-er bhitore **puro platform_ledger scan, O(L)** | Index `platform_ledger(reference)` (**permission**) ba reserve top-up-e unique `chainKey` column |
| M3 | [chain/payout.ts:61](src/modules/chain/payout.ts:61) | `leavingCents`: protita `sent` withdrawal-e sequential `a.outcome` RPC. Admin GET (Segment 3 M3) ar payout check dutotei | Watcher `checkSent`-er result DB-te rakhbe (`chainOutcome`). Ei function shudhu DB SUM, **O(S × RPC) → O(1) query** |
| M4 | [notifications/email.ts:86](src/modules/notifications/email.ts:86) | Notification proti alada `updateMany` claim, 200 sequential RTT protি tick | Ek query: `UPDATE ... SET "emailedAt" = now() WHERE id IN (SELECT ... LIMIT 200 FOR UPDATE SKIP LOCKED) RETURNING *`. **O(N) → O(1) RTT** |
| M5 | [notifications/company.ts:132](src/modules/notifications/company.ts:132) | `sendPayoutSoon` **protি 30s** 3 diner window-er protita campaign-e `roundMoney` (3 query) chalay, jodio notification ekbar-i jay (dedupe) | Age dedupe check (`companyNotification` ache kina) batch-e, ba ghonta-y ekbar chalao. Round money batch (Segment 3 H1) |
| M6 | [teams/progress.ts:198](src/modules/teams/progress.ts:198) → [cycles.ts:294](src/modules/teams/cycles.ts:294) `boardRows` | Leaderboard GET: shob active team-er upor `ROW_NUMBER()` window, **protita request-e duibar** (list + amar team), cache nai. **O(T log T)** proti request | Tick-e (checkTopTen age thekei kore) board cache 15–30s, rank Map-e. Request **O(1)** |
| M7 | [jobs/settlement.ts:178](src/jobs/settlement.ts:178) | 9 ta job sequential ek loop-e, `running` flag process-local. **Leader lock nai**: onek instance hole protita instance shob job chalay, claim-er jonno double kaj ar lock contention | `pg_try_advisory_lock` diye ek instance-e scheduler, ba job proti alada loop/queue. Slow job (payout) alada interval-e |
| M8 | [teams/service.ts:225](src/modules/teams/service.ts:225) | `/api/teams/me`: open invite proti `teamCard` → leader `findFirst` (100 porjonto), N+1 | Leader `teamMember.findMany teamId IN, role leader` ekbar, Map |

## 🟡 Low

| # | Kothay | Problem |
|---|---|---|
| L1 | [staff/content.ts:219](src/modules/staff/content.ts:219) | `stuck_mailed:<id>` row `app_settings`-e jomte thake, kokhono muche na. Telegram [bot.ts:141](src/modules/telegram/bot.ts:141) `startsWith` (LIKE) diye app_settings scan kore, tai table boro hole slow. Alada table/TTL |
| L2 | [telegram/bot.ts:178](src/modules/telegram/bot.ts:178) | `.catch(() => undefined)` silent catch (aro [:220](src/modules/telegram/bot.ts:220), [:262](src/modules/telegram/bot.ts:262)). Chat proti send sequential (Telegram rate limit-e thik ache) |
| L3 | [notifications/company.ts:106](src/modules/notifications/company.ts:106) | Daily summary loop-e `products.find`, O(P²). Product proti `notifyCompany` sequential (dine ekbar) |
| L4 | [vestora/cleanup.ts:10](src/modules/vestora/cleanup.ts:10) | Hourly `deleteMany`: `vRegistration.createdAt`, `vLoginAttempt.updatedAt`-e index nai, tai seq scan (ghonta-y ekbar, choto) |
| L5 | [investor-wallet/cleanup.ts:12](src/modules/investor-wallet/cleanup.ts:12) | Protি 60s `releaseExpired`: per-row tx loop (Segment 2 M2) |
| L6 | [invest/settle.ts:43](src/modules/invest/settle.ts:43) | `settleDifference` investment proti 2 ta `FOR UPDATE` + ~6 query. Correction-e loop-e dakle N × 8 RTT (Segment 3 M6-er shathe) |
| L7 | [staff/requests.ts:446](src/modules/staff/requests.ts:446) | Lifecycle tick: pending request proti `findProduct`, N+1 (Segment 3 M8) |

---

## Big O (main gula)

| Kaj | Ekhon method | Ekhon | Recommended algorithm | Better |
|---|---|---|---|---|
| Payout tick | Per investment tx, campaign lock, completeCampaign protibar | O(N × 25 RTT), lock N bar | Campaign batch settle (`RETURNING`, `unnest`, `createMany`) | O(N/batch × ~15 RTT) |
| Commission pay | 100 (admin 200) × payOne ek tx-e | O(4N RTT) → timeout | User group + bulk UPDATE/createMany | O(1) RTT proti batch |
| Team count due | Index chara filter | O(I) scan protি 30s | Partial index | O(log I + K) |
| Team notification | Member proti notify | O(M) RTT | `createMany` (sendToMany) | O(M/500) RTT |
| Chain tick | Wallet proti sequential RPC | O(W × RPC) | mapLimit parallel, network proti blockNumber ekbar | O(W/c × RPC) |
| Deposit reserve check | `reference` index chara | O(L) | Index ba unique key | O(log L) |
| leavingCents | Per withdrawal RPC | O(S × RPC) | DB-te stored outcome | O(1) query |
| Email claim | Per row updateMany | O(N) RTT | `UPDATE ... RETURNING` batch | O(1) RTT |
| Leaderboard | Window function protita request | O(T log T) | Tick-e compute, cache | O(1) |
| ✅ `sendToMany`, `sendEarlyAccess`, `closing_soon` (`createMany` 500 batch), payout cursor (keyset), `countActive` (indexed subquery) | Batch | Bhalo | Rakho | – |

## N+1 analysis

**Asol N+1 (job path):**

| Job / endpoint | Query/RTT | Dhoron |
|---|---|---|
| runPayoutTick | N × ~25 RTT (tx proti) | Per row tx (H1) |
| runCommissionTick → payBatch | 100 × 4 RTT ek tx-e | Per row write (H2) |
| runTeamTick → countInvestment | K × ~10 RTT + member × notify | Per row tx + per member write (H3) |
| runBenefitTick | team × tx (200 porjonto) | Per team (H3) |
| notifyDaily | user × tx (500 porjonto) | Per user (H3) |
| chainTick | wallet × 2 × (1 + 20) RPC + balance + checkSent | Network N+1 (M1) |
| sendPendingEmails | 200 × claim | Per row (M4) |
| sendPayoutSoon | campaign × 3 protি 30s | Repeat work (M5) |
| GET /api/teams/me | 2 + invite × 1 | Per row (M8) |

**N+1 nai (thik ache):** `sendToMany`/`sendEarlyAccess` (`createMany` 500 batch), `notifyCompanyUpdate`, `countActive` (ek SQL), `boardRows` (ek SQL, kintu cache nai), payout due cursor (keyset), Tron `confirmedTransfers` (page 200, fetch timeout ache), BSC fetch timeout ache.

## Index note (sob schema change, **permission lagbe**)

- `listed_investments("cancellableUntil") WHERE "teamCountedAt" IS NULL AND "teamId" IS NOT NULL` (partial): team tick (H3)
- `platform_ledger(reference)`: deposit watcher (M2)
- (Low) `v_registrations(createdAt)`, `v_login_attempts(updatedAt)`: hourly cleanup
- (Segment 3 theke) `platform_ledger(type, at)`, `(companyId)`

## Fix priority

1. **H2**: commission livelock. Choto batch + bulk write. Shobcheye chhoto change. RTT beshi hole ekhon kaj-i hoy na.
2. **H1**: payout batch settle. Lock contention kombe, ar investor invest-er dheri-o kombe.
3. **H3**: team tick index + batch notification.
4. M7 (leader lock), M1, M2, M3
5. M4, M5, M6, M8
6. Low

## Verify (user chalabe)

- Fix-er age ar pore: `npm run perf:api` ar `npm run loadtest:api`, payout due thaka obosthay (onek investment ek shathe mature). Investor invest-er p95 dekho.
- Dev-e Prisma query log (`log: ['query']`) on kore tick proti query count dekho.
- Commission: dev data-y 300+ `due` commission rekhe tick chalao (`npm run e2e:api` ba scheduler), `held/paid` count ar timeout log dekho.
- Chain: `TRON_WATCH_INTERVAL_SEC` tick-er duration log (`chain watcher tick`) dekho.
