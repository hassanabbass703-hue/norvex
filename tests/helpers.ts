import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { expect } from 'vitest';
import { createApp } from '../server/src/app.js';
import { migrate } from '../server/src/migrate.js';

export async function resetDatabase() {
  const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await c.connect();
  if (!(await c.query('SELECT current_database() AS d')).rows[0].d.endsWith('_test')) throw new Error('Tests only run against a *_test database');
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await c.end();
  await migrate(process.env.MIGRATION_DATABASE_URL!);
}
export const app = createApp('does-not-exist');
export const today = new Date().toISOString().slice(0, 10);
export const PASSWORD = 'correct-horse-battery';

export class Client {
  agent = request.agent(app);
  csrf = ''; company = ''; me: any;
  async load() {
    const r = await this.agent.get('/api/v1/auth/me');
    this.me = r.body.data; this.csrf = this.me.csrf; this.company ||= this.me.companies[0].id;
    return this;
  }
  static async register(tag: string) {
    const c = new Client();
    const r = await c.agent.post('/api/v1/auth/register').send({ organization: `Org ${tag}`, company: `Co ${tag}`, currency: 'USD', name: `Owner ${tag}`, email: `${tag}@test.example`, password: PASSWORD });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return c.load();
  }
  static async login(email: string, password = PASSWORD) {
    const c = new Client();
    const r = await c.agent.post('/api/v1/auth/login').send({ email, password });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return c.load();
  }
  get(path: string) { return this.agent.get(`/api/v1${path}`).set('X-Company-Id', this.company); }
  send(method: 'post' | 'put', path: string, body: object = {}, key: string = randomUUID()) {
    return this.agent[method](`/api/v1${path}`).set('X-Company-Id', this.company).set('X-CSRF-Token', this.csrf).set('Idempotency-Key', key).send(body);
  }
  async post(path: string, body: object = {}) {
    const r = await this.send('post', path, body);
    expect(r.status, `POST ${path}: ${JSON.stringify(r.body)}`).toBe(200);
    return r.body.data;
  }
  async data(path: string) {
    const r = await this.get(path);
    expect(r.status, `GET ${path}: ${JSON.stringify(r.body)}`).toBe(200);
    return r.body.data;
  }
  async user(tag: string, roleName: string) {
    const { roles } = await this.data('/admin/roles');
    const email = `${tag}@test.example`;
    await this.post('/admin/users', { name: tag, email, password: PASSWORD, roleIds: [roles.find((r: any) => r.name === roleName).id] });
    return Client.login(email);
  }
  async account(key: string): Promise<string> {
    return (await this.data('/accounting/accounts')).find((a: any) => a.system_key === key || a.code === key).id;
  }
  async reconciled() {
    const r = await this.data('/reports/integrity');
    expect(r.checks.filter((c: any) => !c.ok)).toEqual([]);
    expect((await this.data('/reports/balance-sheet')).balanced).toBe(true);
  }
  async setup() {
    const customer = (await this.post('/customers', { name: 'Acme Buyer' })).id;
    const supplier = (await this.post('/suppliers', { name: 'Parts Supplier' })).id;
    const product = (await this.post('/products', { sku: 'W-1', name: 'Widget', salePrice: 20, purchasePrice: 10, taxRate: 10 })).id;
    const warehouse = (await this.data('/warehouses'))[0].id;
    return { customer, supplier, product, warehouse };
  }
}
/** Purchase order, second-user approval and full receipt. */
export async function stockUp(owner: Client, approver: Client, s: { supplier: string; product: string; warehouse: string }, qty: number, price: number) {
  const po = await owner.post('/purchasing/orders', { partnerId: s.supplier, warehouseId: s.warehouse, date: today, lines: [{ productId: s.product, qty, price, taxRate: 10 }] });
  await approver.post(`/purchasing/orders/${po.id}/approve`);
  const full = await owner.data(`/purchasing/orders/${po.id}`);
  await owner.post(`/purchasing/orders/${po.id}/receive`, { date: today, lines: [{ lineId: full.lines[0].id, qty }] });
  return { po, lineId: full.lines[0].id };
}
