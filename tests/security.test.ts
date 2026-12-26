import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app, Client, PASSWORD, resetDatabase, stockUp, today } from './helpers.js';
import { lineAmounts, slice } from '../server/src/money.js';

let a: Client, a2: Client, b: Client, s: Awaited<ReturnType<Client['setup']>>;
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
beforeAll(async () => {
  await resetDatabase();
  a = await Client.register('tenant-a'); a2 = await a.user('a-approver', 'Owner'); b = await Client.register('tenant-b');
  s = await a.setup();
  await db.connect();
});
afterAll(() => db.end());

describe('money', () => {
  it('rounds half up and never loses a cent across partial slices', () => {
    expect(lineAmounts({ qty: 3, price: 0.335 }).net.toString()).toBe('1.01');
    const parts = [slice('100.00', 3, 0, 1), slice('100.00', 3, 1, 1), slice('100.00', 3, 2, 1)];
    expect(parts.reduce((x, y) => x.plus(y)).toFixed(2)).toBe('100.00');
  });
});

describe('authentication', () => {
  it('rejects anonymous, wrong password, weak password and missing CSRF', async () => {
    expect((await request(app).get('/api/v1/customers')).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/login').send({ email: 'tenant-a@test.example', password: 'nope' })).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/register').send({ organization: 'x1', company: 'y1', currency: 'USD', name: 'zz', email: 'w@test.example', password: 'short' })).status).toBe(400);
    const r = await a.agent.post('/api/v1/customers').set('X-Company-Id', a.company).send({ name: 'No token' });
    expect(r.body.error.code).toBe('CSRF');
  });
  it('sets an HttpOnly SameSite=Strict cookie and stores only its hash', async () => {
    const r = await request(app).post('/api/v1/auth/login').send({ email: 'tenant-a@test.example', password: PASSWORD });
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('SameSite=Strict');
    const token = cookie.match(/novex_session=([^;]+)/)![1];
    expect((await db.query('SELECT 1 FROM sessions WHERE token_hash=$1', [token])).rowCount).toBe(0);
  });
  it('locks the account after five bad passwords', async () => {
    await a.user('lockme', 'Viewer');
    for (let i = 0; i < 5; i++) await request(app).post('/api/v1/auth/login').send({ email: 'lockme@test.example', password: 'wrong-password' });
    expect((await request(app).post('/api/v1/auth/login').send({ email: 'lockme@test.example', password: PASSWORD })).status).toBe(401);
  });
  it('deactivating a user ends their session', async () => {
    const v = await a.user('leaver', 'Viewer');
    await a.send('put', `/admin/users/${v.me.user.id}`, { active: false }).expect(200);
    expect((await v.get('/customers')).status).toBe(401);
  });
});

describe('tenant isolation', () => {
  it('another organization cannot read, change or reference records', async () => {
    const bs = await b.setup();
    expect((await b.data('/customers')).items).toHaveLength(1);
    const forged = new Client(); Object.assign(forged, b, { company: a.company });
    expect((await forged.get('/customers')).status).toBe(403);
    expect((await b.send('put', `/customers/${s.customer}`, { name: 'Hijacked' })).status).toBe(404);
    expect((await b.send('post', '/sales/orders', { partnerId: s.customer, warehouseId: bs.warehouse, date: today, lines: [{ productId: bs.product, qty: 1, price: 1 }] })).status).toBe(404);
    expect((await b.send('put', `/admin/users/${a.me.user.id}`, { active: false })).status).toBe(404);
    expect((await b.data('/admin/users')).items.every((u: any) => !u.email.includes('tenant-a'))).toBe(true);
    const roleA = (await a.data('/admin/roles')).roles[0].id;
    expect((await b.send('post', '/admin/users', { name: 'xx', email: 'x@test.example', password: PASSWORD, roleIds: [roleA] })).status).toBe(404);
  });
  it('the database itself hides other tenants from the application role', async () => {
    expect((await db.query('SELECT count(*)::int AS n FROM partners')).rows[0].n).toBe(0);
    await expect(db.query('DELETE FROM audit_logs')).rejects.toThrow(/permission denied/);
  });
});

describe('authorization', () => {
  it('limits each role and blocks privilege escalation', async () => {
    const viewer = await a.user('viewer', 'Viewer'), clerk = await a.user('clerk', 'Sales Representative');
    expect((await viewer.send('post', '/customers', { name: 'Nope' })).status).toBe(403);
    expect((await viewer.get('/admin/users')).status).toBe(403);
    expect((await clerk.get('/accounting/journals')).status).toBe(403);
    expect((await clerk.data('/search?q=BILL')).filter((x: any) => x.type === 'bill')).toEqual([]);
    const admin = await a.post('/admin/roles', { name: 'User admin', permissions: ['admin.users'] });
    await a.post('/admin/users', { name: 'ua', email: 'ua@test.example', password: PASSWORD, roleIds: [admin.id] });
    const ua = await Client.login('ua@test.example');
    const owner = (await ua.data('/admin/roles')).roles.find((r: any) => r.name === 'Owner').id;
    expect((await ua.send('post', '/admin/users', { name: 'evil', email: 'evil@test.example', password: PASSWORD, roleIds: [owner] })).status).toBe(403);
    expect((await ua.send('post', '/admin/roles', { name: 'super', permissions: ['accounting.approve'] })).status).toBe(403);
    expect((await ua.send('put', `/admin/users/${a.me.user.id}`, { password: 'takeover-password' })).status).toBe(403);
  });
});

describe('input handling', () => {
  it('treats SQL and script text as data and rejects bad values', async () => {
    const evil = `'; DROP TABLE partners; --<script>alert(1)</script>`;
    await a.post('/customers', { name: evil });
    expect((await a.data(`/customers?q=${encodeURIComponent("'; DROP")}&sort=name;DROP&size=100000`)).items[0].name).toBe(evil);
    expect((await a.get('/customers/not-a-uuid')).status).toBe(404);
    for (const qty of [-1, 0, 1e20, 0.00001, 'x']) {
      expect((await a.send('post', '/sales/quotations', { partnerId: s.customer, date: today, lines: [{ productId: s.product, qty, price: 1 }] })).status).toBe(400);
    }
    const bad = await a.agent.post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{oops');
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toContain('at ');
  });
  it('sends security headers', async () => {
    const r = await request(app).get('/health');
    expect(r.headers['content-security-policy']).toContain("script-src 'self'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('duplicates and concurrency', () => {
  it('replays a repeated request instead of doing it twice', async () => {
    const first = await a.send('post', '/customers', { name: 'Once Only' }, 'key-1');
    const again = await a.send('post', '/customers', { name: 'Once Only' }, 'key-1');
    expect(again.body.data).toEqual(first.body.data);
    expect((await a.send('post', '/customers', { name: 'Different' }, 'key-1')).status).toBe(409);
    const burst = await Promise.all(Array.from({ length: 8 }, () => a.send('post', '/customers', { name: 'Burst' }, 'key-2')));
    expect(burst.every((r) => r.status === 200)).toBe(true);
    expect((await a.data('/customers?q=Burst')).total).toBe(1);
  });
  it('parallel orders cannot oversell, and parallel payments cannot overpay', async () => {
    await stockUp(a, a2, s, 10, 10);
    const orders = await Promise.all(Array.from({ length: 8 }, () =>
      a.send('post', '/sales/orders', { partnerId: s.customer, warehouseId: s.warehouse, date: today, lines: [{ productId: s.product, qty: 3, price: 20 }] })));
    expect(orders.filter((r) => r.status === 200)).toHaveLength(3);
    const order = orders.find((r) => r.status === 200)!.body.data;
    const line = (await a.data(`/sales/orders/${order.id}`)).lines[0].id;
    const deliveries = await Promise.all([1, 2, 3].map(() => a.send('post', `/sales/orders/${order.id}/deliver`, { date: today, lines: [{ lineId: line, qty: 3 }] })));
    expect(deliveries.filter((r) => r.status === 200)).toHaveLength(1);
    const inv = await a.post(`/sales/orders/${order.id}/invoice`, { date: today });
    const bank = await a.account('bank');
    const pays = await Promise.all([1, 2, 3, 4].map(() => a.send('post', '/payments', { direction: 'in', partnerId: s.customer, accountId: bank, date: today, allocations: [{ docId: inv.id, amount: 60 }] })));
    expect(pays.filter((r) => r.status === 200)).toHaveLength(1);
    await a.reconciled();
  });
});

describe('database guarantees', () => {
  it('refuses unbalanced or edited journals even from raw SQL', async () => {
    const org = (await db.query("SELECT org_id FROM users WHERE email='tenant-a@test.example'")).rows[0].org_id;
    const run = async (sql: string) => {
      await db.query('BEGIN');
      try { await db.query("SELECT set_config('app.org',$1,true)", [org]); await db.query(sql); await db.query('COMMIT'); }
      catch (e) { await db.query('ROLLBACK'); throw e; }
    };
    await expect(run(`INSERT INTO journal_entries (company_id, number, entry_date, memo, source_type, created_by, status)
      VALUES ('${a.company}', 'RAW-1', current_date, 'x', 'raw', gen_random_uuid(), 'posted')`)).rejects.toThrow(/does not balance/);
    await expect(run('UPDATE journal_entries SET memo = \'edited\' WHERE status = \'posted\'')).rejects.toThrow(/immutable/);
    await expect(run('DELETE FROM journal_lines')).rejects.toThrow(/immutable/);
    await expect(run('UPDATE products SET stock_qty = -1')).rejects.toThrow(/check constraint/);
  });
});
