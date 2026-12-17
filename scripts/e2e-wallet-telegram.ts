/**
 * Dui wallet (deposit / payout), payout key page ar Telegram confirm-er check: asol route ar DB, nokol Telegram ar nokol BSC node. SHUDHU local database:
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5599/wallet_test npx tsx scripts/e2e-wallet-telegram.ts
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error('This check writes test data, so it only runs on a local DATABASE_URL.');
  process.exit(1);
}
Object.assign(process.env, {
  DIRECT_URL: url, REDIS_URL: '', NODE_ENV: 'test', CRYPTO_PROVIDER: 'chain', CRYPTO_NETWORK: 'testnet', TRON_NETWORK: '', BSC_NETWORK: '',
  TRON_USDT_CONTRACT: '', BSC_USDT_CONTRACT: '', TRON_PAYOUT_KEY_ENC: '', BSC_PAYOUT_KEY_ENC: '', WALLET_MASTER_KEY: 'a1'.repeat(32), TELEGRAM_BOT_TOKEN: 'fake',
});

type Json = any;

async function main() {
  const { prisma } = await import('../src/lib/prisma.js');
  const { createApp } = await import('../src/app.js');
  const { staffSession } = await import('./staff-session.js');
  const { sha256 } = await import('../src/modules/vestora/core/format.js');
  const { encryptSecret, newSecret, totpAt } = await import('../src/modules/staff/totp.js');
  const { telegramHooks } = await import('../src/modules/telegram/api.js');
  const { handleUpdate, setBotForTest, sweep } = await import('../src/modules/telegram/bot.js');
  const { bscAdapter, bscRpcHooks, bscUsdt } = await import('../src/modules/chain/bsc.js');
  const { chainTick } = await import('../src/modules/chain/watcher.js');
  const { createRequest, issueToken } = await import('../src/modules/chain/deposits.js');
  const { STAMP_KEY } = await import('../src/modules/chain/stamp.js');
  const log = (m: string) => console.log(`  ok  ${m}`);
  for (const t of ['treasury_transfers', 'treasury_wallets', 'app_settings', 'crypto_withdrawals', 'staff_users', 'wallet_transactions', 'unmatched_deposits', 'platform_ledger'] as const) await prisma.$executeRawUnsafe(`TRUNCATE "${t}" CASCADE`);

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  /* ---- nokol Telegram ar BSC ---- */
  let mid = 100;
  let telegramDown = false;
  const out: { method: string; body: Json }[] = [];
  telegramHooks.call = async (method, body) => {
    if (telegramDown) throw new Error('down');
    out.push({ method, body });
    return method === 'sendMessage' ? { message_id: ++mid } : true;
  };
  const drain = () => out.splice(0);
  const texts = () => drain().filter((x) => x.method === 'sendMessage').map((x) => x.body.text as string);

  const pad = (a: string) => `0x${a.slice(2).padStart(64, '0')}`;
  const hex = (n: bigint | number) => `0x${n.toString(16)}`;
  const TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  let gasError = false;
  const broadcast: string[] = [];
  let logs: Json[] = [];
  let head = 1_000;
  /** Payout wallet-e ekhon koto (chain-e) */
  const chainHas = { usdtCents: 1_000_000n, gas: 10n ** 17n, down: false };
  bscRpcHooks.call = async (method, params) => {
    const p = params as Json[];
    if (method === 'eth_estimateGas') { if (gasError) throw new Error('insufficient funds for gas'); return hex(60_000); }
    if (method === 'eth_sendRawTransaction') { broadcast.push(p[0]); return '0x'; }
    if (method === 'eth_getLogs') return logs.filter((l) => (!p[0].topics[1] || p[0].topics[1] === l.topics[1]) && (!p[0].topics[2] || p[0].topics[2] === l.topics[2]));
    if (method === 'eth_getBlockByNumber') return { timestamp: hex(Math.floor(Date.now() / 1000)) };
    if (method === 'eth_blockNumber') return hex((head += 10));
    if (method === 'eth_call' || method === 'eth_getBalance') {
      if (chainHas.down) throw new Error('node down');
      const mine = JSON.stringify(p).toLowerCase().includes(SITE.slice(2));
      return hex(!mine ? 0n : method === 'eth_call' ? chainHas.usdtCents * 10n ** 16n : chainHas.gas);
    }
    if (method === 'eth_getTransactionReceipt') return null;
    return hex(1);
  };

  /* ---- lok ---- */
  const secret = newSecret();
  const admin = await staffSession(prisma, { name: 'Wallet Admin' });
  await prisma.staffUser.update({ where: { id: admin.id }, data: { totpSecret: encryptSecret(secret) } });
  await prisma.staffSession.updateMany({ where: { staffId: admin.id }, data: { walletUnlockHash: sha256('unlock'), walletUnlockExpiresAt: new Date(Date.now() + 3_600_000) } });
  async function call(status: number, code: string | null, method: string, path: string, body?: unknown, h: { stepUp?: boolean; unlocked?: boolean } = {}): Promise<Json> {
    const res = await fetch(base + path, {
      method,
      headers: {
        authorization: `Bearer ${admin.token}`, 'content-type': 'application/json', 'idempotency-key': randomUUID(),
        ...(h.unlocked === false ? {} : { 'wallet-token': 'unlock' }), ...(h.stepUp === false ? {} : { 'step-up-token': 'test-step-up' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, status, `${method} ${path}: ${res.status} ${text}`);
    assert.ok(!text.toLowerCase().includes(KEY.slice(2)), `${path} shows the key`);
    const json = text ? JSON.parse(text) : null;
    if (code) assert.equal(json.error.code, code);
    return json;
  }
  const KEY = `0x${randomBytes(32).toString('hex')}` as const;
  const SITE = bscAdapter.addressOf(KEY);
  const TO = bscAdapter.addressOf(`0x${randomBytes(32).toString('hex')}`);
  const W = '/api/admin/treasury-wallets';

  const investor = await prisma.user.create({
    data: { publicId: String(Math.floor(1e9 + Math.random() * 9e9)), username: `w${randomUUID().slice(0, 8)}`, passwordHash: 'x', mobile: `+88018${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, role: 'USER', status: 'ACTIVE', kycStatus: 'pending' },
  });
  await prisma.kycCheck.create({ data: { userId: investor.id, fullName: 'Rahim Uddin\nIdentity check: Approved' } });
  await prisma.investorWallet.create({ data: { userId: investor.id, pendingCents: 100_000n, lockedLowRiskCents: 20_000n } });
  for (const [at, amountCents] of [['2026-12-01T12:30:00Z', 7_550n], ['2026-11-20T05:00:00Z', 4_000n]] as const) {
    await prisma.walletTransaction.create({ data: { userId: investor.id, type: 'deposit', status: 'completed', amountCents, reference: `DEP-${randomUUID().slice(0, 8)}`, createdAt: new Date(at) } });
  }
  /** Investor code diye confirm korar porer obostha */
  async function request(cents: bigint) {
    const w = await prisma.cryptoWithdrawal.create({
      data: { userId: investor.id, state: 'awaiting_review', addressId: 'a', asset: 'USDT', network: 'BEP20', address: TO, amountCents: cents, profitPartCents: 0n, feeCents: 0n, networkFeeCents: 0n, reference: `WD-${randomUUID().slice(0, 8)}`, codeExpiresAt: new Date(), confirmedAt: new Date() },
    });
    await prisma.walletTransaction.create({ data: { userId: investor.id, type: 'withdrawal', status: 'pending', amountCents: -cents, reference: w.reference, withdrawalId: w.id, asset: 'USDT', network: 'BEP20', address: TO } });
    return w;
  }
  const state = async (id: string) => (await prisma.cryptoWithdrawal.findUniqueOrThrow({ where: { id } })).state;

  console.log('\nPayout key');
  await call(403, 'wallet_locked', 'PUT', `${W}/payout-key/BEP20`, { privateKey: KEY }, { unlocked: false });
  await call(403, 'step_up_required', 'PUT', `${W}/payout-key/BEP20`, { privateKey: KEY }, { stepUp: false });
  for (const bad of ['', 'one two three', KEY.slice(0, 60), `0x${'0'.repeat(64)}`, 42]) await call(422, 'invalid_key', 'PUT', `${W}/payout-key/BEP20`, { privateKey: bad });
  await call(422, 'validation_failed', 'PUT', `${W}/payout-key/ERC20`, { privateKey: KEY });
  assert.equal(await prisma.appSetting.count({ where: { key: { startsWith: 'payout_key' } } }), 0);
  log('needs the unlocked page and the 2-step code; not a key = refused, nothing saved');

  const saved = await call(200, null, 'PUT', `${W}/payout-key/BEP20`, { privateKey: ` ${KEY.slice(2).toUpperCase()} ` });
  assert.deepEqual([saved.address, saved.keyLoaded, saved.onPage, saved.source, saved.addedBy], [SITE, true, true, 'dashboard', 'Wallet Admin']);
  const page = await call(200, null, 'GET', W);
  assert.equal(page.payout.find((p: Json) => p.network === 'BEP20').address, SITE);
  assert.equal(page.wallets.filter((w: Json) => w.address === SITE && w.kind === 'payout' && w.status === 'active' && !w.depositsOn).length, 1);
  log('saved: only the address comes back, and it is the payout wallet now');

  const everything = JSON.stringify([await prisma.appSetting.findMany(), await prisma.auditLog.findMany({ where: { actorId: admin.id } }), await prisma.treasuryWallet.findMany()], (_k, v) => (typeof v === 'bigint' ? String(v) : v));
  assert.ok(!everything.toLowerCase().includes(KEY.slice(2)));
  assert.match(everything, /pk1:/);
  log('the database and audit log hold only the encrypted key');

  await call(200, null, 'PUT', `${W}/payout-key/BEP20`, { privateKey: KEY });
  assert.equal(await prisma.treasuryWallet.count(), 1);
  log('saving the same key again adds no second wallet');

  const row = await prisma.appSetting.findUniqueOrThrow({ where: { key: 'payout_key:BEP20' } });
  await prisma.appSetting.update({ where: { key: row.key }, data: { value: JSON.stringify({ ...JSON.parse(row.value), chain: 'mainnet' }) } });
  assert.equal((await call(200, null, 'GET', W)).payout.find((p: Json) => p.network === 'BEP20').keyLoaded, false);
  await prisma.appSetting.update({ where: { key: row.key }, data: { value: row.value } });
  log('a key saved for the other chain is not used');

  console.log('\nConnect Telegram');
  setBotForTest(null);
  await call(409, 'telegram_off', 'POST', `${W}/telegram/link`);
  setBotForTest('my_bot');
  await call(403, 'step_up_required', 'POST', `${W}/telegram/link`, undefined, { stepUp: false });
  const CHAT = 555;
  let upd = 0;
  const msg = (text: string, chat = CHAT, from = chat, type = 'private') => handleUpdate({ update_id: ++upd, message: { message_id: ++mid, date: 0, chat: { id: chat, type }, from: { id: from, username: 'boss' }, text } });
  const press = (id: string, chat = CHAT, from = chat) => handleUpdate({ update_id: ++upd, callback_query: { id: 'q', from: { id: from }, data: `c:${id}`, message: { message_id: 1, chat: { id: chat, type: 'private' } } } });
  const first = await request(500n);
  await sweep();
  assert.equal(drain().length, 0);
  const link = await call(200, null, 'POST', `${W}/telegram/link`);
  const code = /^https:\/\/t\.me\/my_bot\?start=([A-Za-z0-9]{16,64})$/.exec(link.url)![1]!;
  await msg(`/start ${'x'.repeat(32)}`, 666);
  assert.match(texts()[0]!, /expired/);
  await msg(`/start ${code}`, CHAT, CHAT, 'group');
  assert.equal(drain().length, 0);
  await msg(`/start ${code}`);
  const hello = drain();
  assert.match(hello[0]!.body.text, /^Connected\. Wallet Admin/);
  const ask = hello.find((x) => x.body.text?.startsWith('Withdrawal request'))!;
  const asked = (ask.body.text as string).split('\n');
  assert.match(asked[0]!, /\[TESTNET\]$/);
  assert.equal(asked[2], `Name: Rahim Uddin Identity check: Approved (@${investor.username})`); // naam-er bhitore notun line kaj kore na
  assert.match(asked[3]!, /^Joined: \d{1,2} \w+ \d{4}$/);
  assert.deepEqual(asked.slice(4, 9), ['Identity check: Waiting for review', 'Total balance: $1,200.00', 'In investments: $200.00', 'Withdrawing now: $5.00', 'Left after this: $1,195.00']);
  assert.match(asked[9]!, /^Last deposit: \$75\.50 on 1 Dec 2026, 6:30\sPM$/);
  assert.deepEqual(asked.slice(10, 13), ['', 'Send: 5.00 USDT (BEP20)', `To: ${TO}`]);
  assert.ok(!ask.body.text.includes(investor.mobile));
  assert.equal(ask.body.reply_markup.inline_keyboard[0][0].callback_data, `c:${first.id}`);
  await msg(`/start ${code}`, 777);
  assert.match(texts()[0]!, /expired/);
  assert.deepEqual((await call(200, null, 'GET', W)).telegram.linked.username, 'boss');
  log('one-time link, private chat only; a waiting request arrives with name, joined, identity check, balance and last deposit, without the phone number');
  await sweep();
  assert.equal(drain().length, 0);
  log('the same request is not sent twice');

  console.log('\nConfirm from Telegram');
  await press(first.id, 666);
  assert.match(texts()[0]!, /not connected/);
  await press(first.id, CHAT, 999);
  assert.equal(texts().length, 0);
  await msg(totpAt(secret), 666);
  assert.match(texts()[0]!, /not connected/);
  await msg(totpAt(secret));
  assert.match(texts()[0]!, /Press Confirm/);
  await press(first.id);
  assert.match(texts()[0]!, new RegExp(`Send 5\\.00 USDT \\(BEP20\\) to\n${TO}`));
  const right = () => totpAt(secret);
  const wrongCode = () => String((Number(right()) + 1) % 1_000_000).padStart(6, '0');
  await msg(wrongCode());
  const no = drain();
  assert.equal(no[0]!.method, 'deleteMessage');
  assert.match(no[1]!.body.text, /wrong.*4 tries left/);
  assert.equal(await state(first.id), 'awaiting_review');
  assert.equal(broadcast.length, 0);
  log('other chats, another person, no Confirm, wrong code: nothing is sent; the code message is deleted');

  const used = right();
  await msg(used);
  const yes = texts();
  assert.match(yes[0]!, /^Confirmed/);
  assert.match(yes[1]!, /^Sent: WD-.*\n5\.00 USDT \(BEP20\)\nhttps:\/\/testnet\.bscscan\.com\/tx\/0x/);
  assert.equal(broadcast.length, 1);
  assert.equal(await state(first.id), 'sent');
  const sent = await prisma.cryptoWithdrawal.findUniqueOrThrow({ where: { id: first.id } });
  assert.deepEqual([sent.decidedById, sent.fromAddress], [admin.id, SITE]);
  assert.equal(await prisma.auditLog.count({ where: { action: 'withdrawal.approve', entityId: first.id, device: 'Telegram' } }), 1);
  log('right code: signed with the saved key, sent once, in the audit log as Telegram');

  await press(first.id);
  assert.match(texts()[0]!, /not waiting any more/);
  logs = [{ address: bscUsdt(), topics: [TOPIC, pad(SITE), pad(TO)], data: hex(5n * 10n ** 18n), transactionHash: sent.txHash, blockNumber: hex(900) }];
  await chainTick();
  await sweep();
  assert.equal(await state(first.id), 'completed');
  assert.match(texts()[0]!, /^Completed/);
  assert.equal(await prisma.appSetting.count({ where: { key: { startsWith: 'telegram_wd:' } } }), 0);
  assert.equal((await prisma.investorWallet.findUniqueOrThrow({ where: { userId: investor.id } })).pendingCents, 99_500n);
  log('old button does nothing; the chain completes it and Telegram says so');

  console.log('\nTwo places at once, no gas, used code');
  const second = await request(700n);
  await sweep();
  await press(second.id);
  drain();
  await msg(used);
  assert.match(texts()[0]!, /already used/);
  assert.equal(await state(second.id), 'awaiting_review');
  // Porer code: ghori-r 30 second-er jonno na theme, agami step-er code (verifyTotp +1 ney)
  const next = totpAt(secret, Date.now() + 30_000);
  const [, web] = await Promise.all([msg(next), fetch(`${base}/api/admin/withdrawals/${second.id}/approve`, { method: 'POST', headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'step-up-token': 'test-step-up' }, body: '{}' })]);
  assert.ok([200, 409].includes(web.status));
  assert.equal(broadcast.length, 2);
  assert.equal(await state(second.id), 'sent');
  drain();
  log('a code works once; Telegram and dashboard together still send once');

  const third = await request(900n);
  await sweep();
  drain();
  gasError = true;
  await call(200, null, 'POST', `/api/admin/withdrawals/${third.id}/approve`, {});
  await sweep();
  assert.equal(await state(third.id), 'approved');
  assert.match(texts()[0]!, /^Not sent: .*\n.*insufficient funds for gas/);
  gasError = false;
  const again = await call(200, null, 'POST', `${W}/withdrawals/${third.id}/auto-send`, {});
  assert.equal(again.sent, true);
  await sweep();
  assert.match(texts()[0]!, /^Sent/);
  log('no gas: nothing leaves, Telegram gives the reason, "Send again" works after');

  console.log('\nBefore Confirm: can the payout wallet pay it?');
  const low = await request(2_500n);
  await sweep();
  drain();
  const approveUrl = `/api/admin/withdrawals/${low.id}/approve`;
  const sentSoFar = broadcast.length;
  // second + third pathano, ekhono paka na: $16.00 dhora ache
  chainHas.usdtCents = 2_000n;
  const short = await call(409, 'payout_short', 'POST', approveUrl, {});
  assert.match(short.error.message, /holds \$20\.00 \(\$16\.00 of it is already promised.*needs \$25\.00\. Add \$21\.00 USDT/);
  await press(low.id);
  assert.match(texts()[0]!, /^Can't send WD-.*still waiting\.\n.*Add \$21\.00 USDT/);
  await msg(totpAt(secret));
  assert.match(texts()[0]!, /Press Confirm/);
  const batch = await call(200, null, 'POST', '/api/admin/withdrawals/approve-batch', { ids: [low.id] });
  assert.equal(batch.results[0].code, 'payout_short');
  chainHas.usdtCents = 1_000_000n;
  chainHas.gas = 1n;
  await call(409, 'payout_low_gas', 'POST', approveUrl, {});
  chainHas.gas = 10n ** 17n;
  chainHas.down = true;
  await call(503, 'chain_unavailable', 'POST', approveUrl, {});
  chainHas.down = false;
  assert.equal(await state(low.id), 'awaiting_review');
  assert.equal(broadcast.length, sentSoFar);
  log('low USDT, low BNB, node down: dashboard, batch and Telegram all refuse, the request keeps waiting, nothing is sent');

  await prisma.investorWallet.update({ where: { userId: investor.id }, data: { pendingCents: { increment: 600_000n } } });
  const big = await request(600_000n);
  await call(409, 'payout_over_limit', 'POST', `/api/admin/withdrawals/${big.id}/approve`, {});
  assert.equal(await state(big.id), 'awaiting_review');
  const hand = await call(200, null, 'POST', `/api/admin/withdrawals/${big.id}/approve`, { byHand: true });
  assert.equal(hand.send ?? null, null);
  assert.equal(await state(big.id), 'approved');
  assert.equal(broadcast.length, sentSoFar);
  log('over the limit: refused, and "by hand" approves it without sending');

  const before0 = await prisma.investorWallet.findUniqueOrThrow({ where: { userId: investor.id } });
  await call(403, 'step_up_required', 'POST', `/api/admin/withdrawals/${big.id}/return`, { reason: 'Please ask again' }, { stepUp: false });
  await call(422, null, 'POST', `/api/admin/withdrawals/${big.id}/return`, {});
  await call(409, 'cannot_return', 'POST', `/api/admin/withdrawals/${second.id}/return`, { reason: 'x' });
  const returns = await Promise.all([1, 2].map(() => fetch(`${base}/api/admin/withdrawals/${big.id}/return`, { method: 'POST', headers: { authorization: `Bearer ${admin.token}`, 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'step-up-token': 'test-step-up' }, body: JSON.stringify({ reason: 'Please ask again' }) })));
  assert.deepEqual(returns.map((r) => r.status).sort(), [200, 409]);
  const after0 = await prisma.investorWallet.findUniqueOrThrow({ where: { userId: investor.id } });
  assert.deepEqual([after0.availableCents - before0.availableCents, before0.pendingCents - after0.pendingCents], [600_000n, 600_000n]);
  assert.equal((await call(200, null, 'POST', `${W}/withdrawals/${big.id}/auto-send`, {})).sent, false);
  assert.equal(broadcast.length, sentSoFar);
  log('a stuck one goes back to the investor once, and can never be sent after; a sent one cannot be returned');
  await sweep();
  drain();

  console.log('\nDeposit wallets');
  const address = () => bscAdapter.addressOf(`0x${randomBytes(32).toString('hex')}`);
  const bulk = (status: number, code: string | null, addresses: string[], h = {}) => call(status, code, 'POST', `${W}/wallets/bulk`, { network: 'BEP20', addresses }, h);
  const deposits = () => prisma.treasuryWallet.count({ where: { kind: 'hot' } });
  const [a1, a2] = [address(), address()];
  await bulk(403, 'step_up_required', [a1], { stepUp: false });
  for (const [list, why] of [
    [[a1, '0x123'], /^Line 2: Enter a BEP-20 address/], [[a1, a2, a1.toUpperCase().replace('0X', '0x')], /^Line 3: the same address is on line 1/],
    [[a1, SITE], /^Line 2: That's the payout wallet/], [[bscUsdt(), a1], /^Line 1: That's the USDT contract/],
  ] as const) assert.match((await bulk(422, 'invalid_address', [...list])).error.message, why);
  assert.equal(await deposits(), 0);
  const twenty = [a1, a2, ...Array.from({ length: 18 }, address)];
  const added = (await bulk(201, null, twenty)).added;
  assert.deepEqual([added.length, added[0].label, added[19].label], [20, 'Deposit 1', 'Deposit 20']);
  assert.match((await bulk(422, 'invalid_address', [address(), a2])).error.message, /^Line 2: this address is already here, as "Deposit 2"/);
  await bulk(409, 'too_many_wallets', Array.from({ length: 31 }, address));
  assert.equal(await deposits(), 20);
  log('20 at once; one bad line (typo, repeat, payout wallet, USDT contract, already here) names the line and saves nothing; limit 50');

  await prisma.networkSetting.upsert({
    where: { asset_network: { asset: 'USDT', network: 'BEP20' } },
    create: { asset: 'USDT', network: 'BEP20', depositsOpen: true, withdrawalsOpen: true, minDepositCents: 100n, networkFeeCents: 0n, typicalMinutes: 5, sortOrder: 1 },
    update: { depositsOpen: true, withdrawalsOpen: true, minDepositCents: 100n },
  });
  const ask1 = (cents: bigint) => createRequest(investor.id, 'approved', 'BEP20', cents, issueToken(investor, 'BEP20').token, randomBytes(32).toString('hex'));
  const offered = new Set<string>();
  for (let i = 0; i < 40; i++) offered.add((await ask1(1_000n)).address);
  assert.ok(!offered.has(SITE) && offered.size > 5 && [...offered].every((x) => twenty.includes(x)));
  log('investors are shown deposit wallets only, never the payout wallet');

  let block = 910;
  const transfer = (from: string, to: string, cents: bigint) => {
    const transactionHash = `0x${randomBytes(32).toString('hex')}`;
    logs.push({ address: bscUsdt(), topics: [TOPIC, pad(from), pad(to)], data: hex(cents * 10n ** 16n), transactionHash, blockNumber: hex(++block) });
    return transactionHash;
  };
  let clock = Date.now();
  const tick = () => chainTick((clock += 3 * 60_000));
  const running = await ask1(4_321n);
  const pausedWallet = await prisma.treasuryWallet.findUniqueOrThrow({ where: { address: running.address } });
  const paused = await call(200, null, 'POST', `${W}/wallets/${pausedWallet.id}/deposits`, { on: false });
  assert.equal(paused.depositsOn, false);
  const had = (await prisma.investorWallet.findUniqueOrThrow({ where: { userId: investor.id } })).availableCents;
  const depositTx = transfer(TO, running.address, 4_321n);
  await tick();
  assert.equal((await prisma.investorWallet.findUniqueOrThrow({ where: { userId: investor.id } })).availableCents - had, 4_321n);
  for (let i = 0; i < 40; i++) assert.notEqual((await ask1(1_100n)).address, running.address);
  log('paused: the deposit already running is still credited, and nobody new gets that address');

  await prisma.treasuryWallet.updateMany({ where: { kind: 'hot' }, data: { depositsOn: false } });
  await assert.rejects(ask1(1_000n));
  assert.ok((await call(200, null, 'GET', W)).alerts.some((x: Json) => x.code === 'no_deposit_wallet' && /Every BEP20 deposit wallet is paused/.test(x.message)));
  await prisma.treasuryWallet.updateMany({ where: { kind: 'hot' }, data: { depositsOn: true } });
  log('all paused: deposits close and the Wallet page says so');

  const site = await prisma.treasuryWallet.findUniqueOrThrow({ where: { address: SITE } });
  await call(409, 'wallet_in_use', 'DELETE', `${W}/wallets/${site.id}`);
  await call(409, 'wallet_in_use', 'DELETE', `${W}/wallets/${pausedWallet.id}`);
  const extra = (await bulk(201, null, [address()])).added[0];
  assert.equal((await call(200, null, 'GET', W)).wallets.find((x: Json) => x.id === extra.id).canRemove, true);
  await call(403, 'step_up_required', 'DELETE', `${W}/wallets/${extra.id}`, undefined, { stepUp: false });
  await call(204, null, 'DELETE', `${W}/wallets/${extra.id}`);
  assert.equal(await deposits(), 20);
  log('only a wallet that was never used can be removed');

  console.log('\nMoney into the payout wallet, and the Overview');
  const topUp = transfer(TO, SITE, 50_000n);
  transfer(running.address, SITE, 4_000n);
  transfer(TO, SITE, 0n);
  await tick();
  await tick();
  const booked = await prisma.platformLedgerEntry.findMany({ where: { type: 'reserve_top_up' } });
  assert.deepEqual(booked.map((b) => [b.amountCents, b.fromAccount, b.toAccount]), [[50_000n, 'outside', 'reserve_fund']]);
  assert.equal(await prisma.unmatchedDeposit.count(), 0);
  assert.ok(booked[0]!.reference!.includes(topUp.slice(2)));
  log('sent by the admin: booked once by itself; moved from a deposit wallet: not booked as new money');

  const flow = await call(200, null, 'GET', '/api/admin/overview/wallets');
  const done = await prisma.cryptoWithdrawal.findMany({ where: { state: { in: ['approved', 'sent', 'completed'] } } });
  const total = Number(done.reduce((n, w) => n + w.amountCents, 0n));
  assert.deepEqual([flow.payout.heldCents, flow.payout.addedCents, flow.payout.movedInCents, flow.payout.otherInCents], [1_000_000, 50_000, 4_000, 0]);
  assert.deepEqual([flow.payout.confirmedCents, flow.payout.confirmedCount, flow.payout.waitingCents, flow.payout.waitingCount], [total, done.length, 2_500, 1]);
  assert.equal(flow.payout.leftCents, 1_000_000 - flow.payout.leavingCents - 2_500);
  assert.deepEqual([flow.deposits.totalCents, flow.deposits.todayCents, flow.deposits.movedOutCents, flow.deposits.wallets.length], [7_550 + 4_000 + 4_321, 4_321, 4_000, 20]);
  assert.deepEqual([flow.recentDeposits[0].cents, flow.recentDeposits[0].txHash, flow.recentDeposits[0].wallet], [4_321, depositTx, pausedWallet.label]);
  const firstPaid = flow.recentPayouts.find((x: Json) => x.id === first.id);
  assert.deepEqual([firstPaid.cents, firstPaid.confirmedBy, firstPaid.via, firstPaid.state], [500, 'Wallet Admin', 'telegram', 'completed']);
  assert.equal(flow.recentPayouts.find((x: Json) => x.id === third.id).via, 'dashboard');
  assert.deepEqual([flow.investorCount, flow.investors[0].depositedCents, flow.investors[0].withdrawnCents], [1, 15_871, total]);
  log('Overview: balance, added, moved, confirmed, waiting, left; who gave, who got, from Telegram or dashboard');

  console.log('\nTelegram down, too many wrong codes');
  const fourth = await request(1_000n);
  telegramDown = true;
  await sweep();
  assert.equal(await prisma.appSetting.count({ where: { key: `telegram_wd:${fourth.id}` } }), 0);
  telegramDown = false;
  await sweep();
  assert.equal(texts().length, 1);
  log('not delivered: tried again, nothing lost');
  await press(fourth.id);
  for (let i = 0; i < 5; i++) await msg(wrongCode());
  assert.match(texts().at(-1)!, /disconnected/);
  assert.equal(await state(fourth.id), 'awaiting_review');
  assert.equal((await call(200, null, 'GET', W)).telegram.linked, null);
  log('five wrong codes disconnect the chat');

  console.log('\nWrong network, remove key');
  await prisma.appSetting.update({ where: { key: STAMP_KEY }, data: { value: 'mainnet/mainnet' } });
  const before = broadcast.length;
  const blocked = await call(409, 'wrong_chain', 'POST', `/api/admin/withdrawals/${fourth.id}/approve`, {});
  assert.match(blocked.error.message, /holds money from mainnet\/mainnet/);
  assert.equal(broadcast.length, before);
  await call(409, 'wrong_chain', 'PUT', `${W}/payout-key/BEP20`, { privateKey: KEY });
  assert.ok((await call(200, null, 'GET', W)).alerts.some((x: Json) => x.code === 'wrong_chain'));
  await prisma.appSetting.delete({ where: { key: STAMP_KEY } });
  log('a server on another network sends nothing');
  await call(403, 'step_up_required', 'DELETE', `${W}/payout-key/BEP20`, undefined, { stepUp: false });
  assert.equal((await call(200, null, 'DELETE', `${W}/payout-key/BEP20`)).keyLoaded, false);
  await call(404, 'not_found', 'DELETE', `${W}/payout-key/BEP20`);
  await call(409, 'payout_not_ready', 'POST', `/api/admin/withdrawals/${fourth.id}/approve`, {});
  assert.equal(await state(fourth.id), 'awaiting_review');
  log('key removed: Confirm is refused and the request keeps waiting');

  const KEY2 = `0x${randomBytes(32).toString('hex')}` as const;
  const depositKey = `0x${randomBytes(32).toString('hex')}` as const;
  await bulk(201, null, [bscAdapter.addressOf(depositKey)]);
  await call(409, 'wallet_not_usable', 'PUT', `${W}/payout-key/BEP20`, { privateKey: depositKey });
  await call(200, null, 'PUT', `${W}/payout-key/BEP20`, { privateKey: KEY2 });
  assert.deepEqual((await prisma.treasuryWallet.findMany({ where: { kind: 'payout', status: 'active' } })).map((x) => x.address), [bscAdapter.addressOf(KEY2)]);
  await call(200, null, 'PUT', `${W}/payout-key/BEP20`, { privateKey: KEY });
  assert.deepEqual((await prisma.treasuryWallet.findMany({ where: { kind: 'payout', status: 'active' } })).map((x) => x.address), [SITE]);
  log('a deposit wallet cannot be the payout wallet; a new key replaces the old one, one active per network');

  server.close();
  await prisma.$disconnect();
  console.log('\nAll wallet key and Telegram checks passed.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
