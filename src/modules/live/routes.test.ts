import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { subscribe } from '../../lib/live';
import { audiencesFor, describe, liveAfterWrite } from './routes';

test('live: topic and product from the path', () => {
  assert.deepEqual(describe('/api/admin/products/abc/approve'), { topic: 'products', productId: 'abc' });
  assert.deepEqual(describe('/api/company/products/p1?x=1'), { topic: 'products', productId: 'p1' });
  assert.deepEqual(describe('/api/withdrawals'), { topic: 'withdrawals' });
  assert.deepEqual(describe('/api/admin/test/investments/i1/mature'), { topic: 'investments' });
});

const staff = (kind: 'admin' | 'company', companyId: string | null = null) => ({ kind, companyId }) as never;

test('live: a company change reaches its company, admins and the market', async () => {
  const r = await audiencesFor({ originalUrl: '/api/company/products/p1', body: {}, staff: staff('company', 'co1') } as never);
  assert.deepEqual(r.rooms.sort(), ['company:co1', 'market', 'staff']);
  assert.equal(r.productId, 'p1');
});

test('live: an admin acting as a company reaches that company', async () => {
  const r = await audiencesFor({ originalUrl: '/api/company/products/p1/submit', body: {}, staff: staff('admin'), company: { id: 'co2' } } as never);
  assert.ok(r.rooms.includes('company:co2'));
});

test("live: an investor's own wallet change stays private", async () => {
  const r = await audiencesFor({ originalUrl: '/api/withdrawals', body: {}, auth: { id: 'u1', role: 'USER' } } as never);
  assert.deepEqual(r.rooms.sort(), ['investor:u1', 'staff']);
});

test('live: an investment reaches the market too, so the raised amount moves', async () => {
  const r = await audiencesFor({ originalUrl: '/api/investments', body: {}, auth: { id: 'u1', role: 'USER' } } as never);
  assert.ok(r.rooms.includes('market'));
});

test('live: an admin change to one investor reaches that investor only', async () => {
  const r = await audiencesFor({ originalUrl: '/api/admin/investors/u9/freeze', body: {}, staff: staff('admin') } as never);
  assert.deepEqual(r.rooms.sort(), ['investor:u9', 'staff']);
});

test('live: a new investor sign-up reaches admins only', () => {
  const got: string[] = [];
  const stopStaff = subscribe(['staff'], (e) => got.push(`staff:${e.type}`));
  const stopMarket = subscribe(['market'], (e) => got.push(`market:${e.type}`));
  const run = (url: string, status: number) => {
    const res = Object.assign(new EventEmitter(), { statusCode: status });
    liveAfterWrite({ method: 'POST', originalUrl: url } as never, res as never, () => {});
    res.emit('finish');
  };
  run('/api/auth/register', 201);
  run('/api/auth/otp/verify', 200);
  run('/api/auth/login', 200); // sign-in is quiet
  run('/api/auth/register', 409); // failed: nothing
  stopStaff();
  stopMarket();
  // Ditiyo sign-up ek second-er moddhe: coalesce hoye janala shesh-e jay (stop-er pore), tai ekhane ekta
  assert.deepEqual(got, ['staff:signups']);
});
