import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTronChecksum, tronAddress } from '../investor-wallet/chain';
import { TRON, tronAdapter, tronAddressOfKey, usdtTransfersFromLogs } from '../tron/client';
import { bscAdapter, bscRpcHooks, bscUsdt, transfersFromLogs, BSC } from './bsc';
import { centsToUnits, coinOf, unitsToCents, unitsToExactCents } from './index';
import { decryptPayoutKey, encryptPayoutKey } from './keys';
import { checkToken, cleanRefCode, HEX64, issueToken, judge, newRefCode, pickWallet, proofOf, REUSE_GAP_MS } from './deposits';
import { centsToCoin, type ChainTransfer } from './types';
import { pickReserveTransfer } from './reserve';

const KEY = '0x0000000000000000000000000000000000000000000000000000000000000001' as const;
const MASTER = 'a'.repeat(64);

test('units: Tron 6 decimals, BSC 18', () => {
  assert.equal(centsToUnits(tronAdapter, 10037n), 100_370_000n);
  assert.equal(unitsToExactCents(tronAdapter, 100_371_234n), null);
  assert.equal(unitsToCents(tronAdapter, 100_371_234n), 10037n);
  assert.equal(centsToUnits(bscAdapter, 10000n), 100n * 10n ** 18n);
  assert.equal(unitsToExactCents(bscAdapter, 100n * 10n ** 18n + 1n), null);
  assert.equal(coinOf(bscAdapter, 95n * 10n ** 18n), '95.000000');
  assert.equal(centsToCoin(10000n), '100.00');
});

test('built-in USDT contracts look right', () => {
  assert.ok(isTronChecksum(TRON.mainnet.usdt));
  assert.ok(isTronChecksum(TRON.nile.usdt));
  assert.ok(bscAdapter.isAddress(BSC.mainnet.usdt));
});

test('TXID formats per network', () => {
  const hex = 'A'.repeat(64);
  assert.equal(tronAdapter.normalizeTx(hex), 'a'.repeat(64));
  assert.equal(tronAdapter.normalizeTx(`0x${hex}`), 'a'.repeat(64));
  assert.equal(bscAdapter.normalizeTx(hex), `0x${'a'.repeat(64)}`);
  assert.equal(tronAdapter.normalizeTx('abc'), null);
  assert.equal(bscAdapter.normalizeTx('0x123'), null);
});

test('payout key: encrypted, tied to its network, opens only with the master key', () => {
  const enc = encryptPayoutKey('BEP20', KEY, MASTER);
  assert.ok(enc.startsWith('pk1:'));
  assert.ok(!enc.includes(KEY.slice(2)));
  assert.equal(decryptPayoutKey('BEP20', enc, MASTER), KEY);
  assert.throws(() => decryptPayoutKey('TRC20', enc, MASTER));
  const scoped = encryptPayoutKey('BEP20', KEY, MASTER, 'testnet');
  assert.equal(decryptPayoutKey('BEP20', scoped, MASTER, 'testnet'), KEY);
  for (const other of ['mainnet', '']) assert.throws(() => decryptPayoutKey('BEP20', scoped, MASTER, other));
  assert.throws(() => decryptPayoutKey('BEP20', enc, 'b'.repeat(64)));
  assert.throws(() => encryptPayoutKey('BEP20', 'nope', MASTER));
});

test('a key gives the same 20 bytes on both chains', () => {
  // Private key 1 -> 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf
  assert.equal(bscAdapter.addressOf(KEY), '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');
  const t = tronAddressOfKey(KEY);
  assert.ok(isTronChecksum(t));
});

test('deposit token: only for its investor (id, role, phone) and network, and not after it runs out', () => {
  const now = Date.now();
  const me = { id: 'user-1', role: 'USER', mobile: '+8801711111111' };
  const { token } = issueToken(me, 'TRC20', now);
  assert.doesNotThrow(() => checkToken(token, me, 'TRC20', now));
  assert.throws(() => checkToken(token, { ...me, id: 'user-2' }, 'TRC20', now), /expired/);
  assert.throws(() => checkToken(token, { ...me, role: 'ADMIN' }, 'TRC20', now), /expired/);
  assert.throws(() => checkToken(token, { ...me, mobile: '+8801722222222' }, 'TRC20', now), /expired/);
  assert.throws(() => checkToken(token, me, 'BEP20', now), /expired/);
  assert.throws(() => checkToken(token, me, 'TRC20', now + 31 * 60_000), /expired/);
  // Submit-e meyad dekhi na, kintu user tobu-o milte hobe
  assert.doesNotThrow(() => checkToken(token, me, 'TRC20', now + 31 * 60_000, true));
  assert.throws(() => checkToken(token, { ...me, id: 'user-2' }, 'TRC20', now + 31 * 60_000, true), /expired/);
  assert.throws(() => checkToken(`${token.slice(0, -2)}xx`, me, 'TRC20', now), /expired/);
  // Phone token-e khola thake na
  assert.ok(!Buffer.from(token.slice(3).split('.')[0]!, 'base64url').toString().includes('8801711111111'));
});

test('reference code: 8-12 characters from the clear alphabet, and cleaned when typed', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 500; i++) {
    const code = newRefCode();
    assert.match(code, /^[0-9A-HJ-NP-Za-km-np-z]{8,12}$/);
    seen.add(code);
  }
  assert.ok(seen.size > 495);
  assert.equal(cleanRefCode(' 482U 1j3A-62 '), '482U1j3A62');
  assert.equal(cleanRefCode('482U'), null);
  assert.equal(cleanRefCode('482U1j3A62!!'), null);
});

test('browser proof: SHA-256 of the secret, 64 hex', () => {
  const secret = 'a'.repeat(64);
  assert.match(proofOf(secret), HEX64);
  assert.notEqual(proofOf(secret), proofOf('b'.repeat(64)));
});

test('address pick: a free address first, else the least busy one, never refuses', () => {
  const ws = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const first = () => 0;
  assert.equal(pickWallet(ws, new Map([['a', 1]]), new Map([['a', 1]]), first).id, 'b');
  const allBusy = new Map([['a', 2], ['b', 1], ['c', 3]]);
  assert.equal(pickWallet(ws, allBusy, new Map([['a', 2], ['b', 1], ['c', 3]]), first).id, 'b');
  // Shudhu sodyo-shesh (khola na) gulo: khola 0, tai jekono
  assert.ok(['a', 'b', 'c'].includes(pickWallet(ws, allBusy, new Map(), first).id));
  assert.equal(REUSE_GAP_MS, 20 * 60_000);
});

test('Tron logs: only our USDT contract Transfer counts', () => {
  const usdtHex = '41' + Buffer.alloc(20, 7).toString('hex');
  const at = new Date();
  const logs = [
    { address: usdtHex, topics: ['ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0'.repeat(24) + '11'.repeat(20), '0'.repeat(24) + '22'.repeat(20)], data: (100_000_000).toString(16).padStart(64, '0') },
    { address: '41' + Buffer.alloc(20, 9).toString('hex'), topics: ['ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0'.repeat(64), '0'.repeat(64)], data: '01' },
  ];
  const contract = tronAddress(Buffer.from(usdtHex.slice(-40), 'hex'));
  const list = usdtTransfersFromLogs('tx', logs, at, contract);
  assert.equal(list.length, 1);
  assert.equal(list[0]!.units, 100_000_000n);
  assert.ok(isTronChecksum(list[0]!.to));
});

test('BSC logs: our USDT only, removed logs skipped', async () => {
  const usdt = bscUsdt().toLowerCase();
  const base = {
    topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', `0x${'0'.repeat(24)}${'11'.repeat(20)}`, `0x${'0'.repeat(24)}${'22'.repeat(20)}`],
    data: `0x${(100n * 10n ** 18n).toString(16)}`,
    transactionHash: `0x${'AB'.repeat(32)}`,
    blockNumber: '0x10',
    blockTimestamp: '0x6560f000',
  };
  const list = await transfersFromLogs([
    { ...base, address: usdt },
    { ...base, address: usdt, removed: true },
    { ...base, address: '0x' + '99'.repeat(20) },
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0]!.to, `0x${'22'.repeat(20)}`);
  assert.equal(list[0]!.units, 100n * 10n ** 18n);
  assert.equal(list[0]!.txHash, `0x${'ab'.repeat(32)}`);
});

test('BSC lookup: pending until confirmed, then the transfers', async () => {
  const usdt = bscUsdt().toLowerCase();
  let latest = 0x10n;
  bscRpcHooks.call = async (method) => {
    if (method === 'eth_getTransactionReceipt') {
      return {
        status: '0x1',
        blockNumber: '0x10',
        logs: [{ address: usdt, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', `0x${'0'.repeat(64)}`, `0x${'0'.repeat(24)}${'22'.repeat(20)}`], data: '0x01', blockTimestamp: '0x6560f000' }],
      };
    }
    if (method === 'eth_blockNumber') return `0x${latest.toString(16)}`;
    if (method === 'eth_getBlockByNumber') return { timestamp: '0x6560f000' };
    throw new Error(method);
  };
  try {
    assert.deepEqual(await bscAdapter.lookup(`0x${'ab'.repeat(32)}`), { state: 'pending' });
    latest = 0x100n;
    const ok = await bscAdapter.lookup(`0x${'ab'.repeat(32)}`);
    assert.equal(ok.state, 'ok');
    assert.equal(ok.state === 'ok' && ok.transfers[0]!.units, 1n);
  } finally {
    delete bscRpcHooks.call;
  }
});

/* ------------------------------ deposit matching ----------------------------- */

const created = new Date('2026-12-10T10:00:00Z');
const req = { id: 'r1', network: 'BEP20', address: '0x' + '22'.repeat(20), exactCents: 10000n, createdAt: created, expiresAt: new Date(created.getTime() + 10 * 60_000) };
const tr = (over: Partial<ChainTransfer> = {}): ChainTransfer => ({
  txHash: '0xabc',
  from: '0x' + '11'.repeat(20),
  to: req.address,
  units: 100n * 10n ** 18n,
  contract: 'usdt',
  blockAt: new Date(created.getTime() + 3 * 60_000),
  ...over,
});
const ok = (t: ChainTransfer[]) => ({ state: 'ok' as const, blockAt: t[0]?.blockAt ?? created, transfers: t });
const later = new Date(created.getTime() + 60 * 60_000);

test('deposit: the right TXID matches', () => {
  assert.equal(judge(req, ok([tr()]), bscAdapter, [req.address], created).kind, 'match');
  // Address boro hater lekha holeo
  assert.equal(judge(req, ok([tr({ to: req.address.toUpperCase().replace('0X', '0x') })]), bscAdapter, [], created).kind, 'match');
});

test('deposit: every reason it does not match', () => {
  const code = (v: ReturnType<typeof judge>) => (v.kind === 'fail' ? v.code : v.kind);
  assert.equal(code(judge(req, { state: 'pending' }, bscAdapter, [], created, created.getTime())), 'checking');
  assert.equal(code(judge(req, { state: 'not_found' }, bscAdapter, [], created, created.getTime() + 30_000)), 'checking');
  assert.equal(code(judge(req, { state: 'not_found' }, bscAdapter, [], created, later.getTime())), 'not_found');
  assert.equal(code(judge(req, { state: 'failed', reason: 'reverted' }, bscAdapter, [], created)), 'tx_failed');
  assert.equal(code(judge(req, ok([]), bscAdapter, [], created)), 'not_usdt');
  const other = '0x' + '33'.repeat(20);
  const wrong = judge(req, ok([tr({ to: other })]), bscAdapter, [req.address, other], created);
  assert.equal(code(wrong), 'wrong_address');
  assert.ok(wrong.kind === 'fail' && wrong.review, 'money that reached another of our addresses goes to the admin');
  const stranger = judge(req, ok([tr({ to: '0x' + '44'.repeat(20) })]), bscAdapter, [req.address], created);
  assert.ok(stranger.kind === 'fail' && !stranger.review);
  const less = judge(req, ok([tr({ units: 95n * 10n ** 18n })]), bscAdapter, [], created);
  assert.equal(code(less), 'amount_mismatch');
  assert.ok(less.kind === 'fail' && /^95 USDT arrived/.test(less.message) && less.review);
  assert.equal(code(judge(req, ok([tr({ blockAt: new Date(created.getTime() - 10 * 60_000) })]), bscAdapter, [], created)), 'too_early');
  assert.equal(code(judge(req, ok([tr({ blockAt: new Date(created.getTime() + 25 * 60_000) })]), bscAdapter, [], created)), 'too_late');
  // Ghori shesh-er por 10 minute porjonto (exchange deri) mele
  assert.equal(code(judge(req, ok([tr({ blockAt: new Date(created.getTime() + 18 * 60_000) })]), bscAdapter, [], created)), 'match');
});

test('reserve top-up: only USDT sent into one of our addresses from outside counts', () => {
  const ours = [{ address: '0x' + '1'.repeat(40), label: 'Hot B1' }, { address: '0x' + '2'.repeat(40), label: 'Cold B' }];
  const t = (from: string, to: string): ChainTransfer => ({ txHash: '0x' + 'f'.repeat(64), from, to, units: 500n * 10n ** 18n, contract: BSC.testnet.usdt, blockAt: new Date() });
  const outside = '0x' + '9'.repeat(40);
  const ok = pickReserveTransfer({ state: 'ok', blockAt: new Date(), transfers: [t(outside, ('0x' + '2'.repeat(40)).toUpperCase().replace('0X', '0x'))] }, bscAdapter, ours);
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.walletLabel, 'Cold B');
  const code = (r: ReturnType<typeof pickReserveTransfer>) => (r.ok ? 'ok' : r.code);
  assert.equal(code(pickReserveTransfer({ state: 'not_found' }, bscAdapter, ours)), 'tx_not_found');
  assert.equal(code(pickReserveTransfer({ state: 'pending' }, bscAdapter, ours)), 'tx_pending');
  assert.equal(code(pickReserveTransfer({ state: 'failed', reason: 'out of gas' }, bscAdapter, ours)), 'tx_failed');
  assert.equal(code(pickReserveTransfer({ state: 'ok', blockAt: new Date(), transfers: [t(outside, '0x' + '3'.repeat(40))] }, bscAdapter, ours)), 'not_ours');
  assert.equal(code(pickReserveTransfer({ state: 'ok', blockAt: new Date(), transfers: [t(ours[0].address, ours[1].address)] }, bscAdapter, ours)), 'internal_transfer');
  assert.equal(code(pickReserveTransfer({ state: 'ok', blockAt: new Date(), transfers: [t(outside, ours[0].address), t(outside, ours[1].address)] }, bscAdapter, ours)), 'many_transfers');
});
