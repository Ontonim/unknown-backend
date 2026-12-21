/** Investor wallet API (docs/backend-docs/05-wallet.md, endpoint 34-43). Shudhu USER. */
import express, { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { centsToNumber, CURRENCY } from '../../lib/cents';
import { cursorPageQuery, decodeCursor, pageOf } from '../../lib/pagination';
import { authenticate, requireRole } from '../../middleware/auth';
import { ApiError, parse } from '../vestora/core/errors';
import { addAddress, confirmAddress, listAddresses, removeAddress } from './addresses';
import { ASSETS, NETWORKS } from './chain';
import { assertNotFrozen, depositsPaused, networkSetting, notMine, openState, toTransaction } from './core';
import { processEvent } from './events';
import { getEmergency } from '../../lib/settings';
import { provider } from './provider';
import { confirmWithdrawal, quoteWithdrawal, requestWithdrawal } from './withdrawals';
import { cancelRequest, createRequest, currentRequest, startDeposit, submitTx, toDepositRequest } from '../chain/deposits';
import { CHAIN_NETWORKS } from '../chain/types';

const investor = [authenticate, requireRole('USER')];
const idParam = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'We could not find that.') });

const asset = z.enum(ASSETS, { error: 'Choose USDT or USDC.' });
const network = z.enum(NETWORKS, { error: 'Choose a network.' });
const AMOUNT = 'Enter an amount.';
const amount = z.number({ error: AMOUNT }).int(AMOUNT).positive(AMOUNT).max(1_000_000_000_000, 'That amount is too large.');
const codeBody = z.object({ code: z.string({ error: 'Enter the 6-digit code.' }).trim().regex(/^\d{6}$/, 'Enter the 6-digit code.') });

/* ------------------------------- /api/wallet ------------------------------- */

export const investorWalletRouter = Router();
const wallet = investorWalletRouter;

const TYPES = [
  'deposit', 'withdrawal', 'invest', 'invest_cancel', 'payout',
  'transaction_fee', 'withdrawal_fee', 'network_fee', 'adjustment', 'payout_adjustment', 'team_reward', 'team_commission',
] as const;
const historyQuery = cursorPageQuery.extend({
  type: z.preprocess((v) => (v === '' ? undefined : v), z.enum(TYPES, { error: 'Unknown type.' }).optional()),
});
const timeCursor = z.object({ at: z.iso.datetime(), id: z.string() });

// 34
wallet.get('/transactions', ...investor, async (req, res) => {
  const q = parse(historyQuery, req.query);
  const userId = req.auth!.id;
  // `releaseExpired` ekhane lage na: code-er opekkhay thaka withdraw-er history row nai (confirm-e toiri), hold chhara scheduler-er kaj
  const after = q.cursor ? decodeCursor(q.cursor, timeCursor) : null;
  const rows = await prisma.walletTransaction.findMany({
    where: {
      userId,
      ...(q.type ? { type: q.type } : {}),
      ...(after ? { OR: [{ createdAt: { lt: new Date(after.at) } }, { createdAt: new Date(after.at), id: { lt: after.id } }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
  });
  const page = pageOf(rows, q.limit, (t) => ({ at: t.createdAt.toISOString(), id: t.id }));
  res.json({ data: page.data.map(toTransaction), nextCursor: page.nextCursor });
});

// 35
wallet.get('/transactions/:id', ...investor, async (req, res) => {
  const row = await prisma.walletTransaction.findFirst({ where: { id: String(req.params.id), userId: req.auth!.id } });
  if (!row) throw notMine();
  res.json(toTransaction(row));
});

// 36
wallet.get('/deposit-options', ...investor, async (_req, res) => {
  const active = provider();
  // Network list ar emergency ek shathe (ek round trip)
  const [settings, paused] = await Promise.all([
    prisma.networkSetting.findMany({ orderBy: [{ sortOrder: 'asc' }, { asset: 'asc' }, { network: 'asc' }] }),
    getEmergency(),
  ]);
  // Provider ja chalate pare shudhu ta-i (amader chain: USDT TRC20 ar BEP20)
  const rows = settings.filter((s) => !active?.supports || active.supports(s.asset, s.network));
  res.json({
    currency: CURRENCY,
    options: rows.map((s) => ({
      asset: s.asset,
      network: s.network,
      depositsOpen: openState(s).depositsOpen && !paused.pauseDeposits,
      withdrawalsOpen: openState(s).withdrawalsOpen && !paused.pauseWithdrawals,
      minDepositCents: centsToNumber(s.minDepositCents),
      minWithdrawalCents: centsToNumber(s.minWithdrawalCents),
      networkFeeCents: centsToNumber(s.networkFeeCents),
      confirmationsRequired: s.confirmationsRequired,
      typicalMinutes: s.typicalMinutes,
    })),
  });
});

// 37. Prothom bar toiri, tarpor shobsomoy ek-i
wallet.get('/deposit-address', ...investor, async (req, res) => {
  const q = parse(z.object({ asset, network }), req.query);
  const userId = req.auth!.id;
  if (req.auth!.kycStatus !== 'approved') {
    throw new ApiError(403, 'kyc_required', 'Complete your identity check to deposit.');
  }
  const key = { userId_asset_network: { userId, ...q } };
  // Charta read ek shathe (ek round trip); error-er kram ager moto: frozen, pause, network, tarpor address
  const [, emergency, setting, saved] = await Promise.all([
    assertNotFrozen(userId),
    getEmergency(),
    networkSetting(q.asset, q.network),
    prisma.depositAddress.findUnique({ where: key }),
  ]);
  if (emergency.pauseDeposits) throw depositsPaused();
  const active = provider();
  if (!setting || !active || !openState(setting).depositsOpen) throw depositsPaused();
  if (active.name === 'chain') {
    // Investor-er nijer address nai: token, poriman, tarpor address (37a)
    throw new ApiError(409, 'deposit_request_required', 'Enter the amount first. We then show the address and the exact amount to send.');
  }

  let row = saved;
  if (!row) {
    const made = await active.createDepositAddress(userId, q.asset, q.network);
    // Parallel request: prothom ta thake
    await prisma.depositAddress.createMany({ data: [{ userId, ...q, ...made, provider: active.name }], skipDuplicates: true });
    row = await prisma.depositAddress.findUniqueOrThrow({ where: key });
  }
  res.json({
    asset: row.asset,
    network: row.network,
    address: row.address,
    memo: row.memo,
    minDepositCents: centsToNumber(setting.minDepositCents),
    confirmationsRequired: setting.confirmationsRequired,
  });
});

// 37a-d: deposit token (TRC20 / BEP20): network -> token; poriman -> address, 10 minute; TXID -> live check
const chainNetwork = z.enum(CHAIN_NETWORKS, { error: 'Choose TRON or BEP-20.' });
const tokenField = z.string({ error: 'This deposit page has expired. Start again.' }).min(10).max(400);
/** Browser-er gopon man ba tar SHA-256: 64 hex */
const browserHex = z.string({ error: 'This deposit page has expired. Start again.' }).regex(/^[0-9a-f]{64}$/, 'This deposit page has expired. Start again.');
const chainOnly = () => {
  if (provider()?.name !== 'chain') throw depositsPaused();
};

wallet.get('/deposit-requests/current', ...investor, async (req, res) => {
  const row = await currentRequest(req.auth!.id);
  res.json({ request: row ? toDepositRequest(row) : null });
});

// 37a: network bachhle secret token
wallet.post('/deposit-tokens', ...investor, async (req, res) => {
  chainOnly();
  const body = parse(z.object({ network: chainNetwork }), req.body);
  res.status(201).json(await startDeposit(req.auth!.id, req.auth!.kycStatus, body.network));
});

// 37b: poriman -> amader address (random), 10 minute
wallet.post('/deposit-requests', ...investor, async (req, res) => {
  chainOnly();
  const body = parse(z.object({ network: chainNetwork, amountCents: amount, token: tokenField, clientProof: browserHex }), req.body);
  const row = await createRequest(req.auth!.id, req.auth!.kycStatus, body.network, BigInt(body.amountCents), body.token, body.clientProof);
  res.status(201).json(toDepositRequest(row));
});

// 37c: TXID dilo -> chain-e live; "checking" hole app abar chalay
wallet.post('/deposit-requests/:id/submit', ...investor, async (req, res) => {
  chainOnly();
  const { id } = parse(idParam, req.params);
  const body = parse(
    z.object({
      token: tokenField,
      clientSecret: browserHex.optional(),
      txHash: z.string({ error: 'Paste the transaction ID (TXID).' }).trim().min(1, 'Paste the transaction ID (TXID).').max(100, 'That is too long for a TXID.'),
    }),
    req.body,
  );
  res.json(await submitTx(req.auth!.id, id, body.token, body.txHash, body.clientSecret));
});

wallet.delete('/deposit-requests/:id', ...investor, async (req, res) => {
  await cancelRequest(req.auth!.id, parse(idParam, req.params).id);
  res.status(204).end();
});

// 38
const queryAmount = z.preprocess((v) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v), amount);
wallet.get('/withdrawals/quote', ...investor, async (req, res) => {
  const q = parse(z.object({ amountCents: queryAmount, addressId: z.string({ error: 'Choose an address.' }).min(1).max(64) }), req.query);
  res.json(await quoteWithdrawal(req.auth!.id, BigInt(q.amountCents), q.addressId));
});

const withdrawBody = z.object({
  amountCents: amount,
  addressId: z.string({ error: 'Choose an address.' }).min(1).max(64),
  quoteId: z.string({ error: 'Check the fees again.' }).min(1).max(64),
});

// 39. Idempotency-Key + SMS code
wallet.post('/withdrawals', ...investor, async (req, res) => {
  const body = parse(withdrawBody, req.body);
  const result = await requestWithdrawal(req, { ...body, amountCents: BigInt(body.amountCents) });
  res.status(result.status).json(result.body);
});

// 40
wallet.post('/withdrawals/:id/confirm', ...investor, async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { code } = parse(codeBody, req.body);
  res.json(await confirmWithdrawal(req.auth!.id, id, code));
});

/* -------------------------- /api/withdrawal-addresses ----------------------- */

export const withdrawalAddressRouter = Router();
withdrawalAddressRouter.use(...investor);

// 41
withdrawalAddressRouter.get('/', async (req, res) => {
  res.json({ data: await listAddresses(req.auth!.id) });
});

const LABEL = 'Give it a name of 1 to 40 characters.';
const addressBody = z.object({
  label: z.string({ error: LABEL }).trim().min(1, LABEL).max(40, LABEL),
  asset,
  network,
  address: z.string({ error: 'Enter the address.' }).trim().min(1, 'Enter the address.').max(100, 'That address is too long.'),
});

// 42
withdrawalAddressRouter.post('/', async (req, res) => {
  const result = await addAddress(req, parse(addressBody, req.body));
  res.status(result.status).json(result.body);
});

// 42a
withdrawalAddressRouter.post('/:id/confirm', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { code } = parse(codeBody, req.body);
  res.json(await confirmAddress(req.auth!.id, id, code));
});

// 43
withdrawalAddressRouter.delete('/:id', async (req, res) => {
  await removeAddress(req.auth!.id, parse(idParam, req.params).id);
  res.status(204).end();
});

/* ------------------------------ provider webhook ---------------------------- */

/** `express.json`-er AGE mount: signature kacha byte-er upor */
export const cryptoWebhookRouter = Router();
cryptoWebhookRouter.post('/', express.raw({ type: () => true, limit: '100kb' }), async (req, res) => {
  const active = provider();
  if (!active) throw new ApiError(404, 'not_found', 'No payment provider is set up.');
  const event = Buffer.isBuffer(req.body) ? active.verifyWebhook(req.body, req.headers) : null;
  if (!event) throw new ApiError(400, 'invalid_signature', 'The signature or the payload is not valid.');
  res.json({ outcome: await processEvent(active.name, event) });
});
