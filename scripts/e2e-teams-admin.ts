/**
 * Admin-er investor team page-er check. SHUDHU local test database:
 *
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5599/teams_test npx tsx scripts/e2e-teams-admin.ts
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
type Person = { id: string; username: string; token: string };

async function main() {
  const { prisma } = await import('../src/lib/prisma.js');
  const { createApp } = await import('../src/app.js');
  const { signAccessToken } = await import('../src/lib/tokens.js');
  const { staffSession } = await import('./staff-session.js');

  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const log = (m: string) => console.log(`  ok  ${m}`);
  const tag = randomUUID().slice(0, 6);
  let n = 0;

  async function person(): Promise<Person> {
    n += 1;
    const username = `a${tag}_${n}`;
    const u = await prisma.user.create({
      data: { publicId: String(Math.floor(1e9 + Math.random() * 9e9)), username, passwordHash: 'x', mobile: `+88018${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, role: 'USER', status: 'ACTIVE', kycStatus: 'approved' },
    });
    return { id: u.id, username, token: signAccessToken(u.id, 'USER', undefined as unknown as string) };
  }
  async function call(method: string, path: string, token: string | null, body?: unknown, code = false) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...(code ? { 'step-up-token': 'test-step-up' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
  }
  async function expect(status: number, errorCode: string | null, method: string, path: string, token: string | null, body?: unknown, code = false): Promise<Json> {
    const r = await call(method, path, token, body, code);
    assert.equal(r.status, status, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
    if (errorCode) assert.equal(r.body.error.code, errorCode);
    return r.body;
  }

  const admin = await staffSession(prisma, { name: 'Team Admin' });
  const company = await staffSession(prisma, { name: 'Company person', kind: 'company_user', companyRole: 'owner' });
  const [lead, a, b, c, d] = [await person(), await person(), await person(), await person(), await person()];
  const slug = `adm-${tag}`;
  const reason = 'E2E check';
  const A = '/api/admin/teams';
  const audits = (action: string) => prisma.auditLog.findMany({ where: { action, entity: 'InvestorTeam', entityId: id } });

  await expect(201, null, 'POST', '/api/teams', lead.token, { name: `Admin ${tag}`, slug });
  const id = (await prisma.investorTeam.findUniqueOrThrow({ where: { slug } })).id;
  for (const p of [a, b]) {
    await expect(201, null, 'POST', `/api/teams/${slug}/join-requests`, p.token);
    const ask = (await expect(200, null, 'GET', `/api/teams/${slug}/queue`, lead.token)).requests[0];
    await expect(200, null, 'POST', `/api/teams/join-requests/${ask.id}/approve`, lead.token);
  }

  console.log('\nWho can see it');
  await expect(401, null, 'GET', A, null);
  await expect(401, null, 'GET', A, lead.token);
  await expect(403, 'forbidden', 'GET', A, company.token);
  await expect(404, 'not_found', 'GET', `${A}/nope`, admin.token);
  log('admins only: not an investor, not a company');

  console.log('\nList');
  for (const q of [slug, `@${slug}`, `Admin ${tag}`, a.username]) {
    const found = await expect(200, null, 'GET', `${A}?q=${encodeURIComponent(q)}`, admin.token);
    assert.deepEqual(found.data.map((t: Json) => t.id), [id], q);
  }
  const row = (await expect(200, null, 'GET', `${A}?q=${slug}`, admin.token)).data[0];
  assert.equal(row.memberCount, 3);
  assert.equal(row.leader.username, lead.username);
  for (const sort of ['name', '-memberCount', '-investedNowCents', 'createdAt']) await expect(200, null, 'GET', `${A}?sort=${sort}&status=active&limit=1`, admin.token);
  assert.equal((await expect(200, null, 'GET', `${A}?q=${slug}&waiting=yes`, admin.token)).total, 0);
  await expect(201, null, 'POST', `/api/teams/${slug}/join-requests`, c.token);
  assert.equal((await expect(200, null, 'GET', `${A}?q=${slug}&waiting=yes`, admin.token)).data[0].waitingRequests, 1);
  const sum = await expect(200, null, 'GET', `${A}/summary`, admin.token);
  assert.ok(sum.activeTeams >= 1 && sum.members >= 3 && sum.waitingRequests >= 1);
  log('search by team or member, sort, filter, totals');

  console.log('\nJoin requests and invites');
  let t = await expect(200, null, 'GET', `${A}/${id}`, admin.token);
  assert.deepEqual(t.members.map((m: Json) => m.role), ['leader', 'member', 'member']);
  const ask = t.open[0];
  await expect(422, 'validation_failed', 'POST', `${A}/${id}/requests/${ask.id}/approve`, admin.token, {});
  await expect(404, 'not_found', 'POST', `${A}/${id}/requests/${ask.id}/cancel`, admin.token, { reason });
  t = await expect(200, null, 'POST', `${A}/${id}/requests/${ask.id}/approve`, admin.token, { reason });
  assert.equal(t.memberCount, 4);
  assert.equal((await prisma.notification.count({ where: { userId: c.id, type: 'team_request_approved' } })), 1);
  await expect(409, 'request_gone', 'POST', `${A}/${id}/requests/${ask.id}/reject`, admin.token, { reason });
  await expect(422, 'validation_failed', 'POST', `${A}/${id}/invites`, admin.token, { username: 'nobody-here', reason });
  await expect(409, 'investor_in_team', 'POST', `${A}/${id}/invites`, admin.token, { username: a.username, reason });
  t = await expect(201, null, 'POST', `${A}/${id}/invites`, admin.token, { username: `@${d.username}`, reason });
  assert.equal(t.open[0].kind, 'invite');
  assert.equal(t.memberCount, 4); // invite shudhu pathay, dhokay na
  t = await expect(200, null, 'POST', `${A}/${id}/requests/${t.open[0].id}/cancel`, admin.token, { reason });
  assert.equal(t.open.length, 0);
  log('approve, and invite (the investor still decides), each with a reason');

  console.log('\nEdit');
  await expect(422, 'validation_failed', 'PATCH', `${A}/${id}`, admin.token, { name: 'No reason' });
  await expect(422, 'validation_failed', 'PATCH', `${A}/${id}`, admin.token, { slug: 'admin', reason });
  await expect(422, 'validation_failed', 'PATCH', `${A}/${id}`, admin.token, { name: `Admin ${tag}`, reason });
  t = await expect(200, null, 'PATCH', `${A}/${id}`, admin.token, { name: `Fixed ${tag}`, memberVisibility: 'private', reason });
  assert.equal(t.name, `Fixed ${tag}`);
  const other = await person();
  await expect(201, null, 'POST', '/api/teams', other.token, { name: 'Other', slug: `oth-${tag}` });
  await expect(409, 'slug_taken', 'PATCH', `${A}/${id}`, admin.token, { slug: `oth-${tag}`, reason });
  const [log1] = await audits('investor_team.edit');
  assert.equal(log1!.reason, reason);
  assert.deepEqual((log1!.changes as Json[]).map((x) => x.field).sort(), ['memberVisibility', 'name']);
  log('name, username, privacy; the audit log keeps what changed and why');

  console.log('\nMembers');
  t = await expect(200, null, 'POST', `${A}/${id}/members/${a.id}/role`, admin.token, { role: 'moderator', reason });
  assert.equal(t.members[1].username, a.username);
  await expect(409, 'moderator_limit', 'POST', `${A}/${id}/members/${b.id}/role`, admin.token, { role: 'moderator', reason });
  await expect(409, 'is_leader', 'POST', `${A}/${id}/members/${lead.id}/role`, admin.token, { role: 'member', reason });
  await expect(404, 'not_found', 'POST', `${A}/${id}/members/${other.id}/remove`, admin.token, { reason });
  t = await expect(200, null, 'POST', `${A}/${id}/members/${b.id}/make-leader`, admin.token, { reason });
  assert.equal(t.leader.username, b.username);
  t = await expect(200, null, 'POST', `${A}/${id}/members/${b.id}/remove`, admin.token, { reason });
  assert.equal(t.leader.username, a.username); // moderator nije theke leader
  assert.equal(t.memberCount, 3);
  assert.equal(await prisma.teamMember.count({ where: { teamId: id } }), 3);
  await prisma.user.update({ where: { id: c.id }, data: { accountStatus: 'frozen' } });
  await expect(409, 'member_not_active', 'POST', `${A}/${id}/members/${c.id}/make-leader`, admin.token, { reason });
  t = await expect(200, null, 'POST', `${A}/${id}/members/${lead.id}/remove`, admin.token, { reason });
  await expect(409, 'no_one_to_lead', 'POST', `${A}/${id}/members/${a.id}/remove`, admin.token, { reason });
  assert.equal((await prisma.teamMember.count({ where: { teamId: id, role: 'leader' } })), 1);
  log('roles, new leader, remove; a removed leader is replaced, and never by a frozen account');

  console.log('\nActivity');
  const ev = await expect(200, null, 'GET', `${A}/${id}/events?limit=3`, admin.token);
  assert.equal(ev.data.length, 3);
  assert.ok(ev.nextCursor && ev.total > 3);
  assert.equal(ev.data[0].type, 'removed');
  assert.deepEqual([ev.data[0].actor.kind, ev.data[0].actor.name, ev.data[0].investor.username], ['admin', 'Team Admin', lead.username]);
  log('newest first, with who did it');

  console.log('\nClose');
  await expect(403, 'step_up_required', 'POST', `${A}/${id}/close`, admin.token, { reason });
  t = await expect(200, null, 'POST', `${A}/${id}/close`, admin.token, { reason }, true);
  assert.equal(t.status, 'closed');
  assert.equal(t.members.length, 0);
  assert.equal(await prisma.notification.count({ where: { userId: a.id, type: 'team_closed' } }), 1);
  await expect(404, 'not_found', 'PATCH', `${A}/${id}`, admin.token, { name: 'Again', reason });
  await expect(200, null, 'GET', `${A}/${id}`, admin.token);
  assert.equal((await audits('investor_team.close')).length, 1);
  log('needs a code; members are told; the history stays');

  console.log('\nAll admin team checks passed.');
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
