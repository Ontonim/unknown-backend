/**
 * 16. GET /wallet/summary (docs/backend-docs/02-app-shell.md): investor-er USD balance, cents-e.
 * Purono BDT wallet (`service.ts`) er sathe kono somporko nai.
 */
import { prisma } from '../../lib/prisma';
import { CURRENCY, centsToNumber } from '../../lib/cents';
import { clockNow } from '../../lib/clock';
import { iso } from '../vestora/core/format';
import { releaseExpired } from '../investor-wallet/withdrawals';

export async function investorWalletSummary(userId: string) {
  const now = await clockNow();
  const findWallet = () => prisma.investorWallet.findUnique({ where: { userId } });
  let [w, upcoming] = await Promise.all([
    findWallet(),
    prisma.listedInvestment.groupBy({ by: ['plan'], where: { userId, status: 'active', maturesAt: { gt: now } }, _min: { maturesAt: true } }),
  ]);
  // Code confirm na kora withdraw-er hold `pending`-e thake: pending na thakle chharar kichu nai (ek round trip bache)
  if (w && w.pendingCents > 0n && (await releaseExpired({ userId })) > 0) w = await findWallet();
  const next = (plan: string) => {
    const at = upcoming.find((u) => u.plan === plan)?._min.maturesAt;
    return at ? iso(at) : null;
  };
  const available = w?.availableCents ?? 0n;
  const lockedLowRisk = w?.lockedLowRiskCents ?? 0n;
  const inHighRisk = w?.inHighRiskCents ?? 0n;
  const pending = w?.pendingCents ?? 0n;
  return {
    currency: CURRENCY,
    totalCents: centsToNumber(available + lockedLowRisk + inHighRisk + pending),
    availableCents: centsToNumber(available),
    lockedLowRiskCents: centsToNumber(lockedLowRisk),
    inHighRiskCents: centsToNumber(inHighRisk),
    pendingCents: centsToNumber(pending),
    unwithdrawnProfitCents: centsToNumber(w?.unwithdrawnProfitCents ?? 0n),
    nextUnlockAt: next('low_risk'),
    nextPayoutAt: next('high_risk'),
  };
}
