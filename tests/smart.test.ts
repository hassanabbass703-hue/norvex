import { beforeAll, describe, expect, it } from 'vitest';
import { Client, resetDatabase, stockUp, today } from './helpers.js';

let a: Client, a2: Client, b: Client, s: Awaited<ReturnType<Client['setup']>>;
beforeAll(async () => {
  await resetDatabase();
  a = await Client.register('smart-a'); a2 = await a.user('smart-approver', 'Owner'); b = await Client.register('smart-b');
  s = await a.setup();
});

describe('preferences', () => {
  it('persist per user, stay private and reject unknown or unsafe values', async () => {
    const put = (c: Client, body: object) => c.send('put', '/preferences', body);
    expect((await put(a, { theme: 'light', accent: '#112233', dashboard: [{ id: 'revenue', hidden: true, span: 4 }] })).status).toBe(200);
    expect((await a.data('/preferences')).accent).toBe('#112233');
    expect(await a2.data('/preferences')).toEqual({});
    expect(await b.data('/preferences')).toEqual({});
    for (const body of [{ accent: 'red;background:url(x)' }, { fontSize: 99 }, { isAdmin: true }]) expect((await put(a, body)).status).toBe(400);
  });
});

describe('suggestions and approvals', () => {
  it('suggests a reorder from real demand, lists approvals and marks own items', async () => {
    await a.send('put', `/products/${s.product}`, { sku: 'W-1', name: 'Widget', salePrice: 20, purchasePrice: 10, taxRate: 10, reorderPoint: 5 }).expect(200);
    await stockUp(a, a2, s, 8, 10);
    const order = await a.post('/sales/orders', { partnerId: s.customer, warehouseId: s.warehouse, date: today, lines: [{ productId: s.product, qty: 6, price: 20 }] });
    const line = (await a.data(`/sales/orders/${order.id}`)).lines[0].id;
    await a.post(`/sales/orders/${order.id}/deliver`, { date: today, lines: [{ lineId: line, qty: 6 }] });
    await a.post(`/sales/orders/${order.id}/invoice`, { date: today });
    const { reorder } = await a.data('/insights');
    expect(reorder[0]).toMatchObject({ sku: 'W-1', suggest: 9 }); // 6 used + 5 reorder point - 2 on hand
    await a.post('/purchasing/requests', { date: today, lines: [{ productId: s.product, qty: 9, price: 10 }] });
    expect((await a.data('/approvals'))[0]).toMatchObject({ type: 'purchase_request', own: true });
    expect((await a2.data('/approvals'))[0].own).toBe(false);
    expect((await a.data('/analytics/top')).customers[0].value).toBe('120.00');
  });
  it('shows nothing to roles or organizations that may not see the source', async () => {
    const clerk = await a.user('smart-clerk', 'Sales Representative');
    expect(await clerk.data('/approvals')).toEqual([]);
    expect((await clerk.data('/insights')).items.every((i: any) => !['bill', 'reports'].includes(i.page))).toBe(true);
    expect((await clerk.get('/analytics/top')).status).toBe(403);
    expect(await b.data('/approvals')).toEqual([]);
    expect((await b.data('/insights')).reorder).toEqual([]);
  });
});
