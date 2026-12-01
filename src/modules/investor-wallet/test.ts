/**
 * Wallet-er TEST control (`/api/admin/test`, shudhu DEMO_MODE ar `CRYPTO_PROVIDER=test`): nokol coin.
 * A105 fake deposit (admin docs 07); withdraw shesh kora ar shob pair khola docs-e nai, demo-r jonno.
 * Shob kichu asol webhook-er path diyei jay (`processEvent`).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { audit } from '../../lib/audit';
import { logger } from '../../lib/logger';
import { ApiError, notFoundError, parse } from '../vestora/core/errors';
import { ASSETS, NETWORKS } from './chain';
import { toTransaction } from './core';
import { processEvent } from './events';
import { provider } from './provider';

/** "pending" theke "completed" hote koto somoy (doc: 30 second-er moddhe). Test-e komano jay */
export const demoDelays = { depositMs: 10_000 };

function testProvider() {
  const active = provider();
  if (active?.name !== 'test') {
    throw new ApiError(409, 'provider_not_configured', 'Set CRYPTO_PROVIDER=test and a webhook secret to use test money.');
  }
  return active;
}

const hash = () => randomBytes(32).toString('hex');
const idParam = z.object({ id: z.string().min(1).max(64) });
const COINS = 'Enter an amount in cents.';

export const adminWalletTestRouter = Router();

// A105
const depositBody = z.object({
  asset: z.enum(ASSETS, { error: 'Choose USDT or USDC.' }),
  network: z.enum(NETWORKS, { error: 'Choose a network.' }),
  amountCents: z.number({ error: COINS }).int(COINS).positive(COINS).max(1_000_000_000, 'That amount is too large.'),
});

adminWalletTestRouter.post('/investors/:id/fake-deposit', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const body = parse(depositBody, req.body);
  const active = testProvider();
  const investor = await prisma.user.findFirst({ where: { id, role: 'USER' }, select: { id: true } });
  if (!investor) throw notFoundError('This investor does not exist.');

  const key = { userId_asset_network: { userId: id, asset: body.asset, network: body.network } };
  let address = await prisma.depositAddress.findUnique({ where: key });
  if (!address) {
    const made = await active.createDepositAddress(id, body.asset, body.network);
    await prisma.depositAddress.createMany({ data: [{ userId: id, asset: body.asset, network: body.network, ...made, provider: active.name }], skipDuplicates: true });
    address = await prisma.depositAddress.findUniqueOrThrow({ where: key });
  }

  const txHash = hash();
  const amount = `${Math.floor(body.amountCents / 100)}.${String(body.amountCents % 100).padStart(2, '0')}`;
  const event = (status: 'pending' | 'confirmed') => ({
    type: 'deposit' as const,
    eventId: `test-${randomUUID()}`,
    status,
    address: address.address,
    asset: body.asset,
    network: body.network,
    amount,
    txHash,
  });
  await processEvent(active.name, event('pending'));
  // Server majhe bondho hole deposit "pending"-ei thake: abar call koro
  setTimeout(() => {
    void processEvent(active.name, event('confirmed')).catch((err) => logger.error({ err }, 'test deposit confirm failed'));
  }, demoDelays.depositMs).unref();

  await audit(prisma, { actorId: req.auth!.id, action: 'test.deposit', entity: 'User', entityId: id, meta: body, ip: req.ip });
  const row = await prisma.walletTransaction.findFirstOrThrow({ where: { userId: id, txHash } });
  res.status(201).json(toTransaction(row));
});

// Admin approve kora withdraw-ke "chain-e gelo" ba "fail" kora
const completeBody = z.object({
  status: z.enum(['completed', 'failed'], { error: 'Use completed or failed.' }).default('completed'),
  reason: z.string().trim().min(1).max(140, 'Use 140 characters or fewer.').optional(),
});

adminWalletTestRouter.post('/withdrawals/:id/complete', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const body = parse(completeBody, req.body);
  const active = testProvider();
  const w = await prisma.cryptoWithdrawal.findUnique({ where: { id } });
  if (!w) throw notFoundError('This withdrawal does not exist.');
  if (w.state !== 'approved' && w.state !== 'sent') throw new ApiError(409, 'not_approved', 'Approve this withdrawal first.');

  const event = (status: 'broadcast' | 'completed' | 'failed') => ({
    type: 'withdrawal' as const,
    eventId: `test-${randomUUID()}`,
    withdrawalId: id,
    status,
    ...(status === 'broadcast' ? { txHash: hash() } : {}),
    ...(status === 'failed' && body.reason ? { reason: body.reason } : {}),
  });
  if (w.state === 'approved' && body.status === 'completed') await processEvent(active.name, event('broadcast'));
  await processEvent(active.name, event(body.status));
  await audit(prisma, { actorId: req.auth!.id, action: 'test.withdrawal', entity: 'CryptoWithdrawal', entityId: id, meta: body, ip: req.ip });
  const { state } = await prisma.cryptoWithdrawal.findUniqueOrThrow({ where: { id }, select: { state: true } });
  res.json({ id, reviewStatus: state });
});

/** Demo-r jonno shob coin + network khola (asol-e A95 diye ek-ek kore) */
adminWalletTestRouter.post('/networks/open', async (req, res) => {
  testProvider();
  const { count } = await prisma.networkSetting.updateMany({ data: { depositsOpen: true, withdrawalsOpen: true, updatedById: req.auth!.id } });
  await audit(prisma, { actorId: req.auth!.id, action: 'test.networks_open', entity: 'NetworkSetting', ip: req.ip });
  res.json({ opened: count });
});
