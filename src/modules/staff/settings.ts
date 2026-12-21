/** Setting, emergency, dashboard ar inbox (admin docs 08: A108-A110, A112-A114) */
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { clockNow } from '../../lib/clock';
import { cacheGetOrSet, INBOX_CACHE_KEY } from '../../lib/cache';
import { centsToNumber, CURRENCY } from '../../lib/cents';
import { DEFAULT_RULES, DEFAULT_TEAM_RULES, feesAt, forgetSettings, getEmergency, getRules, getTeamRules, saveEmergency, saveRules, saveTeamRules, type TeamRules } from '../../lib/settings';
import { effectiveStatus } from '../browse/campaign';
import { RUNNING } from '../invest/dto';
import { timesOf } from '../invest/service';
import { notFoundError, parse, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { actorOf, diff, mailAdmins, offsetOf, page, permit, reasonField, record, stepUp, tableQuery } from './core';
import { salesStatuses } from './sales';
import { cachedCompaniesBehind, lastLedgerCheck } from './treasury';
import { commissionTotals } from '../teams/commission';

const HOUR = 3_600_000;

/* ---------------------------------- A108 ----------------------------------- */

export const adminSettingsRouter = Router(); // /api/admin/settings

async function feeSettings() {
  const now = await clockNow();
  const rows = await prisma.feeSetting.findMany({ orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] });
  const dto = (r: (typeof rows)[number]) => ({
    transactionFeePercent: r.transactionFeePercent,
    withdrawalFeePercent: r.withdrawalFeePercent,
    effectiveFrom: iso(r.effectiveFrom),
    setBy: r.setBy,
    reason: r.reason,
  });
  const current = rows.find((r) => r.effectiveFrom <= now);
  const next = [...rows].reverse().find((r) => r.effectiveFrom > now);
  return {
    current: { ...(await feesAt(now)), effectiveFrom: current ? iso(current.effectiveFrom) : null },
    scheduled: next ? dto(next) : null,
    history: rows.filter((r) => r.effectiveFrom <= now).map(dto),
  };
}

adminSettingsRouter.get('/fees', permit('settings.fees'), async (_req, res) => {
  res.json(await feeSettings());
});

const percent = z.number().min(0).max(50).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, 'Use up to 2 decimals.');
adminSettingsRouter.put('/fees', permit('settings.fees'), stepUp, async (req, res) => {
  const input = parse(z.object({ transactionFeePercent: percent, withdrawalFeePercent: percent, effectiveFrom: z.iso.datetime(), reason: reasonField }), req.body);
  const now = await clockNow();
  // Ek minute-er gor: "ekhon" pathate pathate purono hoye jay
  if (Date.parse(input.effectiveFrom) < now.getTime() - 60_000) throw validationError({ effectiveFrom: 'Choose now or later.' });
  await prisma.$transaction(async (tx) => {
    const before = await feesAt(now, tx);
    await tx.feeSetting.create({ data: { ...input, effectiveFrom: new Date(input.effectiveFrom), setBy: actorOf(req) } });
    await record(tx, req, {
      action: 'settings.fees', entity: 'FeeSetting', reason: input.reason,
      changes: diff(before, { transactionFeePercent: input.transactionFeePercent, withdrawalFeePercent: input.withdrawalFeePercent }),
    });
  });
  await forgetSettings();
  res.json(await feeSettings());
});

/* ---------------------------------- A109 ----------------------------------- */

adminSettingsRouter.get('/rules', permit('settings.rules'), async (_req, res) => {
  res.json(await getRules());
});

const whole = (min: number, max: number) => z.number().int().min(min).max(max);
const rulesBody = z.object({
  cancelWindowMinutes: whole(0, 1440),
  addressCoolingOffHours: whole(0, 720),
  newAddressEveryHours: whole(0, 168).optional(),
  dataLateAfterMinutes: whole(1, 10_080),
  unusualValueFactor: z.number().min(1.1).max(100),
  companyPaymentDueDays: whole(0, 365),
  reserveAlertBelowCents: whole(0, 1_000_000_000_000),
  reason: reasonField,
});
adminSettingsRouter.put('/rules', permit('settings.rules'), stepUp, async (req, res) => {
  const { reason, ...rules } = parse(rulesBody, req.body);
  await prisma.$transaction(async (tx) => {
    const before = await getRules(tx);
    await saveRules(tx, { ...DEFAULT_RULES, ...rules });
    await record(tx, req, { action: 'settings.rules', entity: 'RuleSettings', reason, changes: diff(before, rules) });
  });
  await forgetSettings();
  res.json(await getRules());
});

/* ------------------------------- Team rules -------------------------------- */
// TEAM_FEATURE_PLAN.md §16 "Team rules": shob shongkha admin bodlay, karon AuditLog-e.
// Cycle-er target, minimum ar reward bhag shuru-te lock hoy, tai bodol shudhu NOTUN cycle theke.

const tiersOf = (value: z.ZodNumber, what: string) =>
  z
    .array(z.tuple([whole(1, 100_000), value]), { error: `Send the ${what} as [members, value] pairs.` })
    .min(1, `Add at least one ${what} step.`)
    .max(10, `Up to 10 ${what} steps.`)
    .refine((t) => t.every((x, i) => i === 0 || x[0] > t[i - 1]![0]), `Put the ${what} steps from fewest members to most.`);

const teamRulesBody = z
  .object({
    minMembersForCycle: whole(2, 1_000),
    perMemberTargetCents: whole(100, 100_000_000),
    minShareRatio: z.number().min(0).max(1),
    weightFullHours: whole(1, 87_600),
    progressAlertPercent: whole(1, 99),
    remindEveryHours: whole(1, 720),
    activeMinCents: whole(0, 100_000_000),
    activeDays: whole(1, 365),
    earlyAccessMin: whole(1, 10_000),
    earlyAccessHours: z.number().min(0).max(168),
    feeWaiverMin: whole(1, 10_000),
    activeRecheckMinutes: whole(1, 1_440),
    rewardTiers: tiersOf(z.number().min(0).max(0.1), 'reward'),
    moderatorTiers: tiersOf(whole(0, 50), 'moderator').refine((t) => t[0]![0] === 1, 'The first moderator step starts at 1 member.'),
    inviteExpiryHours: whole(1, 720),
    requestExpiryHours: whole(1, 720),
    commissionEnabled: z.boolean(),
    recruiterPercent: percent,
    leaderPercent: percent,
    milestonesEnabled: z.boolean(),
    milestones: z
      .record(z.string().regex(/^[1-9][0-9]{0,4}$/, 'Use a member count as the key.'), whole(0, 10_000_000))
      .refine((m) => Object.keys(m).length <= 10, 'Up to 10 milestones.'),
  })
  .partial()
  .extend({ reason: reasonField });

/** Ekshathe kono niyom ulto na hoy */
function checkTeamRules(r: TeamRules) {
  const fields: Record<string, string> = {};
  if (r.commissionEnabled && r.recruiterPercent <= 0 && r.leaderPercent <= 0) fields.recruiterPercent = 'Enter a commission percent, or turn commission off.';
  if (r.milestonesEnabled && !Object.values(r.milestones).some((c) => c > 0)) fields.milestones = 'Enter at least one milestone amount, or turn milestones off.';
  if (r.rewardTiers[0]![0] > r.minMembersForCycle) fields.rewardTiers = `The first reward step must start at ${r.minMembersForCycle} members or fewer, or a full cycle earns nothing.`;
  if (Object.keys(fields).length) throw validationError(fields);
}

const teamRulesDto = async (db?: Parameters<typeof getTeamRules>[0]) => ({
  rules: await getTeamRules(db),
  defaults: DEFAULT_TEAM_RULES,
  appliesTo: 'new_cycles', // cholte thaka cycle-er target, minimum ar reward bhag bodlay na
});

adminSettingsRouter.get('/team-rules', permit('settings.rules'), async (_req, res) => {
  res.json(await teamRulesDto());
});

adminSettingsRouter.put('/team-rules', permit('settings.rules'), stepUp, async (req, res) => {
  const { reason, ...input } = parse(teamRulesBody, req.body);
  if (!Object.keys(input).length) throw validationError({}, 'Nothing has changed yet.');
  await prisma.$transaction(async (tx) => {
    const before = await getTeamRules(tx);
    const after = { ...before, ...input } as TeamRules;
    checkTeamRules(after);
    const changes = diff(before as unknown as Record<string, unknown>, input as Record<string, unknown>);
    if (!changes.length) throw validationError({}, 'Nothing has changed yet.');
    await saveTeamRules(tx, after);
    await record(tx, req, { action: 'settings.team_rules', entity: 'TeamRules', reason, changes });
    // Active member-er niyom bodlale porer job-ei shob team abar gone (10 minute-er opekkha na)
    // Shubidha ba milestone bodlale shob team porer job-e abar gona (milestone: agei paar kora gulo-o)
    const BENEFIT = ['activeMinCents', 'activeDays', 'earlyAccessMin', 'feeWaiverMin', 'milestonesEnabled', 'milestones'];
    if (changes.some((c) => BENEFIT.includes(c.field))) await tx.investorTeam.updateMany({ where: { status: 'active' }, data: { activeCheckedAt: null } });
  });
  await forgetSettings();
  res.json(await teamRulesDto());
});

/* ---------------------------------- A110 ----------------------------------- */

export const adminEmergencyRouter = Router(); // /api/admin/emergency
adminEmergencyRouter.get('/', permit('settings.emergency'), async (_req, res) => {
  res.json(await getEmergency());
});

const SWITCHES = ['pauseInvestments', 'pauseDeposits', 'pauseWithdrawals'] as const;
const emergencyBody = z.object({
  pauseInvestments: z.boolean(),
  pauseDeposits: z.boolean(),
  pauseWithdrawals: z.boolean(),
  platformNotice: z.string().trim().min(1).max(140).refine((v) => !/<\/?[a-z!][^>]*>/i.test(v), 'Use plain text.').nullable(),
  reason: reasonField,
  confirmText: z.string().optional(),
});

adminEmergencyRouter.put('/', permit('settings.emergency'), stepUp, async (req, res) => {
  const { confirmText, ...input } = parse(emergencyBody, req.body);
  const before = await getEmergency();
  if (SWITCHES.some((s) => input[s] && !before[s]) && confirmText !== 'PAUSE ALL') {
    throw validationError({ confirmText: 'Type PAUSE ALL to confirm.' });
  }
  const state = { ...input, changedBy: actorOf(req), changedAt: iso(new Date()) };
  const changes = diff(before, input as unknown as Record<string, unknown>).filter((c) => c.field !== 'reason');
  await prisma.$transaction(async (tx) => {
    await saveEmergency(tx, state);
    await record(tx, req, { action: 'settings.emergency', entity: 'Emergency', reason: input.reason, changes });
  });
  await forgetSettings();
  await mailAdmins(
    'Emergency settings changed',
    `${req.staff!.name} changed: ${changes.map((c) => `${c.field} = ${JSON.stringify(c.after)}`).join(', ') || 'nothing'}.\nReason: ${input.reason}`,
  );
  res.json(state);
});

/* ------------------------------ A112, A113 ---------------------------------- */

const TYPES = ['application', 'product_review', 'request', 'company_pause', 'kyc', 'withdrawal', 'stuck_payout'] as const;
type Item = {
  type: (typeof TYPES)[number];
  id: string;
  title: string;
  subtitle: string;
  since: Date;
  level: 'normal' | 'warning' | 'alert';
  link: { kind: string; id: string };
};

/** Plan section 10-er somoy-lokkho: er beshi opekkha = warning */
const TARGET_HOURS: Record<Item['type'], number> = { application: 48, product_review: 48, request: 24, company_pause: 1, kyc: 20, withdrawal: 6, stuck_payout: 4 };

const seenKey = (productId: string, pausedAt: Date) => `inbox_seen:${productId}:${pausedAt.getTime()}`;

async function companyPauses() {
  const paused = await prisma.campaign.findMany({
    where: { status: 'paused', pausedAt: { not: null } },
    include: { product: { select: { id: true, name: true, company: { select: { name: true } } } } },
  });
  const mine = paused.filter((c) => (c.pausedBy as { kind?: string } | null)?.kind === 'company_user');
  const seen = await prisma.appSetting.findMany({ where: { key: { in: mine.map((c) => seenKey(c.productId, c.pausedAt!)) } } });
  return mine.filter((c) => !seen.some((s) => s.key === seenKey(c.productId, c.pausedAt!)));
}

async function inboxItems(): Promise<Item[]> {
  const now = await clockNow();
  const [applications, reviews, requests, pauses, kyc, withdrawals, stuck] = await Promise.all([
    prisma.vCompanyApplication.findMany({ where: { adminStatus: 'received' }, select: { id: true, companyName: true, createdAt: true } }),
    prisma.listedProduct.findMany({ where: { reviewStatus: 'in_review' }, select: { id: true, name: true, submittedAt: true, createdAt: true, company: { select: { name: true } } } }),
    prisma.changeRequest.findMany({ where: { status: 'pending' }, select: { id: true, type: true, reason: true, requestedAt: true } }),
    companyPauses(),
    prisma.kycCheck.findMany({ where: { submittedAt: { not: null }, user: { kycStatus: 'pending' } }, select: { userId: true, fullName: true, country: true, submittedAt: true } }),
    prisma.cryptoWithdrawal.findMany({ where: { state: 'awaiting_review' }, select: { id: true, reference: true, asset: true, requestedAt: true } }),
    prisma.listedInvestment.findMany({
      where: { status: { in: [...RUNNING] }, maturesAt: { lt: new Date(now.getTime() - 2 * HOUR) } },
      select: { id: true, maturesAt: true, product: { select: { name: true } } },
    }),
  ]);
  const item = (type: Item['type'], id: string, title: string, subtitle: string, since: Date, link = { kind: type as string, id }): Item => ({
    type, id, title, subtitle, since, link,
    level: type === 'company_pause' ? 'alert' : now.getTime() - since.getTime() > TARGET_HOURS[type] * HOUR ? 'warning' : 'normal',
  });
  const all = [
    ...applications.map((a) => item('application', a.id, `Application · ${a.companyName}`, 'Waiting for review', a.createdAt)),
    ...reviews.map((p) => item('product_review', p.id, `Product review · ${p.name}`, p.company.name, p.submittedAt ?? p.createdAt, { kind: 'product', id: p.id })),
    ...requests.map((r) => item('request', r.id, `Request · ${r.type}`, r.reason, r.requestedAt)),
    ...pauses.map((c) => item('company_pause', c.productId, `Paused by company · ${c.product.name}`, `${c.product.company.name} · "${c.pauseReason ?? ''}"`, c.pausedAt!, { kind: 'product', id: c.productId })),
    ...kyc.map((k) => item('kyc', k.userId, `Identity check · ${k.fullName ?? ''}`, k.country ?? '', k.submittedAt!)),
    ...withdrawals.map((w) => item('withdrawal', w.id, `Withdrawal · ${w.reference}`, w.asset, w.requestedAt)),
    ...stuck.map((s) => item('stuck_payout', s.id, `Payout waiting · ${s.product.name}`, 'Over 2 hours late', s.maturesAt, { kind: 'investment', id: s.id })),
  ];
  const rank = (i: Item) => (i.type === 'company_pause' ? 0 : 1);
  return all.sort((a, b) => rank(a) - rank(b) || a.since.getTime() - b.since.getTime());
}

/** Menu badge protite 30 second-e chay: 20 second cache */
const cachedInbox = async () => (await cacheGetOrSet(INBOX_CACHE_KEY, 20, inboxItems)).data.map((i) => ({ ...i, since: new Date(i.since) }));
const countsOf = (items: Item[]) => ({
  all: items.length,
  ...(Object.fromEntries(TYPES.map((t) => [t, items.filter((i) => i.type === t).length])) as Record<Item['type'], number>),
});

export const adminInboxRouter = Router(); // /api/admin/inbox
adminInboxRouter.get('/', permit('dashboard.read'), async (req, res) => {
  const q = parse(tableQuery.extend({ type: z.enum(TYPES).optional() }), req.query);
  const all = await cachedInbox();
  const items = q.type ? all.filter((i) => i.type === q.type) : all;
  const rows = items.slice(offsetOf(q.cursor), offsetOf(q.cursor) + q.limit).map((i) => ({ ...i, since: iso(i.since) }));
  res.json({ counts: countsOf(all), ...page(rows, q, items.length) });
});

adminInboxRouter.post('/company_pause/:productId/seen', permit('dashboard.read'), async (req, res) => {
  const productId = String(req.params.productId);
  const c = await prisma.campaign.findFirst({ where: { productId, status: 'paused', pausedAt: { not: null } } });
  if (!c) throw notFoundError('This product is not paused.');
  const key = seenKey(productId, c.pausedAt!);
  await prisma.$transaction(async (tx) => {
    await tx.appSetting.upsert({ where: { key }, create: { key, value: req.staff!.id }, update: {} });
    await record(tx, req, { action: 'inbox.seen', entity: 'ListedProduct', entityId: productId });
  });
  res.status(204).end();
});

/** Overview-er team card: active team, opekkhay reward, ei mashe koto fee maaf ar koto reward gelo */
async function teamCard() {
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCHours(0, 0, 0, 0);
  const [activeTeams, runningCycles, pending, paid, waived] = await Promise.all([
    prisma.investorTeam.count({ where: { status: 'active' } }),
    prisma.teamCycle.count({ where: { status: 'open', team: { status: 'active' } } }),
    prisma.teamReward.aggregate({ where: { status: 'pending' }, _sum: { amountCents: true }, _count: true }),
    prisma.teamReward.aggregate({ where: { status: 'approved', decidedAt: { gte: month } }, _sum: { amountCents: true } }),
    prisma.cryptoWithdrawal.aggregate({ where: { state: 'completed', feeWaivedCents: { gt: 0n }, requestedAt: { gte: month } }, _sum: { feeWaivedCents: true } }),
  ]);
  return {
    activeTeams,
    runningCycles,
    pendingRewards: pending._count,
    pendingRewardsCents: centsToNumber(pending._sum.amountCents ?? 0n),
    rewardsPaidThisMonthCents: centsToNumber(paid._sum.amountCents ?? 0n),
    feesWaivedThisMonthCents: centsToNumber(waived._sum.feeWaivedCents ?? 0n),
    commissions: await commissionTotals(), // 0025: ei mash-e koto gelo, koto atke
  };
}

export async function dashboard() {
  const now = await clockNow();
  // "Aj" Bangladesh-er midnight theke (UTC+6, DST nai): dashboard shob shomoy Bangladesh time-e dekhay
  const BD = 6 * HOUR;
  const today = new Date(Math.floor((now.getTime() + BD) / (24 * HOUR)) * 24 * HOUR - BD);
  const sumToday = async (type: 'deposit' | 'withdrawal') =>
    (await prisma.walletTransaction.aggregate({ where: { type, status: type === 'deposit' ? 'completed' : { not: 'failed' }, createdAt: { gte: today } }, _sum: { amountCents: true } }))._sum.amountCents ?? 0n;
  // Shob ek shathe: Supabase-e protita query ~150 ms, tai ekta-r por ekta chalale dashboard dhir hoy
  const liveCampaigns = async () => {
    const campaigns = await prisma.campaign.findMany({
      where: { status: { in: ['scheduled', 'live', 'paused', 'fully_funded'] }, endsAt: { gt: now } },
      include: { product: { select: { id: true, name: true, company: { select: { name: true } } } } },
      orderBy: { endsAt: 'asc' },
    });
    const live = campaigns
      .map((c) => ({ c, status: effectiveStatus(timesOf(c), now.getTime()) }))
      .filter((x) => ['live', 'paused', 'fully_funded'].includes(x.status));
    // Shob live product-er sales status 4 query-te (product proti 3 query parallel-e pool bhorar bodole)
    const statuses = await salesStatuses(live.map(({ c }) => c.productId), now);
    const dataLate = live.flatMap(({ c }) => {
      const s = statuses.get(c.productId)!;
      return s.late ? [{ productId: c.productId, name: c.product.name, lateSince: s.expectedBy }] : [];
    });
    return { live, dataLate };
  };
  const [items, invested, investorCount, deposits, withdrawals, unanswered, confirming, { live, dataLate }, behind, check] = await Promise.all([
    cachedInbox(),
    prisma.listedInvestment.aggregate({ where: { status: { in: [...RUNNING] } }, _sum: { amountCents: true } }),
    prisma.user.count({ where: { role: 'USER', status: 'ACTIVE', accountStatus: { not: 'closed' } } }),
    sumToday('deposit'),
    sumToday('withdrawal'),
    prisma.listingQuestion.count({ where: { answeredAt: null, hiddenAt: null, askedAt: { lt: new Date(now.getTime() - 48 * HOUR) } } }),
    prisma.walletTransaction.count({ where: { type: 'deposit', status: 'pending', createdAt: { lt: new Date(Date.now() - HOUR) } } }),
    liveCampaigns(),
    cachedCompaniesBehind(now),
    lastLedgerCheck(),
  ]);
  const teams = await teamCard();
  const counts = countsOf(items);
  const oldest = items.filter((i) => i.type !== 'company_pause').sort((a, b) => a.since.getTime() - b.since.getTime())[0];
  return {
    currency: CURRENCY,
    investedNowCents: centsToNumber(invested._sum.amountCents ?? 0n),
    investorCount,
    todayDepositsCents: centsToNumber(deposits),
    todayWithdrawalsCents: centsToNumber(-withdrawals),
    waiting: {
      applications: counts.application,
      productReviews: counts.product_review,
      requests: counts.request,
      companyPauses: counts.company_pause,
      kyc: counts.kyc,
      withdrawals: counts.withdrawal,
      stuckPayouts: counts.stuck_payout,
    },
    attention: {
      dataLate,
      unansweredOver48h: unanswered,
      depositsConfirmingOver1h: confirming,
      oldestWaiting: oldest ? { kind: oldest.type, id: oldest.id, since: iso(oldest.since) } : null,
      reserveLow: check?.reserveLow ?? false,
      companiesBehind: behind.length,
      ledgerBalanced: check?.balanced ?? true,
    },
    teams, // TEAM_FEATURE_PLAN.md §15: overview card (mash-er hishab shudhu report-er jonno)
    liveCampaigns: live.slice(0, 20).map(({ c, status }) => ({
      productId: c.productId,
      name: c.product.name,
      companyName: c.product.company.name,
      status,
      poolCents: centsToNumber(c.poolCents),
      targetCapCents: centsToNumber(c.targetCapCents),
      endsAt: iso(c.endsAt),
    })),
  };
}

export const adminDashboardRouter = Router(); // /api/admin/dashboard
adminDashboardRouter.get('/', permit('dashboard.read'), async (_req, res) => {
  res.json((await cacheGetOrSet('admin:dashboard', 30, dashboard)).data);
});

/* ---------------------------------- A114 ----------------------------------- */

export const companyDashboardRouter = Router(); // /api/company/dashboard
companyDashboardRouter.get('/', async (req, res) => {
  const companyId = req.company!.id;
  const now = await clockNow();
  const products = await prisma.listedProduct.findMany({
    where: { companyId },
    include: { campaigns: { orderBy: { round: 'desc' }, take: 1 } },
    orderBy: { createdAt: 'asc' },
  });
  const ids = products.map((p) => p.id);
  const [investors, paid, questions, decided] = await Promise.all([
    prisma.listedInvestment.findMany({ where: { productId: { in: ids } }, distinct: ['userId'], select: { userId: true } }),
    prisma.listedInvestment.aggregate({ where: { productId: { in: ids }, status: 'paid_out' }, _sum: { payoutCents: true } }),
    prisma.listingQuestion.count({ where: { productId: { in: ids }, answeredAt: null, hiddenAt: null } }),
    prisma.changeRequest.findMany({
      where: { companyId, status: { in: ['approved', 'rejected'] }, decidedAt: { gt: new Date(Date.now() - 7 * 24 * HOUR) } },
      orderBy: { decidedAt: 'desc' },
      take: 10,
    }),
  ]);
  const toDo: Record<string, unknown>[] = [];
  const rows = [];
  const statusOf = new Map(products.map((p) => [p.id, p.campaigns[0] ? effectiveStatus(timesOf(p.campaigns[0]), now.getTime()) : null]));
  const isLive = (id: string) => ['live', 'paused', 'fully_funded'].includes(statusOf.get(id) ?? '');
  // Live product-er sales status ek batch-e (ager loop-e ekta ekta await, L × 3 RTT)
  const sales = await salesStatuses(products.filter((p) => isLive(p.id)).map((p) => p.id), now);
  const names = new Map(products.map((p) => [p.id, p.name]));
  for (const p of products) {
    const c = p.campaigns[0];
    const status = statusOf.get(p.id) ?? null;
    const s = sales.get(p.id);
    if (s?.expectedBy && now.getTime() >= Date.parse(s.expectedBy)) {
      toDo.push({ kind: 'sales_due', productId: p.id, text: `Send sales data for ${p.name}`, dueAt: s.expectedBy });
    }
    if (p.reviewStatus === 'changes_requested') toDo.push({ kind: 'changes_requested', productId: p.id, text: `Admin asked for changes on "${p.name}"` });
    rows.push({
      productId: p.id,
      name: p.name,
      reviewStatus: p.publishedAt && p.reviewStatus === 'draft' ? 'approved' : p.reviewStatus,
      campaignStatus: status,
      poolCents: c ? centsToNumber(c.poolCents) : 0,
      targetCapCents: c ? centsToNumber(c.targetCapCents) : null,
      endsAt: c ? iso(c.endsAt) : null,
    });
  }
  if (questions) toDo.push({ kind: 'unanswered_questions', count: questions, text: `${questions} question(s) waiting for an answer` });
  for (const r of decided) {
    const name = names.get(r.productId) ?? 'a product';
    toDo.push({ kind: 'request_decided', requestId: r.id, text: `${r.type} ${r.status} for ${name}` });
  }
  res.json({
    currency: CURRENCY,
    toDo,
    raisedCents: rows.reduce((n, r) => n + r.poolCents, 0),
    investorCount: investors.length,
    paidToInvestorsCents: centsToNumber(paid._sum.payoutCents ?? 0n),
    products: rows,
  });
});
