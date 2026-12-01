import { Router } from 'express';
import { z } from 'zod';
import { demoMode } from '../../config/env';
import { clockNow, getOffsetMs, setOffsetMs } from '../../lib/clock';
import { audit } from '../../lib/audit';
import { prisma } from '../../lib/prisma';
import { runSettlementTick } from '../../jobs/settlement';
import { runPayoutTick } from '../invest/payout';
import { requireRole } from '../../middleware/auth';
import { toAll } from '../../lib/events';
import { AppError } from '../../middleware/errors';

/** /api/admin/settlement  ar  /api/admin/demo */
export const adminSettlementRouter = Router();
export const adminDemoRouter = Router();

/** Auto-payout job ekhuni chalao (normally protibar nijei chole) */
adminSettlementRouter.post('/run', requireRole('ADMIN'), async (_req, res) => {
  res.json({ ...(await runSettlementTick()), investments: await runPayoutTick() });
});

adminDemoRouter.use((_req, _res, next) => {
  if (!demoMode) throw new AppError(404, 'NOT_FOUND', 'Demo mode is off');
  next();
});

const clockState = async () => ({
  demoMode,
  offsetDays: Math.round(((await getOffsetMs()) / 86_400_000) * 100) / 100,
  now: await clockNow(),
  realNow: new Date(),
});

adminDemoRouter.get('/clock', requireRole('ADMIN'), async (_req, res) => res.json(await clockState()));

/**
 * Demo: shomoy egiye dao (7 din na opekkha kore). Tarpor auto-payout job ekhuni chole,
 * tai maturity hoye geleo shathe shathe user-er Available-e taka jay.
 */
adminDemoRouter.post('/advance-time', requireRole('ADMIN'), async (req, res) => {
  const b = z
    .object({ days: z.number().min(0).max(400).default(0), hours: z.number().min(0).max(24 * 400).default(0) })
    .refine((v) => v.days > 0 || v.hours > 0, 'days or hours required')
    .parse(req.body);
  const add = b.days * 86_400_000 + b.hours * 3_600_000;
  await setOffsetMs((await getOffsetMs()) + add);
  await audit(prisma, { actorId: req.auth!.id, action: 'DEMO_TIME_ADVANCED', entity: 'Clock', meta: { days: b.days, hours: b.hours }, ip: req.ip });
  const settlement = await runSettlementTick();
  const investments = await runPayoutTick();
  toAll('clock');
  res.json({ ...(await clockState()), settlement, investments });
});

adminDemoRouter.post('/reset-time', requireRole('ADMIN'), async (req, res) => {
  await setOffsetMs(0);
  await audit(prisma, { actorId: req.auth!.id, action: 'DEMO_TIME_RESET', entity: 'Clock', ip: req.ip });
  toAll('clock');
  res.json(await clockState());
});
