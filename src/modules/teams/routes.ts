/** /api/teams (investor) ar /api/team-logos (login chhara). Plan: TEAM_FEATURE_PLAN.md, dhap 1. */
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { acting } from '../../lib/actAs';
import { prisma } from '../../lib/prisma';
import { authenticate, requireRole } from '../../middleware/auth';
import { makeLimiter } from '../../middleware/rateLimit';
import { notWhileActing } from '../auth/actAs';
import { ApiError, notFoundError, parse, validationError } from '../vestora/core/errors';
import { deleteFile, saveFile } from '../vestora/core/storage';
import { readMultipart, sniffFile } from '../vestora/core/upload';
import { isReservedSlug, LOGO_MAX_BYTES, SLUG } from './rules';
import {
  answerJoin, assertNotFrozen, closeMyTeam, createTeam, invite, leaveTeam, removeMember, requestToJoin,
  searchInvestor, setLogo, setModerator, slugFree, teamQueue, teamView, transferLeadership, updateTeam,
} from './service';
import { creditPreview } from './cycles';
import { myBenefits } from './benefits';
import { myRewards } from './rewards';
import { milestonesView } from './recruit';
import { myCommissions, referralsView } from './commission';
import { cycleHistory, cycleView, leaderboard, myTeamsWithCycle, remind } from './progress';
import { CURRENCY, centsToNumber } from '../../lib/cents';

export const teamsRouter = Router();
teamsRouter.use(authenticate, requireRole('USER'));

/** Likhte hole: admin act-as kore na, ar account chalu thakte hobe (team chhara chhara) */
const writer: RequestHandler = async (req, _res, next) => {
  if (acting()) throw notWhileActing();
  if (!(req.method === 'POST' && req.path === '/leave')) await assertNotFrozen(req.auth!.id);
  next();
};
const limit = (prefix: string, points: number, durationSec: number) =>
  makeLimiter({ prefix: `team-${prefix}`, points, durationSec, key: (req) => req.auth!.id });
// Mobile diye khoja: onek number pore dekha jabe na
const searchLimit = limit('search', 30, 600);
const createLimit = limit('create', 5, 3600);
const joinLimit = limit('join', 20, 600);
const remindLimit = limit('remind', 30, 3600);

/* -------------------------------- input -------------------------------- */

const SLUG_HELP = 'Use 3 to 30 small letters, numbers, - or _.';
export const slugField = z
  .string({ error: 'Enter a team username.' })
  .trim()
  .toLowerCase()
  .regex(SLUG, SLUG_HELP)
  .refine((s) => !isReservedSlug(s), 'Choose another username.');
export const nameField = z.string({ error: 'Enter a team name.' }).trim().min(3, 'Use at least 3 characters.').max(40, 'Use 40 characters or fewer.');
export const descriptionField = z.string().trim().max(300, 'Use 300 characters or fewer.');

const createBody = z.object({ name: nameField, slug: slugField, description: descriptionField.default('') });
const patchBody = z
  .object({ name: nameField, slug: slugField, description: descriptionField, memberVisibility: z.enum(['public', 'members', 'private']), hideOnBoard: z.boolean({ error: 'Choose on or off.' }) })
  .partial()
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Nothing to change.');
export const who = (message: string) => z.string({ error: message }).trim().min(3, message).max(40, message);
const searchBody = z.object({ q: who('Enter a full mobile number or username.') });
const nameBody = z.object({ username: who('Choose an investor.') });
const roleBody = z.object({ role: z.enum(['moderator', 'member']) });
const slugOf = (raw: unknown) => {
  const s = String(raw).toLowerCase();
  if (!SLUG.test(s)) throw notFoundError('We could not find that team.');
  return s;
};

/* ---------------------------- fixed addresses --------------------------- */

teamsRouter.get('/me', async (req, res) => {
  res.json(await myTeamsWithCycle(req.auth!.id));
});

/** Live rank (dhap 2): puron kora cycle, tarpor cholte thaka cycle-er % */
teamsRouter.get('/leaderboard', async (req, res) => {
  const { limit } = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }), req.query);
  res.json(await leaderboard(req.auth!.id, limit));
});

/** Dhap 3: product page-er "Team early access" ar withdraw-er "Team benefit" */
/** Dhap 4: amar team reward-er bhag, opekkhay ar paoa */
teamsRouter.get('/rewards/mine', async (req, res) => {
  res.json(await myRewards(req.auth!.id));
});

/** Commission (0025): nijer referral link, ke ke eshechhe, koto pelam */
teamsRouter.get('/referrals', async (req, res) => {
  res.json(await referralsView(req.auth!.id));
});

teamsRouter.get('/commissions/mine', async (req, res) => {
  res.json(await myCommissions(req.auth!.id, req.query));
});

/** Team-er chhoto khobor (progress, rank, shubidha, early access) on/off. Dorkari khobor shob shomoy ashe. */
teamsRouter.get('/notification-settings', async (req, res) => {
  const s = await prisma.notificationSettings.findUnique({ where: { userId: req.auth!.id }, select: { teams: true } });
  res.json({ teams: s?.teams ?? true });
});

teamsRouter.put('/notification-settings', writer, async (req, res) => {
  const { teams } = parse(z.object({ teams: z.boolean({ error: 'Choose on or off.' }) }), req.body);
  const userId = req.auth!.id;
  const s = await prisma.notificationSettings.upsert({ where: { userId }, create: { userId, teams }, update: { teams }, select: { teams: true } });
  res.json({ teams: s.teams });
});

teamsRouter.get('/benefits', async (req, res) => {
  res.json(await myBenefits(req.auth!.id));
});

/** Invest screen: "ei invest team-e $X obodan rakhbe". lockHours = invest theke payout porjonto */
teamsRouter.get('/credit-preview', async (req, res) => {
  const q = parse(
    z.object({
      amountCents: z.coerce.number({ error: 'Enter an amount.' }).int('Enter an amount.').positive('Enter an amount.').max(1_000_000_000_000, 'That amount is too large.'),
      lockHours: z.coerce.number({ error: 'Enter the lock time.' }).positive('Enter the lock time.').max(24 * 3650, 'That lock time is too long.'),
    }),
    req.query,
  );
  const p = await creditPreview(req.auth!.id, BigInt(q.amountCents), q.lockHours);
  res.json({ ...p, currency: CURRENCY, amountCents: q.amountCents, creditCents: centsToNumber(p.creditCents) });
});

teamsRouter.get('/check-slug', async (req, res) => {
  const { slug } = parse(z.object({ slug: slugField }), req.query);
  res.json({ available: await slugFree(slug) });
});

teamsRouter.post('/', writer, createLimit, async (req, res) => {
  res.status(201).json(await createTeam(req.auth!.id, parse(createBody, req.body)));
});

teamsRouter.post('/leave', writer, async (req, res) => {
  await leaveTeam(req.auth!.id);
  res.status(204).end();
});

for (const answer of ['approve', 'reject', 'accept', 'decline', 'cancel'] as const) {
  teamsRouter.post(`/join-requests/:id/${answer}`, writer, async (req, res) => {
    res.json(await answerJoin(String(req.params.id), req.auth!.id, answer));
  });
}

/* ------------------------------- one team ------------------------------- */

teamsRouter.get('/:slug', async (req, res) => {
  res.json(await teamView(slugOf(req.params.slug), req.auth!.id));
});

teamsRouter.patch('/:slug', writer, async (req, res) => {
  res.json(await updateTeam(slugOf(req.params.slug), req.auth!.id, parse(patchBody, req.body)));
});

const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' } as const;

function imageExt(data: Buffer): keyof typeof TYPES | null {
  const known = sniffFile(data);
  if (known) return known.ext === 'pdf' ? null : known.ext;
  return data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP' ? 'webp' : null;
}

teamsRouter.put('/:slug/logo', writer, async (req, res) => {
  const tooLarge = () => new ApiError(413, 'file_too_large', 'The logo is too large.', { fields: { logo: 'Choose an image of 2 MB or less.' } });
  const form = await readMultipart(req, { field: 'logo', maxBodyBytes: LOGO_MAX_BYTES + 64 * 1024, tooLarge });
  const file = form.get('logo');
  if (!file || typeof file === 'string') throw validationError({ logo: 'Choose an image.' });
  const data = Buffer.from(await file.arrayBuffer());
  if (data.length > LOGO_MAX_BYTES) throw tooLarge();
  const ext = imageExt(data);
  if (!ext) throw validationError({ logo: 'Use a PNG, JPEG or WebP image.' });
  const { old, view } = await setLogo(slugOf(req.params.slug), req.auth!.id, async (teamId) => {
    const key = `teams/${teamId}/${randomUUID()}.${ext}`;
    await saveFile(key, data);
    return { key, type: TYPES[ext] };
  });
  if (old) await deleteFile(old).catch(() => undefined);
  res.json(view);
});

teamsRouter.post('/:slug/close', writer, async (req, res) => {
  await closeMyTeam(slugOf(req.params.slug), req.auth!.id);
  res.status(204).end();
});

teamsRouter.get('/:slug/cycle', async (req, res) => {
  res.json(await cycleView(slugOf(req.params.slug), req.auth!.id));
});

/** Dhap 5: ke kake anlo (leader, moderator). Recruit bondho thakle { enabled: false } */
teamsRouter.get('/:slug/milestones', async (req, res) => {
  res.json(await milestonesView(slugOf(req.params.slug), req.auth!.id));
});

teamsRouter.get('/:slug/cycles', async (req, res) => {
  res.json(await cycleHistory(slugOf(req.params.slug), req.auth!.id));
});

teamsRouter.get('/:slug/queue', async (req, res) => {
  res.json(await teamQueue(slugOf(req.params.slug), req.auth!.id));
});

// POST: mobile number address-e (log-e) jay na
teamsRouter.post('/:slug/search', writer, searchLimit, async (req, res) => {
  res.json(await searchInvestor(slugOf(req.params.slug), req.auth!.id, parse(searchBody, req.body).q));
});

// Invite-er shongkhya shima nai; shudhu username ney (number diye khoja shudhu search-e)
teamsRouter.post('/:slug/invites', writer, async (req, res) => {
  res.status(201).json(await invite(slugOf(req.params.slug), req.auth!.id, parse(nameBody, req.body).username));
});

teamsRouter.post('/:slug/join-requests', writer, joinLimit, async (req, res) => {
  res.status(201).json(await requestToJoin(slugOf(req.params.slug), req.auth!.id));
});

teamsRouter.delete('/:slug/members/:username', writer, async (req, res) => {
  res.json(await removeMember(slugOf(req.params.slug), req.auth!.id, String(req.params.username)));
});

// Pichhiye thaka member-ke, ekjon-ke din-e ekbar (dhap 2)
teamsRouter.post('/:slug/members/:username/remind', writer, remindLimit, async (req, res) => {
  res.json(await remind(slugOf(req.params.slug), req.auth!.id, String(req.params.username)));
});

teamsRouter.patch('/:slug/members/:username', writer, async (req, res) => {
  const { role } = parse(roleBody, req.body);
  res.json(await setModerator(slugOf(req.params.slug), req.auth!.id, String(req.params.username), role === 'moderator'));
});

teamsRouter.post('/:slug/leader', writer, async (req, res) => {
  res.json(await transferLeadership(slugOf(req.params.slug), req.auth!.id, parse(nameBody, req.body).username));
});

/* --------------------------------- logo --------------------------------- */

export const teamLogosRouter = Router();

teamLogosRouter.get('/:id', async (req, res) => {
  const t = await prisma.investorTeam.findUnique({ where: { id: String(req.params.id) }, select: { logoKey: true, logoType: true, status: true } });
  const full = t?.logoKey && t.status === 'active' ? path.resolve(env.FILES_DIR, t.logoKey) : null;
  if (!full || !existsSync(full)) throw notFoundError('That file is not available.');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.set('Cache-Control', 'public, max-age=86400');
  res.type(t!.logoType!);
  createReadStream(full).pipe(res);
});
