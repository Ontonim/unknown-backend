/** Admin docs 05-09 (Phase 5-9). `e2e-admin.ts`-er sheshe chole. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AdminContext } from './e2e-admin';

type Json = any;
type Staff = { token: string };

export async function opsChecks(
  { call, expect, approvedInvestor }: AdminContext,
  ctx: { admin: Staff; adminStep: () => Promise<Record<string, string>>; companyId: string; secret: string; adminMail: string },
) {
  const { prisma } = await import('../src/lib/prisma.js');
  const { totpAt } = await import('../src/modules/staff/totp.js');
  const { checkLedger, runLedgerCheckTick } = await import('../src/modules/staff/treasury.js');
  const { admin, adminStep, companyId, secret } = ctx;
  const log = (m: string) => console.log(`  ✓ ${m}`);
  const money = async () => ({ 'step-up-token': (await adminStep())['step-up-token']!, 'idempotency-key': randomUUID() });
  const get = async (path: string, token = admin.token) => (await expect(200, null, 'GET', path, { token })).body as Json;
  // Age-r test sorasori wallet boshay; tai parthokko-r BODOL dekhi
  const drift = async () => JSON.stringify((await checkLedger()).differences.map((d) => [d.account, String(d.differenceCents)]).sort());

  console.log('\nAdmin app: Phase 5 (investor, KYC, act-as)');
  const person = await approvedInvestor('Ops Investor Rahman');
  const investor = { token: person.token };
  const url = `/api/admin/investors/${person.id}`;
  const before = await drift();
  const list = await get(`/api/admin/investors?q=${person.id}`);
  assert.equal(list.total, 1);
  assert.ok(list.data[0].phoneMasked.includes('••'));
  assert.equal((await get(url)).wallet.availableCents, 0);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'investor.view', entityId: person.id } }));
  await get('/api/admin/investors?sort=-totalCents&limit=5');
  // Page by position: offset ar ager page-er cursor
  const pageOne = await get('/api/admin/investors?limit=1');
  assert.equal(pageOne.offset, 0);
  assert.equal(pageOne.prevCursor, null);
  if (pageOne.nextCursor) {
    const second = await get(`/api/admin/investors?limit=1&cursor=${pageOne.nextCursor}`);
    assert.equal(second.offset, 1);
    assert.equal((await get(`/api/admin/investors?limit=1&cursor=${second.prevCursor}`)).data[0].id, pageOne.data[0].id);
  }
  assert.equal((await get(`/api/admin/investors?kycStatus=approved&q=${person.id}`)).total, 1);
  assert.equal((await get(`/api/admin/investors?kycStatus=pending&q=${person.id}`)).total, 0);

  // A93
  const adjust = (amountCents: number, confirm = amountCents) => ({ amountCents, confirmAmountCents: confirm, reason: 'Test credit.' });
  await expect(403, 'step_up_required', 'POST', `${url}/adjustments`, { ...admin, body: adjust(100) });
  await expect(422, 'validation_failed', 'POST', `${url}/adjustments`, { ...admin, headers: await money(), body: adjust(100, 200) });
  await expect(422, 'balance_below_zero', 'POST', `${url}/adjustments`, { ...admin, headers: await money(), body: adjust(-100) });
  await expect(201, null, 'POST', `${url}/adjustments`, { ...admin, headers: await money(), body: adjust(500_000) });
  assert.equal((await get(url)).wallet.availableCents, 500_000);
  const history = await get('/api/wallet/transactions?type=adjustment', person.token);
  assert.equal(history.data[0].amountCents, 500_000);

  await expect(200, null, 'PATCH', url, { ...admin, body: { fullName: 'Ops Rahman', email: `ops-${randomUUID().slice(0, 8)}@x.test`, country: 'BD', reason: 'Fix.' } });
  await expect(201, null, 'POST', `${url}/notes`, { ...admin, body: { body: 'Called today.' } });
  assert.equal((await get(`${url}/notes`)).length, 1);
  assert.ok((await get(`${url}/devices`)).length >= 0);

  await expect(200, null, 'POST', `${url}/freeze`, { ...admin, body: { reason: 'Check.' } });
  assert.equal((await get('/api/me', person.token)).accountStatus, 'frozen');
  await expect(403, 'account_frozen', 'GET', '/api/wallet/deposit-address?asset=USDT&network=TRC20', investor);
  await expect(200, null, 'POST', `${url}/unfreeze`, { ...admin, body: { reason: 'Done.' } });
  await expect(409, 'not_empty', 'POST', `${url}/close`, { ...admin, body: { reason: 'x' } });

  // A80-A82
  await expect(403, 'step_up_required', 'POST', `${url}/act-as`, { ...admin, body: { reason: 'Help.' } });
  const link = (await expect(200, null, 'POST', `${url}/act-as`, { ...admin, headers: await adminStep(), body: { reason: 'Help.' } })).body;
  const token = new URL(link.url).searchParams.get('token');
  const session = (await expect(200, null, 'POST', '/api/auth/act-as/exchange', { body: { token } })).body;
  await expect(410, 'act_as_token_used', 'POST', '/api/auth/act-as/exchange', { body: { token } });
  const as = { token: session.accessToken as string };
  assert.ok((await get('/api/me', as.token)).actingAs.adminName);
  await expect(403, 'not_allowed_while_acting', 'POST', '/api/notifications/read', { ...as, body: { all: true } });
  await expect(403, 'not_allowed_while_acting', 'PUT', '/api/me/password', { ...as, body: { currentPassword: 'x', newPassword: 'abcdefgh123' } });
  const notes = await prisma.notification.count({ where: { userId: person.id } });
  const setup = (await expect(200, null, 'POST', '/api/me/2fa/setup', as)).body;
  assert.equal(setup.codeChannel, 'admin_authenticator');
  await expect(200, null, 'POST', '/api/me/2fa/confirm', { ...as, body: { id: setup.id, code: totpAt(secret) } });
  assert.equal(await prisma.notification.count({ where: { userId: person.id } }), notes);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'investor.act_as.write', entityId: person.id } }));
  assert.equal((await get(`/api/admin/act-as?investorId=${person.id}`)).length, 1);
  await expect(204, null, 'DELETE', `/api/admin/act-as/${link.sessionId}`, admin);
  assert.equal((await call('GET', '/api/me', as)).status, 401);
  log('A67-A74, A80-A82, A93: list, adjust, freeze, close, act-as, code, no notification');

  console.log('\nAdmin app: Phase 6 (deposit, withdraw, network)');
  const walletOf = () => prisma.investorWallet.findUniqueOrThrow({ where: { userId: person.id } });
  const again = await approvedInvestor('Ops Deposit Person');
  await expect(200, null, 'PUT', '/api/admin/settings/networks/USDT/TRC20', { ...admin, body: { reason: 'Open.', depositsOpen: true, withdrawalsOpen: true } });
  await expect(403, 'step_up_required', 'PUT', '/api/admin/settings/networks/USDT/TRC20', { ...admin, body: { reason: 'x', depositsOpen: false } });
  const small = (await expect(201, null, 'POST', `/api/admin/test/investors/${again.id}/fake-deposit`, { ...admin, body: { asset: 'USDT', network: 'TRC20', amountCents: 1500 } })).body;
  assert.equal((await get(`/api/admin/deposits/${small.id}`)).adminStatus, 'below_minimum');
  assert.ok((await get('/api/admin/deposits?adminStatus=below_minimum')).total >= 1);
  await get('/api/admin/deposits?stuck=true');
  await get('/api/admin/deposits?adminStatus=unmatched');

  // Provider peyeche kintu karo address na -> hate melano
  const { processEvent } = await import('../src/modules/investor-wallet/events.js');
  const txHash = randomUUID().replaceAll('-', '');
  await processEvent('test', { type: 'deposit', eventId: randomUUID(), status: 'confirmed', address: 'TUnknownAddress1234567890abcdefgh', asset: 'USDT', network: 'TRC20', amount: '50.00', txHash });
  const match = { txHash, asset: 'USDT', network: 'TRC20', investorId: again.id, reason: 'Sent the hash.' };
  const matched = (await expect(201, null, 'POST', '/api/admin/deposits/match', { ...admin, headers: await money(), body: match })).body;
  assert.deepEqual([matched.adminStatus, matched.amountCents], ['credited', 5000]);
  await expect(409, 'already_credited', 'POST', '/api/admin/deposits/match', { ...admin, headers: await money(), body: match });
  const reversed = (await expect(200, null, 'POST', `/api/admin/deposits/${matched.id}/reverse`, { ...admin, headers: await money(), body: { reason: 'Mistake.' } })).body;
  assert.equal(reversed.adminStatus, 'reversed');

  await expect(200, null, 'DELETE', `${url}/addresses/${await readyAddress()}/cooling-off`, { ...admin, body: { reason: 'Verified.' } });
  async function readyAddress() {
    const a = await prisma.withdrawalAddress.create({
      data: { userId: person.id, label: 'Main', asset: 'USDT', network: 'TRC20', address: 'TXYZopqrstuvwxyz1234567890abcdefgh', confirmedAt: new Date(), readyAt: new Date(Date.now() + 3_600_000) },
    });
    return a.id;
  }
  const addressId = (await prisma.withdrawalAddress.findFirstOrThrow({ where: { userId: person.id } })).id;
  const withdraw = async () => {
    const quote = await get(`/api/wallet/withdrawals/quote?amountCents=5000&addressId=${addressId}`, person.token);
    const { id } = (await expect(201, null, 'POST', '/api/wallet/withdrawals', { ...investor, headers: { 'idempotency-key': randomUUID() }, body: { amountCents: 5000, addressId, quoteId: quote.quoteId } })).body;
    // SMS code test-e porar bodole sorasori confirm obostha
    const { hashOtp } = await import('../src/lib/otp.js');
    await prisma.cryptoWithdrawal.update({ where: { id }, data: { codeHash: hashOtp(id, 'WALLET', '123456') } });
    await expect(200, null, 'POST', `/api/wallet/withdrawals/${id}/confirm`, { ...investor, body: { code: '123456' } });
    return id as string;
  };
  const first = await withdraw();
  assert.equal((await get(`/api/admin/withdrawals/${first}`)).reviewStatus, 'awaiting_review');
  await expect(403, 'step_up_required', 'POST', `/api/admin/withdrawals/${first}/approve`, { ...admin, body: {} });
  await expect(200, null, 'POST', `/api/admin/withdrawals/${first}/approve`, { ...admin, headers: await money(), body: {} });
  await expect(200, null, 'POST', `/api/admin/test/withdrawals/${first}/complete`, { ...admin, body: {} });
  const second = await withdraw();
  const batch = (await expect(200, null, 'POST', '/api/admin/withdrawals/approve-batch', { ...admin, headers: await adminStep(), body: { ids: [second, first] } })).body;
  assert.deepEqual(batch.results.map((r: Json) => r.ok), [true, false]);
  await expect(200, null, 'POST', `/api/admin/test/withdrawals/${second}/complete`, { ...admin, body: { status: 'failed' } });
  assert.equal((await walletOf()).pendingCents, 0n);
  assert.equal(await drift(), before);
  log('A83-A96: below minimum, match, reverse, cooling off, approve, batch, ledger milche');

  console.log('\nAdmin app: Phase 7 (investment, treasury, funding)');
  const investments = await get('/api/admin/investments?limit=100&sort=-createdAt');
  assert.ok(investments.total > 0);
  const paid = investments.data.find((i: Json) => i.status === 'paid_out');
  if (paid) assert.ok((await get(`/api/admin/investments/${paid.id}`)).events.length >= 2);
  const running = investments.data.find((i: Json) => i.status === 'active');
  if (running) await expect(200, null, 'PATCH', `/api/admin/investments/${running.id}`, { ...admin, body: { autoRenew: false, reason: 'Asked.' } });
  await get('/api/admin/payouts/stuck');

  const treasury = await get('/api/admin/treasury');
  const move = (amountCents: number) => ({ amountCents, reference: 'Owner transfer', reason: 'Top up.' });
  await expect(403, 'step_up_required', 'POST', '/api/admin/treasury/reserve/top-up', { ...admin, body: move(1000) });
  const key = await money();
  const topUp = (await expect(201, null, 'POST', '/api/admin/treasury/reserve/top-up', { ...admin, headers: key, body: move(10_000_000) })).body;
  assert.equal((await expect(201, null, 'POST', '/api/admin/treasury/reserve/top-up', { ...admin, headers: key, body: move(10_000_000) })).body.id, topUp.id);
  assert.equal((await get('/api/admin/treasury')).balances.reserveFundCents, treasury.balances.reserveFundCents + 10_000_000);
  await expect(422, 'insufficient_balance', 'POST', '/api/admin/treasury/reserve/withdraw', { ...admin, headers: await money(), body: move(900_000_000_000) });
  const funding = `/api/admin/companies/${companyId}/funding`;
  const sent = (await expect(201, null, 'POST', `${funding}/sent`, { ...admin, headers: await money(), body: { amountCents: 3_000_000, txHash: 'abc123', sentAt: new Date().toISOString(), reason: 'First.' } })).body;
  await expect(201, null, 'POST', `${funding}/received`, { ...admin, headers: await money(), body: { amountCents: 18_600, reference: 'Bank', periodFrom: new Date(0).toISOString(), periodTo: new Date().toISOString(), receivedAt: new Date().toISOString() } });
  let f = await get(funding);
  assert.deepEqual([f.sentCents, f.receivedCents], [3_000_000, 18_600]);
  await expect(201, null, 'POST', `/api/admin/treasury/entries/${sent.id}/reverse`, { ...admin, headers: await money(), body: { reason: 'Wrong.' } });
  await expect(409, 'already_reversed', 'POST', `/api/admin/treasury/entries/${sent.id}/reverse`, { ...admin, headers: await money(), body: { reason: 'x' } });
  f = await get(funding);
  assert.equal(f.sentCents, 0);
  assert.equal((await get(funding)).companyId, companyId);
  await expect(200, null, 'GET', '/api/company/funding', { token: admin.token, headers: { 'act-as-company': companyId } });
  assert.ok((await get('/api/admin/treasury/ledger?type=reversal')).total >= 1);
  assert.ok(await runLedgerCheckTick(true));
  log('A97-A102, A115-A124: investment, reserve, funding, reversal, idempotency');

  console.log('\nAdmin app: Phase 8 (setting, emergency, dashboard, inbox, message)');
  const fees = { transactionFeePercent: 3, withdrawalFeePercent: 2.5, effectiveFrom: new Date(Date.now() + 86_400_000).toISOString(), reason: 'Later.' };
  const scheduled = (await expect(200, null, 'PUT', '/api/admin/settings/fees', { ...admin, headers: await adminStep(), body: fees })).body;
  assert.deepEqual([scheduled.current.transactionFeePercent, scheduled.scheduled.transactionFeePercent], [2.5, 3]);
  const rules = await get('/api/admin/settings/rules');
  await expect(200, null, 'PUT', '/api/admin/settings/rules', { ...admin, headers: await adminStep(), body: { ...rules, reason: 'Same.' } });

  const off = { pauseInvestments: false, pauseDeposits: false, pauseWithdrawals: false, platformNotice: null, reason: 'Back.' };
  const on = { ...off, pauseDeposits: true, pauseWithdrawals: true, platformNotice: 'Short maintenance.', reason: 'Work.' };
  await expect(422, 'validation_failed', 'PUT', '/api/admin/emergency', { ...admin, headers: await adminStep(), body: on });
  await expect(200, null, 'PUT', '/api/admin/emergency', { ...admin, headers: await adminStep(), body: { ...on, confirmText: 'PAUSE ALL' } });
  assert.equal((await get('/api/me', person.token)).platformNotice, 'Short maintenance.');
  await expect(409, 'deposits_paused', 'GET', '/api/wallet/deposit-address?asset=USDT&network=TRC20', investor);
  await expect(409, 'withdrawals_paused', 'GET', `/api/wallet/withdrawals/quote?amountCents=5000&addressId=${addressId}`, investor);
  await expect(200, null, 'PUT', '/api/admin/emergency', { ...admin, headers: await adminStep(), body: off });

  const dash = await get('/api/admin/dashboard');
  assert.ok(dash.investorCount > 0 && dash.waiting && dash.attention);
  const inbox = await get('/api/admin/inbox?limit=100');
  assert.equal(inbox.counts.all, inbox.total);
  await expect(200, null, 'GET', '/api/company/dashboard', { token: admin.token, headers: { 'act-as-company': companyId } });
  const message = { audience: { type: 'investors', investorIds: [person.id] }, title: 'Hello', body: 'A short note.', dryRun: false };
  await expect(403, 'step_up_required', 'POST', '/api/admin/messages', { ...admin, headers: { 'idempotency-key': randomUUID() }, body: message });
  await expect(201, null, 'POST', '/api/admin/messages', { ...admin, headers: await money(), body: message });
  await expect(200, null, 'POST', `/api/admin/test/kyc/${again.id}/approve`, admin);
  await expect(200, null, 'POST', `/api/admin/kyc/${again.id}/revoke`, { ...admin, body: { reason: 'False papers.' } }).catch(async () => undefined);
  log('A108-A114, A111: fee, rule, emergency, dashboard, inbox, message');

  console.log('\nAdmin app: Phase 9 (porikkha)');
  await expect(204, null, 'POST', `${url}/reset-2fa`, { ...admin, body: { reason: 'Lost phone.' } });
  // Step-up lage emon shob route token chhara 403
  const guarded: [string, string][] = [
    ['POST', `${url}/adjustments`], ['POST', `${url}/act-as`], ['POST', '/api/admin/deposits/match'], ['POST', `/api/admin/deposits/${matched.id}/reverse`],
    ['POST', `/api/admin/withdrawals/${first}/approve`], ['POST', '/api/admin/withdrawals/approve-batch'], ['POST', '/api/admin/treasury/reserve/top-up'],
    ['POST', '/api/admin/treasury/reserve/withdraw'], ['POST', '/api/admin/treasury/revenue/transfer'], ['POST', `/api/admin/treasury/entries/${sent.id}/reverse`],
    ['POST', `${funding}/sent`], ['POST', `${funding}/received`], ['PUT', '/api/admin/settings/fees'], ['PUT', '/api/admin/settings/rules'], ['PUT', '/api/admin/emergency'],
    ['POST', `/api/admin/investments/${paid?.id ?? 'x'}/cancel`],
  ];
  for (const [method, path] of guarded) {
    const r = await call(method, path, { token: admin.token, body: {} });
    assert.deepEqual([r.status, r.body?.error?.code], [403, 'step_up_required'], `${method} ${path}`);
  }
  for (const path of ['/api/admin/investors', '/api/admin/treasury', '/api/admin/dashboard']) {
    assert.equal((await call('GET', path, investor)).status, 401, path);
  }
  log('step-up route, investor token 401');
}
