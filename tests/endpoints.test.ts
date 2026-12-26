/** Covers the endpoints the workflow, security and suggestion tests do not reach. */
import { beforeAll, describe, expect, it } from 'vitest';
import { Client, PASSWORD, resetDatabase, stockUp, today } from './helpers.js';

let owner: Client, second: Client, s: Awaited<ReturnType<Client['setup']>>;
beforeAll(async () => {
  await resetDatabase();
  owner = await Client.register('ep');
  second = await owner.user('second', 'Owner');
  s = await owner.setup();
});
const rows = async (path: string) => (await owner.data(path)).items as any[];
const line = (extra = {}) => ({ productId: s.product, qty: 2, price: 20, taxRate: 10, ...extra });
const reason = { reason: 'Not needed' };

describe('master data and administration', () => {
  it('updates customers and suppliers', async () => {
    for (const [path, id] of [['/customers', s.customer], ['/suppliers', s.supplier]]) {
      const r = await owner.send('put', `${path}/${id}`, { name: 'Renamed partner', phone: '123' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((await rows(path)).find((p) => p.id === id).name).toBe('Renamed partner');
    }
  });
  it('creates companies, branches, accounts and saves settings', async () => {
    await owner.post('/admin/companies', { name: 'Second Co', currency: 'PKR' });
    await owner.post('/admin/branches', { name: 'North branch' });
    await owner.post('/accounting/accounts', { code: '6999', name: 'Sundries', type: 'expense' });
    const r = await owner.send('put', '/admin/company', { discountLimit: 15 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await owner.data('/auth/me')).companies.length).toBe(2);
  });
});

describe('rejections', () => {
  it('rejects a quotation, request, order, expense and adjustment', async () => {
    const quote = await owner.post('/sales/quotations', { partnerId: s.customer, date: today, lines: [line({ discount: 50 })] });
    const pr = await owner.post('/purchasing/requests', { date: today, lines: [line()] });
    const po = await owner.post('/purchasing/orders', { partnerId: s.supplier, warehouseId: s.warehouse, date: today, lines: [line()] });
    const expense = await owner.post('/expenses', { accountId: await owner.account('6999'), description: 'Taxi fare', amount: 12, date: today });
    const adj = await owner.post('/inventory/requests', { kind: 'adjustment', productId: s.product, warehouseId: s.warehouse, qty: 1, unitCost: 5, reason: 'Found one' });
    for (const [path, id] of [['/sales/quotations', quote.id], ['/purchasing/requests', pr.id], ['/purchasing/orders', po.id], ['/expenses', expense.id], ['/inventory/adjustments', adj.id]]) {
      expect((await owner.send('post', `${path}/${id}/reject`, reason)).status, `own ${path}`).toBe(403);
      await second.post(`${path}/${id}/reject`, reason);
    }
  });
});

describe('lists and document detail', () => {
  it('opens every document list and each document type', async () => {
    await stockUp(owner, second, s, 10, 10);
    const so = await owner.post('/sales/orders', { partnerId: s.customer, warehouseId: s.warehouse, date: today, lines: [line()] });
    const soLine = (await owner.data(`/sales/orders/${so.id}`)).lines[0].id;
    await owner.post(`/sales/orders/${so.id}/deliver`, { date: today, lines: [{ lineId: soLine, qty: 2 }] });
    const inv = await owner.post(`/sales/orders/${so.id}/invoice`, { date: today });
    const invLine = (await owner.data(`/sales/invoices/${inv.id}`)).lines[0].id;
    await owner.post(`/sales/invoices/${inv.id}/credit`, { date: today, lines: [{ lineId: invLine, qty: 1 }] });
    const po = (await rows('/purchasing/orders')).find((o) => o.status !== 'rejected');
    const poLine = (await owner.data(`/purchasing/orders/${po.id}`)).lines[0].id;
    const bill = await owner.post(`/purchasing/orders/${po.id}/bill`, { date: today, supplierRef: 'S-1', lines: [{ lineId: poLine, qty: 10 }] });
    const billLine = (await owner.data(`/purchasing/bills/${bill.id}`)).lines[0].id;
    await owner.post(`/purchasing/bills/${bill.id}/debit`, { date: today, lines: [{ lineId: billLine, qty: 1 }] });
    for (const path of ['/sales/quotations', '/sales/orders', '/sales/deliveries', '/sales/invoices', '/sales/credit-notes',
      '/purchasing/requests', '/purchasing/orders', '/purchasing/receipts', '/purchasing/bills', '/purchasing/debit-notes']) {
      const list = await rows(path);
      expect(list.length, path).toBeGreaterThan(0);
      expect((await owner.data(`${path}/${list[0].id}`)).lines.length, path).toBeGreaterThan(0);
    }
    const journal = (await rows('/accounting/journals'))[0];
    expect((await owner.data(`/accounting/journals/${journal.id}`)).lines.length).toBeGreaterThan(1);
    await owner.reconciled();
  });
});

describe('own account', () => {
  it('logs out and changes the password, ending sessions', async () => {
    const a = await Client.login('second@test.example');
    await a.post('/auth/logout');
    expect((await a.get('/auth/me')).status).toBe(401);
    const b = await Client.login('second@test.example');
    await b.post('/auth/password', { current: PASSWORD, next: 'another-long-password-1' });
    expect((await b.get('/auth/me')).status).toBe(401);
    await Client.login('second@test.example', 'another-long-password-1');
  });
});
