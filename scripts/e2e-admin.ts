/**
 * Admin + company app (docs/admin/backend-docs 00-04), Phase 1-4. `e2e-api.ts` theke chole, shudhu local DB.
 */
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { opsChecks } from './e2e-admin-ops';

type Json = any;
type Opts = { token?: string; body?: unknown; headers?: Record<string, string> };
export type AdminContext = {
  base: string;
  call: (method: string, path: string, opts?: Opts) => Promise<{ status: number; body: Json }>;
  expect: (status: number, code: string | null, method: string, path: string, opts?: Opts) => Promise<{ body: Json }>;
  approvedInvestor: (name: string) => Promise<{ id: string; token: string }>;
};

const log = (m: string) => console.log(`  ✓ ${m}`);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export async function adminChecks({ base, call, expect, approvedInvestor }: AdminContext) {
  const { prisma } = await import('../src/lib/prisma.js');
  const { createInvite } = await import('../src/modules/staff/auth.js');
  const { totpAt } = await import('../src/modules/staff/totp.js');
  const { notifyHooks } = await import('../src/modules/vestora/core/notify.js');
  const { runLifecycleTick } = await import('../src/modules/staff/requests.js');
  const { runDataLateTick } = await import('../src/modules/staff/content.js');

  const mails: { to: string; subject: string; text: string }[] = [];
  notifyHooks.email = (m: { to: string; subject: string; text: string }) => void mails.push(m);
  const linkTo = (email: string) => mails.filter((m) => m.to === email).map((m) => /\/invite\/(\S+)/.exec(m.text)?.[1]).filter(Boolean).at(-1)!;
  const run = randomUUID().slice(0, 8);
  const email = (name: string) => `${name}-${run}@staff.test`;
  const password = `Staff-${run}-passphrase`;

  console.log('\nAdmin app: Phase 1 (staff login, permission, audit)');

  // Invite -> password -> prothom code -> session
  async function accept(token: string) {
    const shown = (await expect(200, null, 'GET', `/api/staff/invites/${token}`)).body;
    await expect(422, 'validation_failed', 'POST', `/api/staff/invites/${token}/accept`, { body: { password: 'short' } });
    const setup = (await expect(200, null, 'POST', `/api/staff/invites/${token}/accept`, { body: { password } })).body;
    const session = (await expect(200, null, 'POST', '/api/staff/auth/2fa', { body: { challengeToken: setup.challengeToken, code: totpAt(setup.totpSecret) } })).body;
    return { shown, secret: setup.totpSecret as string, token: session.accessToken as string, refresh: session.refreshToken as string, user: session.user };
  }

  const first = await prisma.staffUser.create({ data: { kind: 'admin', name: 'Arif', email: email('arif') } });
  const { token: firstInvite } = await prisma.$transaction((tx) => createInvite(tx, first.id, null));
  const arif = await accept(firstInvite);
  assert.equal(arif.user.status, 'active');
  assert.deepEqual(arif.user.permissions, ['*']);
  await expect(404, 'invite_not_found', 'GET', `/api/staff/invites/${firstInvite}`);
  const admin = { token: arif.token };
  assert.equal((await expect(200, null, 'GET', '/api/staff/me', admin)).body.email, email('arif'));

  const login = (body: object) => call('POST', '/api/staff/auth/login', { body });
  assert.equal((await login({ portal: 'admin', email: email('arif'), password: 'wrong-password-1' })).body.error.code, 'invalid_credentials');
  assert.equal((await login({ portal: 'admin', email: email('nobody'), password })).body.error.code, 'invalid_credentials');
  assert.equal((await login({ portal: 'company', email: email('arif'), password })).body.error.code, 'wrong_portal');
  const challenge = (await login({ portal: 'admin', email: email('arif'), password })).body;
  const wrongCode = await call('POST', '/api/staff/auth/2fa', { body: { challengeToken: challenge.challengeToken, code: '000000' } });
  assert.deepEqual([wrongCode.status, wrongCode.body.error.attemptsLeft], [401, 4]);

  const refreshed = (await expect(200, null, 'POST', '/api/staff/auth/refresh', { body: { refreshToken: arif.refresh } })).body;
  admin.token = refreshed.accessToken;
  const stepUp = async (token: string, secret: string) =>
    (await expect(200, null, 'POST', '/api/staff/auth/step-up', { token, body: { code: totpAt(secret) } })).body.stepUpToken as string;
  const invite = { email: email('rina'), name: 'Rina' };
  await expect(403, 'step_up_required', 'POST', '/api/admin/admins/invites', { ...admin, body: invite });
  const proof = { 'step-up-token': await stepUp(admin.token, arif.secret) };
  await expect(201, null, 'POST', '/api/admin/admins/invites', { ...admin, headers: proof, body: invite });
  await expect(409, 'email_in_use', 'POST', '/api/admin/admins/invites', { ...admin, headers: proof, body: invite });
  await expect(422, 'cannot_suspend_self', 'PATCH', `/api/admin/admins/${first.id}`, { ...admin, headers: proof, body: { status: 'suspended', reason: 'x' } });
  // Refresh token dubar = shob session shesh
  const second = (await login({ portal: 'admin', email: email('arif'), password })).body;
  const other = (await expect(200, null, 'POST', '/api/staff/auth/2fa', { body: { challengeToken: second.challengeToken, code: totpAt(arif.secret) } })).body;
  await expect(200, null, 'POST', '/api/staff/auth/refresh', { body: { refreshToken: other.refreshToken } });
  await expect(401, 'unauthenticated', 'POST', '/api/staff/auth/refresh', { body: { refreshToken: other.refreshToken } });
  await expect(401, 'unauthenticated', 'GET', '/api/staff/me', admin);
  const again = (await login({ portal: 'admin', email: email('arif'), password })).body;
  admin.token = (await expect(200, null, 'POST', '/api/staff/auth/2fa', { body: { challengeToken: again.challengeToken, code: totpAt(arif.secret) } })).body.accessToken;
  const adminStep = async () => ({ 'step-up-token': await stepUp(admin.token, arif.secret) });
  log('A1-A13: invite, TOTP, wrong password/portal, refresh reuse, step-up');

  console.log('\nAdmin app: Phase 2 (application, company, file, team)');

  const contact = email('nadia');
  const applicationBody = {
    company: { name: `SunHarvest ${run}`, country: 'BD', registrationNumber: `C-${run}`, website: `https://sun-${run}.example`, sector: 'energy', annualRevenueBand: '1m_5m', raiseBand: '250k_1m' },
    contact: { fullName: 'Nadia Karim', jobTitle: 'CEO', email: contact, phone: '+8801712345678' },
    confirmedAuthorised: true,
    acceptedTerms: true,
  };
  const sent = (await expect(201, null, 'POST', '/v1/companies/applications', { body: applicationBody })).body;
  const queue = (await expect(200, null, 'GET', `/api/admin/applications?q=${run}`, admin)).body;
  assert.deepEqual([queue.total, queue.data[0].status], [1, 'received']);
  await expect(200, null, 'POST', `/api/admin/applications/${sent.applicationId}/request-info`, { ...admin, body: { message: 'Please send the website again.' } });
  const resent = (await expect(201, null, 'POST', '/v1/companies/applications', { body: applicationBody })).body;
  assert.equal(resent.applicationId, sent.applicationId);
  const detail = (await expect(200, null, 'GET', `/api/admin/applications/${sent.applicationId}`, admin)).body;
  assert.deepEqual([detail.status, detail.duplicates, Boolean(detail.infoRequest.answeredAt)], ['received', [], true]);
  const approved = (await expect(200, null, 'POST', `/api/admin/applications/${sent.applicationId}/approve`, { ...admin, body: { ownerEmail: contact, ownerName: 'Nadia Karim' } })).body;
  await expect(409, 'already_decided', 'POST', `/api/admin/applications/${sent.applicationId}/reject`, { ...admin, body: { reason: 'x' } });
  const companyId = approved.company.id as string;

  const nadia = await accept(linkTo(contact));
  assert.deepEqual([nadia.user.kind, nadia.user.companyRole, nadia.user.company.id], ['company_user', 'owner', companyId]);
  const owner = { token: nadia.token };
  await expect(403, 'forbidden', 'GET', '/api/admin/companies', owner);
  await expect(422, 'act_as_company_required', 'GET', '/api/company/profile', admin);
  const acting = { token: admin.token, headers: { 'act-as-company': companyId } };
  assert.equal((await expect(200, null, 'GET', '/api/company/profile', acting)).body.id, companyId);
  await expect(403, 'forbidden', 'PATCH', '/api/company/profile', { ...owner, body: { verified: true } });

  async function upload(token: string, purpose: string, name: string, data: Buffer) {
    const form = new FormData();
    form.set('purpose', purpose);
    form.set('file', new Blob([new Uint8Array(data)]), name);
    const r = await fetch(`${base}/api/company/files`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': `10.9.${randomInt(1, 250)}.${randomInt(1, 250)}` }, body: form });
    return { status: r.status, body: (await r.json()) as Json };
  }
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const logo = await upload(owner.token, 'logo', 'logo.png', png);
  assert.equal(logo.status, 201, JSON.stringify(logo.body));
  assert.equal((await upload(owner.token, 'document', 'x.pdf', png)).status, 422);
  const doc = await upload(owner.token, 'document', 'reg.pdf', Buffer.from('%PDF-1.4 test'));
  const profile = (await expect(200, null, 'PATCH', '/api/company/profile', {
    ...owner,
    body: { about: 'Solar power.', logoFileId: logo.body.id, documents: [{ fileId: doc.body.id, title: 'Registration' }] },
  })).body;
  assert.deepEqual([profile.about, profile.documents], ['Solar power.', [{ fileId: doc.body.id, title: 'Registration' }]]);
  assert.equal((await fetch(`${base}/api/public-files/${logo.body.id}`)).status, 200);
  assert.equal((await fetch(`${base}/api/public-files/${doc.body.id}`)).status, 404);

  const memberMail = email('rahim');
  await expect(201, null, 'POST', '/api/company/team/invites', { ...owner, body: { email: memberMail, name: 'Rahim', role: 'member' } });
  const rahim = await accept(linkTo(memberMail));
  const member = { token: rahim.token };
  await expect(403, 'forbidden', 'POST', '/api/company/team/invites', { ...member, body: { email: email('x'), name: 'X', role: 'member' } });
  await expect(422, 'cannot_remove_self', 'DELETE', `/api/company/team/${nadia.user.id}`, owner);
  await expect(422, 'last_owner', 'PATCH', `/api/company/team/${nadia.user.id}`, { ...owner, body: { role: 'member' } });
  await expect(404, 'not_found', 'DELETE', `/api/company/team/${first.id}`, owner);
  const admins = (await expect(200, null, 'GET', '/api/admin/companies?limit=100', admin)).body;
  assert.ok(admins.total >= 1);
  log('A16-A33: application, approve, profile, file, team, permission');

  console.log('\nAdmin app: Phase 3 (product, campaign, request)');

  const draft = (await expect(201, null, 'POST', '/api/company/products', { ...member, body: { name: `Solar kit ${run}` } })).body;
  assert.deepEqual([draft.reviewStatus, draft.campaign], ['draft', null]);
  const product = `/api/company/products/${draft.id}`;
  await expect(403, 'forbidden', 'POST', `${product}/submit`, member);
  const missing = await call('POST', `${product}/submit`, owner);
  assert.ok(missing.status === 422 && missing.body.error.fields.risks);
  const endsAt = new Date(Date.now() + 20 * DAY).toISOString();
  await expect(200, null, 'PATCH', product, {
    ...member,
    body: {
      category: 'energy', description: 'A small solar kit.', plans: ['high_risk', 'low_risk'], investorSharePercent: 40,
      limits: { minInvestmentCents: 5000, maxInvestmentCents: 500_000 }, forecast: { minPercent: 4, maxPercent: 7 },
      metrics: { priceCents: 500, marginPercent: 18, stockInMarket: 100 }, risks: [{ text: 'Prices may rise.' }],
      campaign: { targetCapCents: 5_000_000, startsAt: new Date(Date.now() - 3 * DAY).toISOString(), endsAt },
    },
  });
  assert.equal((await expect(200, null, 'POST', `${product}/submit`, owner)).body.reviewStatus, 'in_review');
  await expect(409, 'in_review', 'PATCH', product, { ...member, body: { description: 'changed' } });
  await expect(200, null, 'POST', `/api/admin/products/${draft.id}/request-changes`, { ...admin, body: { comments: [{ field: 'description', message: 'Say more.' }] } });
  await expect(200, null, 'PATCH', product, { ...member, body: { description: 'A small solar kit sold in 40 shops.' } });
  await expect(200, null, 'POST', `${product}/submit`, owner);
  const live = (await expect(200, null, 'POST', `/api/admin/products/${draft.id}/approve`, { ...admin, body: {} })).body;
  assert.deepEqual([live.reviewStatus, live.campaign.status], ['approved', 'live']);
  const gated = await call('PATCH', product, { ...owner, body: { limits: { maxInvestmentCents: 800_000 } } });
  assert.deepEqual([gated.status, gated.body.error.code, Object.keys(gated.body.error.fields)], [409, 'needs_request', ['limits.maxInvestmentCents']]);

  assert.equal((await expect(200, null, 'POST', `${product}/campaign/pause`, { ...owner, body: { reason: 'Stock check.' } })).body.campaign.status, 'paused');
  const resume = (await expect(202, null, 'POST', `${product}/campaign/resume`, { ...owner, body: { reason: 'Done.' } })).body;
  const twice = await call('POST', `${product}/campaign/resume`, { ...owner, body: { reason: 'Again.' } });
  assert.deepEqual([twice.status, twice.body.error.code, twice.body.error.id], [409, 'request_pending', resume.id]);
  await expect(200, null, 'POST', `/api/admin/requests/${resume.id}/approve`, { ...admin, body: {} });
  await expect(409, 'already_decided', 'POST', `/api/admin/requests/${resume.id}/approve`, { ...admin, body: {} });
  const terms = (await expect(202, null, 'POST', `${product}/requests`, { ...owner, body: { type: 'change_terms', changes: { 'limits.maxInvestmentCents': 800_000 }, reason: 'More demand.' } })).body;
  assert.deepEqual(terms.current, { 'limits.maxInvestmentCents': 500_000 });
  await expect(403, 'step_up_required', 'POST', `/api/admin/requests/${terms.id}/approve`, { ...admin, body: {} });
  await expect(200, null, 'POST', `/api/admin/requests/${terms.id}/approve`, { ...admin, headers: await adminStep(), body: {} });
  assert.equal((await expect(200, null, 'GET', product, owner)).body.limits.maxInvestmentCents, 800_000);
  const second_ = (await expect(202, null, 'POST', `${product}/requests`, { ...owner, body: { type: 'close', reason: 'Maybe.' } })).body;
  await expect(204, null, 'DELETE', `/api/company/requests/${second_.id}`, owner);
  assert.ok((await expect(200, null, 'GET', '/api/admin/products?reviewStatus=approved&limit=100', admin)).body.data.some((p: Json) => p.id === draft.id));
  log('A34-A48: draft, review, needs_request, pause, resume/change_terms request');

  console.log('\nAdmin app: Phase 4 (sales, correction, unit value, content)');

  // Campaign ar investment-ke pichone niye jai, jate sesh howa period thake
  const thisHour = Math.floor(Date.now() / HOUR) * HOUR;
  const startsAt = new Date(thisHour - 72 * HOUR);
  await prisma.campaign.updateMany({ where: { productId: draft.id }, data: { startsAt } });
  await prisma.unitValueFormula.updateMany({ where: { productId: draft.id }, data: { effectiveFrom: startsAt } });
  const investor = await approvedInvestor('Admin Phase Investor');
  await prisma.investorWallet.upsert({ where: { userId: investor.id }, create: { userId: investor.id, availableCents: 1_000_000n }, update: { availableCents: 1_000_000n } });
  await expect(201, null, 'POST', '/api/investments', {
    token: investor.token,
    headers: { 'idempotency-key': randomUUID() },
    body: { productSlug: draft.slug, plan: 'high_risk', lockDays: 1, amountCents: 400_000, autoRenew: false, acceptedRisk: true },
  });
  const investment = await prisma.listedInvestment.findFirstOrThrow({ where: { userId: investor.id, productId: draft.id } });
  const createdAt = new Date(thisHour - 30 * HOUR);
  await prisma.listedInvestment.update({ where: { id: investment.id }, data: { createdAt, maturesAt: new Date(createdAt.getTime() + DAY) } });

  const period = (hoursAgo: number) => new Date(thisHour - hoursAgo * HOUR).toISOString().replace('.000Z', 'Z');
  const sale = { unitsSold: 10, revenueCents: 5000, profitCents: 1000, stockInMarket: 90 };
  const put = (hoursAgo: number | string, body: object = sale) =>
    call('PUT', `${product}/sales/${typeof hoursAgo === 'number' ? period(hoursAgo) : hoursAgo}`, { ...member, body });
  assert.equal((await put(0)).body.error.code, 'period_in_future');
  assert.equal((await put(new Date(thisHour - 90 * 60_000).toISOString())).body.error.code, 'period_not_aligned');
  assert.equal((await put(5, { ...sale, unitsSold: -1 })).status, 422);
  // CSV: ek bhul row shoho
  const csv = ['period,unitsSold,revenue,profit,stockInMarket'];
  for (let h = 72; h >= 2; h--) csv.push(`${period(h).slice(0, 16)},10,50.00,10.00,90`);
  csv.push(`${period(1).slice(0, 16)},10,12x,10.00,90`);
  const form = new FormData();
  form.set('file', new Blob([csv.join('\n')]), 'sales.csv');
  const preview = (await (await fetch(`${base}${product}/sales/import`, { method: 'POST', headers: { authorization: `Bearer ${member.token}`, 'x-forwarded-for': '10.8.1.1' }, body: form })).json()) as Json;
  assert.deepEqual([preview.summary.new, preview.summary.errors], [71, 1], JSON.stringify(preview.summary));
  const committed = (await expect(200, null, 'POST', `${product}/sales/import/${preview.importId}/commit`, member)).body;
  assert.ok(committed.committedAt);
  const spike = await put(1, { ...sale, revenueCents: 40_000 });
  assert.equal(spike.body.flag.code, 'unusual_value', JSON.stringify(spike.body));
  const released = (await expect(200, null, 'POST', `/api/admin/products/${draft.id}/sales/${period(1)}/release`, { ...admin, body: { reason: 'Checked.' } })).body;
  assert.equal(released.releasedBy.name, 'Arif');
  const sales = (await expect(200, null, 'GET', `${product}/sales`, member)).body;
  assert.deepEqual([sales.total, sales.status.late, sales.data[0].period], [72, false, period(1)]);

  await expect(200, null, 'POST', `/api/admin/test/investments/${investment.id}/mature`, admin);
  const paid = await prisma.listedInvestment.findUniqueOrThrow({ where: { id: investment.id } });
  assert.equal(paid.status, 'paid_out');
  assert.equal((await put(10, { ...sale, profitCents: 2000 })).body.error.code, 'period_locked');

  const change = { type: 'correction', changes: { period: period(10), profitCents: 5000 }, reason: 'A shop reported late.' };
  const request = (await expect(202, null, 'POST', `${product}/requests`, { ...owner, body: change })).body;
  const dry = (await expect(200, null, 'GET', `/api/admin/requests/${request.id}/preview`, admin)).body;
  assert.deepEqual([dry.underpaid.count, dry.investmentsAffected], [1, 1], JSON.stringify(dry));
  assert.equal((await prisma.listedInvestment.findUniqueOrThrow({ where: { id: investment.id } })).payoutCents, paid.payoutCents, 'preview kichu bodlay na');
  await expect(200, null, 'POST', `/api/admin/requests/${request.id}/approve`, { ...admin, headers: await adminStep(), body: {} });
  const corrected = await prisma.listedInvestment.findUniqueOrThrow({ where: { id: investment.id } });
  assert.equal(Number(corrected.payoutCents! - paid.payoutCents!), dry.underpaid.totalCents);
  assert.equal((await expect(200, null, 'GET', `/api/admin/requests/${request.id}`, admin)).body.settlement.underpaid.count, 1);

  const formula = (await expect(200, null, 'GET', `${product}/unit-value-formula`, member)).body;
  assert.deepEqual([formula.type, formula.interval], ['profit_based', '1h']);
  const next = { type: 'revenue_based', interval: '1h' };
  const drawn = (await expect(200, null, 'POST', `/api/admin/products/${draft.id}/unit-value-formula/preview`, { ...admin, body: next })).body;
  assert.equal(drawn.current.length, drawn.proposed.length);
  await expect(422, 'validation_failed', 'PUT', `/api/admin/products/${draft.id}/unit-value-formula`, { ...admin, headers: await adminStep(), body: { ...next, effectiveFrom: period(48), reason: 'x' } });
  await expect(200, null, 'PUT', `/api/admin/products/${draft.id}/unit-value-formula`, { ...admin, headers: await adminStep(), body: { ...next, reason: 'Profit is late.' } });

  const candles = (await expect(200, null, 'GET', `${product}/candles`, member)).body as Json[];
  const used = candles.find((c) => c.usedInPayouts)!;
  assert.ok(used, 'payout-e laga candle');
  const url = `/api/admin/products/${draft.id}/candles/${used.t}`;
  const edit = { o: used.o, h: used.c + 1, l: Math.min(used.o, used.c), c: used.c + 0.5, reason: 'Late report.' };
  const tried = (await expect(200, null, 'PUT', url, { ...admin, body: { ...edit, dryRun: true } })).body;
  assert.ok(tried.candlesChanged > 0);
  await expect(422, 'validation_failed', 'PUT', url, { ...admin, headers: await adminStep(), body: edit });
  const edited = (await expect(200, null, 'PUT', url, { ...admin, headers: await adminStep(), body: { ...edit, settlePayouts: false } })).body;
  assert.deepEqual([edited.source, edited.c], ['manual', edit.c]);
  await expect(200, null, 'POST', `/api/admin/products/${draft.id}/unit-value/recalculate`, { ...admin, headers: await adminStep(), body: { from: used.t, to: used.t, reason: 'Undo.', settlePayouts: false } });
  assert.equal(await prisma.candleOverride.count({ where: { productId: draft.id } }), 0);
  assert.equal((await expect(200, null, 'POST', `/api/admin/test/products/${draft.id}/generate-sales`, { ...admin, body: { days: 3, averageRevenueCents: 5000 } })).body.created, 0);
  log('A50-A62, A106: sales, CSV, flag, lock, correction settlement, formula, candle');

  await expect(204, null, 'PUT', `/api/watchlist/${draft.slug}`, { token: investor.token });
  const posted = (await expect(201, null, 'POST', `${product}/updates`, { ...member, body: { title: 'New shop', body: 'We opened a new shop this week.' } })).body;
  const patched = (await expect(200, null, 'PATCH', `${product}/updates/${posted.id}`, { ...member, body: { title: 'New shop in Sylhet' } })).body;
  assert.ok(patched.editedAt);
  const asked = (await expect(201, null, 'POST', `/api/products/${draft.slug}/questions`, { token: investor.token, body: { body: 'Where is it made, please?' } })).body;
  const questions = (await expect(200, null, 'GET', '/api/company/questions?status=unanswered', member)).body;
  assert.equal(questions.data[0].id, asked.id);
  const answer = `/api/company/questions/${asked.id}/answer`;
  await expect(201, null, 'POST', answer, { ...member, body: { body: 'In our Sylhet factory.' } });
  await expect(409, 'already_answered', 'POST', answer, { ...member, body: { body: 'In our Sylhet factory.' } });
  assert.ok((await expect(200, null, 'PATCH', answer, { ...member, body: { body: 'In Sylhet, since 2024.' } })).body.answer.editedAt);
  await expect(204, null, 'POST', `/api/admin/content/answer/${asked.id}/hide`, { ...admin, body: { reason: 'Wrong.' } });
  await expect(204, null, 'POST', `/api/admin/content/update/${posted.id}/hide`, { ...admin, body: { reason: 'Wrong.' } });
  const shown = (await expect(200, null, 'GET', `/api/products/${draft.slug}/questions`, { token: investor.token })).body;
  assert.equal(shown.data[0].answer, null);
  assert.equal((await expect(200, null, 'GET', `/api/products/${draft.slug}/updates`, { token: investor.token })).body.data.length, 0);
  await runDataLateTick();
  log('A63-A66: update, question, answer, hide');

  // Close, lifecycle, suspend, audit
  await expect(422, 'validation_failed', 'POST', `${product}/campaign/close`, { ...acting, body: { reason: 'x', confirmName: 'wrong' } });
  const close = { reason: 'Round over.', confirmName: draft.name };
  await expect(403, 'step_up_required', 'POST', `${product}/campaign/close`, { ...acting, body: close });
  const closed = (await expect(200, null, 'POST', `${product}/campaign/close`, { token: admin.token, headers: { ...acting.headers, ...(await adminStep()) }, body: close })).body;
  assert.equal(closed.campaign.status, 'closed');
  await runLifecycleTick();
  await expect(200, null, 'POST', `/api/admin/companies/${companyId}/suspend`, { ...admin, body: { reason: 'Check.' } });
  await expect(401, 'unauthenticated', 'GET', '/api/company/profile', owner);
  await expect(403, 'company_suspended', 'PATCH', '/api/company/profile', { ...acting, body: { about: 'x' } });

  const mine = (await expect(200, null, 'GET', `/api/admin/audit-log?companyId=${companyId}&limit=100`, admin)).body;
  assert.ok(mine.total > 20);
  assert.ok(mine.data.some((e: Json) => e.actor.onBehalfOf?.id === companyId));
  const exported = await fetch(`${base}/api/admin/audit-log?format=csv`, { headers: { authorization: `Bearer ${admin.token}`, 'x-forwarded-for': '10.7.1.1' } });
  assert.ok(exported.status === 200 && (await exported.text()).startsWith('at,actor,'));
  const seen = (await expect(200, null, 'GET', '/api/company/audit-log?limit=100', acting)).body;
  assert.ok(seen.data.every((e: Json) => e.companyId === companyId && (e.actor.kind !== 'admin' || e.ip === null)));
  log('A14, A15, A26, A49: close, suspend, audit log');

  await opsChecks({ base, call, expect, approvedInvestor }, { admin, adminStep, companyId, secret: arif.secret, adminMail: email('arif') });
}
