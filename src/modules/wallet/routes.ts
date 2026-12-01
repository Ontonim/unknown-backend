import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import { getWalletSummary, listLedger } from './service';
import { investorWalletSummary } from './summary';

export const walletRouter = Router();

walletRouter.use(authenticate, requireRole('USER', 'COMPANY'));

// 16. GET /wallet/summary  (investor website: USD cents)
walletRouter.get('/summary', requireRole('USER'), async (req, res) => {
  res.json(await investorWalletSummary(req.auth!.id));
});

/** Amar wallet: available / pending cash-out / total */
walletRouter.get('/', async (req, res) => {
  res.json(await getWalletSummary(req.auth!.id));
});

const ledgerQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(64).optional(),
});

/** Amar shob taka-r hisab (notun age). Cursor pagination. */
walletRouter.get('/ledger', async (req, res) => {
  const q = ledgerQuery.parse(req.query);
  res.json(await listLedger(req.auth!.id, q.limit, q.cursor));
});
