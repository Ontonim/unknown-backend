/**
 * Investor team check (TEAM_FEATURE_PLAN.md, dhap 1). SHUDHU khali local database:
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5599/teams_test npx tsx scripts/e2e-teams.ts
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

const url = process.env.DATABASE_URL ?? '';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error('This check writes test data, so it only runs on a local DATABASE_URL.');
  process.exit(1);
}
process.env.DIRECT_URL = url;
process.env.REDIS_URL = '';
process.env.NODE_ENV = 'test';

type Json = any;
type Reply = { status: number; body: Json };
type Person = { id: string; username: string; mobile: string; token: string };

async function main() {
  const { prisma } = await import('../src/lib/prisma.js');
  const { createApp } = await import('../src/app.js');
  const { signAccessToken } = await import('../src/lib/tokens.js');
  const { onAccountStopped } = await import('../src/modules/teams/service.js');

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const log = (m: string) => console.log(`  ok  ${m}`);
  const tag = randomUUID().slice(0, 6);
  let n = 0;

  async function person(kyc: 'approved' | 'not_started' = 'approved'): Promise<Person> {
    n += 1;
    const username = `t${tag}_${n}`;
    const mobile = `+88017${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    const u = await prisma.user.create({
      data: { publicId: String(Math.floor(1e9 + Math.random() * 9e9)), username, passwordHash: 'x', mobile, role: 'USER', status: 'ACTIVE', kycStatus: kyc },
    });
    return { id: u.id, username, mobile, token: signAccessToken(u.id, 'USER', undefined as unknown as string) };
  }
  async function call(method: string, path: string, who: Person | null, body?: unknown): Promise<Reply> {
    const form = body instanceof FormData;
    const res = await fetch(base + path, {
      method,
      headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...(body && !form ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
    });
    const text = await res.text();
    let json: Json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, body: json };
  }
  async function expect(status: number, code: string | null, method: string, path: string, who: Person | null, body?: unknown) {
    const r = await call(method, path, who, body);
    assert.equal(r.status, status, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
    if (code) assert.equal(String(r.body.error.code).toLowerCase(), code);
    return r.body;
  }
  const newTeam = async (who: Person, slug: string) => expect(201, null, 'POST', '/api/teams', who, { name: `Team ${slug}`, slug });
  /** Invite + accept */
  async function join(team: string, by: Person, who: Person) {
    const q = await expect(201, null, 'POST', `/api/teams/${team}/invites`, by, { username: who.username });
    const id = q.invites.find((i: Json) => i.username === who.username).id;
    await expect(200, null, 'POST', `/api/teams/join-requests/${id}/accept`, who);
  }
  const count = async (slug: string) => {
    const t = await prisma.investorTeam.findUniqueOrThrow({ where: { slug }, include: { members: true } });
    assert.equal(t.memberCount, t.members.length, 'memberCount matches');
    return t.memberCount;
  };
  const notices = (who: Person, type: string) => prisma.notification.findMany({ where: { userId: who.id, type } });
  const roleOf = async (who: Person) => (await prisma.teamMember.findUnique({ where: { userId: who.id } }))?.role ?? null;

  const [lead, mod, a, b, c, stranger] = [await person(), await person(), await person(), await person(), await person(), await person()];
  const A = `alpha-${tag}`;
  const B = `beta-${tag}`;

  console.log('\nOpen a team');
  await expect(401, null, 'GET', '/api/teams/me', null);
  await expect(403, 'kyc_required', 'POST', '/api/teams', await person('not_started'), { name: 'Nope team', slug: `no-${tag}` });
  await expect(422, 'validation_failed', 'POST', '/api/teams', lead, { name: 'x', slug: 'Bad Slug' });
  await expect(422, 'validation_failed', 'POST', '/api/teams', lead, { name: 'Reserved', slug: 'admin' });
  assert.equal((await expect(200, null, 'GET', `/api/teams/check-slug?slug=${A}`, lead)).available, true);
  const made = await newTeam(lead, A);
  assert.equal(made.myRole, 'leader');
  assert.equal((await expect(200, null, 'GET', `/api/teams/check-slug?slug=${A}`, stranger)).available, false);
  await expect(409, 'slug_taken', 'POST', '/api/teams', stranger, { name: 'Copy', slug: A });
  await expect(409, 'already_in_team', 'POST', '/api/teams', lead, { name: 'Second', slug: `two-${tag}` });
  log('needs identity check, unique username, one team each');

  console.log('\nInvite');
  let found = (await expect(200, null, 'POST', `/api/teams/${A}/search`, lead, { q: mod.mobile })).found;
  assert.deepEqual(found, { username: mod.username, status: 'free' });
  assert.equal((await expect(200, null, 'POST', `/api/teams/${A}/search`, lead, { q: mod.mobile.slice(0, 11) })).found, null);
  await expect(403, 'forbidden', 'POST', `/api/teams/${A}/search`, stranger, { q: mod.mobile });
  await expect(422, 'validation_failed', 'POST', `/api/teams/${A}/invites`, lead, { username: mod.mobile });
  await join(A, lead, mod);
  assert.equal((await notices(mod, 'team_invite')).length, 1);
  found = (await expect(200, null, 'POST', `/api/teams/${A}/search`, lead, { q: mod.username })).found;
  assert.equal(found.status, 'in_this_team');
  await expect(409, 'investor_in_team', 'POST', `/api/teams/${A}/invites`, lead, { username: mod.username });
  log('whole mobile number or username, only the username shown, not if already in a team');

  const q1 = await expect(201, null, 'POST', `/api/teams/${A}/invites`, lead, { username: a.username });
  await expect(409, 'already_invited', 'POST', `/api/teams/${A}/invites`, lead, { username: a.username });
  const old = q1.invites.find((i: Json) => i.username === a.username).id;
  const ttl = (await prisma.teamJoinRequest.findUniqueOrThrow({ where: { id: old } })).expiresAt.getTime() - Date.now();
  assert.ok(ttl > 23.9 * 3_600_000 && ttl <= 24 * 3_600_000);
  await prisma.teamJoinRequest.update({ where: { id: old }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await expect(409, 'request_gone', 'POST', `/api/teams/join-requests/${old}/accept`, a);
  await expect(404, null, 'POST', `/api/teams/join-requests/${old}/accept`, stranger);
  await expect(201, null, 'POST', `/api/teams/${A}/invites`, lead, { username: a.username });
  log('an invite ends after 24 hours and can be sent again');

  console.log('\nMany teams, one choice');
  await newTeam(stranger, B);
  await expect(201, null, 'POST', `/api/teams/${B}/invites`, stranger, { username: a.username });
  const mine = await expect(200, null, 'GET', '/api/teams/me', a);
  assert.equal(mine.invites.length, 2);
  await Promise.all(mine.invites.map((i: Json) => call('POST', `/api/teams/join-requests/${i.id}/accept`, a))).then((rs) => {
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], JSON.stringify(rs));
  });
  const after = await expect(200, null, 'GET', '/api/teams/me', a);
  assert.ok(after.team);
  assert.equal(after.invites.length, 0);
  assert.equal((await count(A)) + (await count(B)), 4);
  log('accepting two at the same moment joins exactly one; the other invite is cancelled');
  if (after.team.slug === B) {
    await expect(204, null, 'POST', '/api/teams/leave', a);
    await join(A, lead, a);
  }

  console.log('\nAsk to join');
  await expect(201, null, 'POST', `/api/teams/${A}/join-requests`, b);
  await expect(409, 'already_requested', 'POST', `/api/teams/${A}/join-requests`, b);
  await expect(403, 'forbidden', 'GET', `/api/teams/${A}/queue`, a);
  const ask = (await expect(200, null, 'GET', `/api/teams/${A}/queue`, lead)).requests[0];
  await expect(403, 'forbidden', 'POST', `/api/teams/join-requests/${ask.id}/approve`, b);
  await expect(409, 'request_gone', 'POST', `/api/teams/join-requests/${ask.id}/accept`, b);
  await expect(200, null, 'POST', `/api/teams/join-requests/${ask.id}/approve`, lead);
  assert.equal(await roleOf(b), 'member');
  await expect(201, null, 'POST', `/api/teams/${A}/join-requests`, c);
  const ask2 = (await expect(200, null, 'GET', `/api/teams/${A}/queue`, lead)).requests[0];
  await expect(200, null, 'POST', `/api/teams/join-requests/${ask2.id}/reject`, lead);
  assert.equal(await roleOf(c), null);
  assert.equal((await notices(c, 'team_request_rejected')).length, 1);
  log('an investor cannot approve themselves; approve and reject tell them');

  console.log('\nRoles and privacy');
  await expect(403, 'forbidden', 'PATCH', `/api/teams/${A}/members/${mod.username}`, a, { role: 'moderator' });
  await expect(200, null, 'PATCH', `/api/teams/${A}/members/${mod.username}`, lead, { role: 'moderator' });
  await expect(409, 'moderator_limit', 'PATCH', `/api/teams/${A}/members/${a.username}`, lead, { role: 'moderator' });
  await expect(403, 'forbidden', 'DELETE', `/api/teams/${A}/members/${lead.username}`, mod);
  await expect(403, 'forbidden', 'PATCH', `/api/teams/${A}`, mod, { name: 'Mine now' });
  assert.equal((await expect(200, null, 'GET', `/api/teams/${A}`, c)).members, null);
  await expect(200, null, 'PATCH', `/api/teams/${A}`, lead, { memberVisibility: 'private' });
  const seen = (await expect(200, null, 'GET', `/api/teams/${A}`, a)).members.map((m: Json) => m.username).sort();
  assert.deepEqual(seen, [lead.username, a.username].sort());
  const page = JSON.stringify(await expect(200, null, 'GET', `/api/teams/${A}`, lead));
  assert.ok(!page.includes(b.mobile) && !page.includes(b.id) && !/cents|amount|balance/i.test(page));
  log('permissions hold; hidden members stay hidden; no phone, id or money in the answer');

  console.log('\nLogo');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const form = (data: Buffer) => { const f = new FormData(); f.set('logo', new Blob([new Uint8Array(data)]), 'logo.png'); return f; };
  await expect(403, 'forbidden', 'PUT', `/api/teams/${A}/logo`, a, form(png));
  await expect(422, 'validation_failed', 'PUT', `/api/teams/${A}/logo`, lead, form(Buffer.from('<svg onload="x"></svg>')));
  const withLogo = await expect(200, null, 'PUT', `/api/teams/${A}/logo`, lead, form(png));
  const logo = await fetch(base + new URL(withLogo.logoUrl).pathname);
  assert.equal(logo.status, 200);
  assert.equal(logo.headers.get('content-type'), 'image/png');
  log('leader only, real images only, then it loads');

  console.log('\nLeave, remove, leader change');
  await expect(200, null, 'DELETE', `/api/teams/${A}/members/${b.username}`, mod);
  await expect(201, null, 'POST', `/api/teams/${B}/join-requests`, b);
  log('a removed member can ask another team at once');
  await expect(204, null, 'POST', '/api/teams/leave', lead);
  assert.equal(await roleOf(mod), 'leader');
  assert.equal(await roleOf(lead), null);
  assert.equal(await count(A), 2);
  assert.equal((await notices(mod, 'team_leader_changed')).length, 1);
  log('the leader leaves: the moderator leads');

  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: mod.id }, data: { accountStatus: 'frozen' } });
    await onAccountStopped(tx, mod.id, 'frozen');
  });
  assert.equal(await roleOf(a), 'leader');
  assert.equal(await roleOf(mod), 'member');
  await expect(403, 'account_frozen', 'POST', `/api/teams/${A}/invites`, mod, { username: c.username });
  log('the leader is frozen: the oldest member leads, and a frozen account cannot manage');

  await expect(200, null, 'GET', `/api/teams/${A}`, a);
  await expect(204, null, 'POST', '/api/teams/leave', a);
  const closed = await prisma.investorTeam.findUniqueOrThrow({ where: { slug: A } });
  assert.equal(closed.status, 'closed');
  assert.equal(await prisma.teamMember.count({ where: { teamId: closed.id } }), 0);
  await expect(404, null, 'GET', `/api/teams/${A}`, a);
  log('nobody left who can lead: the team closes');

  console.log('\nAccount closed by an admin');
  await prisma.$transaction((tx) => onAccountStopped(tx, stranger.id, 'closed'));
  assert.equal(await roleOf(stranger), null);
  log('they leave their team');

  console.log('\nAll team checks passed.');
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
