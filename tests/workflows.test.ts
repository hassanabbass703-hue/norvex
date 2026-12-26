import { beforeAll, describe, expect, it } from 'vitest';
import { resetDatabase, Client, stockUp, today } from './helpers.js';

let owner: Client, second: Client, s: Awaited<ReturnType<Client['setup']>>;
beforeAll(async () => {
  await resetDatabase();
  owner = await Client.register('flow');
  second = await owner.user('flow-approver', 'Owner');
  s = await owner.setup();
});
const stock = async () => (await owner.data('/products')).items[0];
const balanceOf = async (code: string) => {
  const tb = await owner.data('/reports/trial-balance');
  const r = tb.rows.find((x: any) => x.code === code);
  return r ? Number(r.debit) - Number(r.credit) : 0;
};

describe('purchasing journey', () => {
  let po: any, bill: any;
  it('request → second-user approval → order → partial receipts → bill → payment', async () => {
    const pr = await owner.post('/purchasing/requests', { date: today, lines: [{ productId: s.product, qty: 10, price: 10, taxRate: 10 }] });
    expect((await owner.send('post', `/purchasing/requests/${pr.id}/approve`)).status).toBe(403);
    await second.post(`/purchasing/requests/${pr.id}/approve`);
    po = await owner.post(`/purchasing/requests/${pr.id}/order`, { partnerId: s.supplier, warehouseId: s.warehouse, date: today });
    expect(po.total).toBe('110.00');
    expect((await owner.send('post', `/purchasing/requests/${pr.id}/order`, { partnerId: s.supplier, warehouseId: s.warehouse, date: today })).status).toBe(409);
    await second.post(`/purchasing/orders/${po.id}/approve`);
    const line = (await owner.data(`/purchasing/orders/${po.id}`)).lines[0].id;
    await owner.post(`/purchasing/orders/${po.id}/receive`, { date: today, lines: [{ lineId: line, qty: 4 }] });
    expect((await owner.send('post', `/purchasing/orders/${po.id}/receive`, { date: today, lines: [{ lineId: line, qty: 7 }] })).status).toBe(422);
    await owner.post(`/purchasing/orders/${po.id}/receive`, { date: today, lines: [{ lineId: line, qty: 6 }] });
    expect(await stock()).toMatchObject({ stock_qty: '10.0000', stock_value: '100.00' });
    await owner.reconciled();
    bill = await owner.post(`/purchasing/orders/${po.id}/bill`, { date: today, supplierRef: 'S-1', lines: [{ lineId: line, qty: 10 }] });
    expect(bill.total).toBe('110.00');
    expect((await owner.data(`/purchasing/orders/${po.id}`)).status).toBe('done');
    expect(await balanceOf('2000')).toBe(-110);
    expect(await balanceOf('2050')).toBe(0);
    await owner.reconciled();
    const bank = await owner.account('bank');
    await owner.post('/payments', { direction: 'out', partnerId: s.supplier, accountId: bank, date: today, allocations: [{ docId: bill.id, amount: 110 }] });
    expect((await owner.data(`/purchasing/bills/${bill.id}`)).status).toBe('paid');
    await owner.reconciled();
  });
});

describe('sales journey', () => {
  let invoice: any;
  it('quotation → order reserves → partial delivery → invoice → partial payment → ledger', async () => {
    const quote = await owner.post('/sales/quotations', { partnerId: s.customer, date: today, lines: [{ productId: s.product, qty: 6, price: 20, taxRate: 10 }] });
    const order = await owner.post(`/sales/quotations/${quote.id}/convert`, { warehouseId: s.warehouse, date: today });
    expect(order.total).toBe('132.00');
    expect((await owner.send('post', `/sales/quotations/${quote.id}/convert`, { warehouseId: s.warehouse, date: today })).status).toBe(409);
    expect((await owner.data('/inventory/balances')).items[0]).toMatchObject({ on_hand: '10.0000', reserved: '6.0000', available: '4.0000' });
    const line = (await owner.data(`/sales/orders/${order.id}`)).lines[0].id;
    await owner.post(`/sales/orders/${order.id}/deliver`, { date: today, lines: [{ lineId: line, qty: 4 }] });
    invoice = await owner.post(`/sales/orders/${order.id}/invoice`, { date: today });
    expect(invoice.total).toBe('88.00');
    expect((await owner.send('post', `/sales/orders/${order.id}/invoice`, { date: today })).status).toBe(422);
    const bank = await owner.account('bank');
    const pay = (amount: number) => owner.send('post', '/payments', { direction: 'in', partnerId: s.customer, accountId: bank, date: today, allocations: [{ docId: invoice.id, amount }] });
    expect((await pay(88.01)).body.error.code).toBe('OVERPAYMENT');
    expect((await pay(50)).status).toBe(200);
    expect((await owner.data(`/sales/invoices/${invoice.id}`))).toMatchObject({ status: 'partial', settled: '50.00' });
    expect(await balanceOf('1100')).toBe(38);
    expect(await balanceOf('5000')).toBe(40);
    await owner.reconciled();
    await owner.post(`/sales/orders/${order.id}/deliver`, { date: today, lines: [{ lineId: line, qty: 2 }] });
    await owner.post(`/sales/orders/${order.id}/invoice`, { date: today });
    expect((await owner.data(`/sales/orders/${order.id}`)).status).toBe('done');
    const pl = await owner.data('/reports/profit-loss');
    expect(pl).toMatchObject({ revenue: '120.00', grossProfit: '60.00' });
    await owner.reconciled();
  });
  it('credit note returns goods at cost and reduces the receivable', async () => {
    const line = (await owner.data(`/sales/invoices/${invoice.id}`)).lines[0].id;
    const note = await owner.post(`/sales/invoices/${invoice.id}/credit`, { date: today, lines: [{ lineId: line, qty: 1 }] });
    expect(note.total).toBe('22.00');
    expect(await stock()).toMatchObject({ stock_qty: '5.0000', stock_value: '50.00' });
    await owner.reconciled();
  });
  it('purchase return issues stock and reduces the payable', async () => {
    const { po, lineId } = await stockUp(owner, second, s, 5, 14);
    const bill = await owner.post(`/purchasing/orders/${po.id}/bill`, { date: today, supplierRef: 'S-2', lines: [{ lineId, qty: 5, price: 15 }] });
    const billLine = (await owner.data(`/purchasing/bills/${bill.id}`)).lines[0].id;
    await owner.post(`/purchasing/bills/${bill.id}/debit`, { date: today, lines: [{ lineId: billLine, qty: 2 }] });
    await owner.reconciled();
  });
  it('stock cannot be oversold, and cancelling releases reservations', async () => {
    const make = (qty: number) => owner.send('post', '/sales/orders', { partnerId: s.customer, warehouseId: s.warehouse, date: today, lines: [{ productId: s.product, qty, price: 20 }] });
    expect((await make(1000)).body.error.code).toBe('INSUFFICIENT_STOCK');
    const o = (await make(3)).body.data;
    await owner.post(`/sales/orders/${o.id}/cancel`);
    expect((await owner.data('/inventory/balances')).items[0].reserved).toBe('0.0000');
  });
  it('credit limit and discount approval are enforced', async () => {
    const c = (await owner.post('/customers', { name: 'Small Credit', creditLimit: 10 })).id;
    const r = await owner.send('post', '/sales/orders', { partnerId: c, warehouseId: s.warehouse, date: today, lines: [{ productId: s.product, qty: 1, price: 20 }] });
    expect(r.body.error.code).toBe('CREDIT_LIMIT');
    const quote = await owner.post('/sales/quotations', { partnerId: s.customer, date: today, lines: [{ productId: s.product, qty: 1, price: 20, discount: 50 }] });
    expect(quote.status).toBe('pending');
    expect((await owner.send('post', `/sales/quotations/${quote.id}/approve`)).status).toBe(403);
    await second.post(`/sales/quotations/${quote.id}/approve`);
  });
});

describe('inventory, expenses and journals', () => {
  it('transfer moves units without changing value; adjustment needs a second user', async () => {
    const branch = (await owner.data('/admin/branches'))[0].id;
    const other = (await owner.post('/warehouses', { name: 'Second Store', branchId: branch })).id;
    const before = await stock();
    const t = await owner.post('/inventory/requests', { kind: 'transfer', productId: s.product, warehouseId: s.warehouse, toWarehouseId: other, qty: 2, reason: 'rebalance' });
    await owner.post(`/inventory/transfers/${t.id}/dispatch`);
    await owner.reconciled();
    await owner.post(`/inventory/transfers/${t.id}/receive`);
    expect((await stock()).stock_value).toBe(before.stock_value);
    const a = await owner.post('/inventory/requests', { kind: 'adjustment', productId: s.product, warehouseId: other, qty: -1, reason: 'damaged unit' });
    expect((await owner.send('post', `/inventory/adjustments/${a.id}/approve`)).status).toBe(403);
    await second.post(`/inventory/adjustments/${a.id}/approve`);
    await owner.reconciled();
  });
  it('expense: submit → approve → pay', async () => {
    const rent = await owner.account('6100');
    const e = await owner.post('/expenses', { accountId: rent, description: 'Office rent', amount: 25.5, date: today });
    expect((await owner.send('post', `/expenses/${e.id}/approve`)).status).toBe(403);
    await second.post(`/expenses/${e.id}/approve`);
    await owner.reconciled();
    await owner.post(`/expenses/${e.id}/pay`, { accountId: await owner.account('cash'), date: today });
    await owner.reconciled();
  });
  it('manual journals: balanced, approved by another user, immutable, reversible', async () => {
    const cash = await owner.account('cash'), equity = await owner.account('equity'), ar = await owner.account('ar');
    const body = (a: string, b: string, credit = 500) => ({ date: today, memo: 'Capital', lines: [{ accountId: a, debit: 500 }, { accountId: b, credit }] });
    expect((await owner.send('post', '/accounting/journals', body(cash, equity, 499))).body.error.code).toBe('UNBALANCED');
    expect((await owner.send('post', '/accounting/journals', body(ar, equity))).status).toBe(422);
    const j = await owner.post('/accounting/journals', body(cash, equity));
    expect((await owner.send('post', `/accounting/journals/${j.id}/post`)).status).toBe(403);
    await second.post(`/accounting/journals/${j.id}/post`);
    expect((await second.send('post', `/accounting/journals/${j.id}/post`)).status).toBe(409);
    await owner.post(`/accounting/journals/${j.id}/reverse`, { date: today });
    expect((await owner.send('post', `/accounting/journals/${j.id}/reverse`, { date: today })).status).toBe(409);
    await owner.reconciled();
  });
  it('closed periods reject postings and reopening allows them', async () => {
    const month = '2020-01';
    await owner.post('/accounting/periods', { month, closed: true });
    const rent = await owner.account('6100');
    const e = await owner.post('/expenses', { accountId: rent, description: 'Old cost', amount: 5, date: `${month}-15` });
    const r = await second.send('post', `/expenses/${e.id}/approve`);
    expect(r.body.error.code).toBe('PERIOD_CLOSED');
    await owner.post('/accounting/periods', { month, closed: false });
    await second.post(`/expenses/${e.id}/approve`);
    await owner.reconciled();
  });
  it('bank reconciliation matches ledger lines', async () => {
    const bank = await owner.account('bank');
    const before = await owner.data(`/accounting/reconciliation/${bank}`);
    await owner.post(`/accounting/reconciliation/${before.lines[0].id}/match`, { statementRef: 'STMT-1' });
    const after = await owner.data(`/accounting/reconciliation/${bank}`);
    expect(after.reconciled).not.toBe('0.00');
  });
  it('every report and list endpoint answers', async () => {
    for (const p of ['/dashboard', '/reports/cash-flow', `/reports/general-ledger?accountId=${await owner.account('ar')}`, '/reports/aging', '/reports/aging?kind=payable',
      `/reports/statement/${s.customer}`, '/reports/inventory-valuation', '/search?q=widg', '/payments', '/expenses', '/inventory/requests', '/inventory/movements',
      '/accounting/journals', '/accounting/periods', '/admin/audit', '/admin/users', '/sales/deliveries', '/sales/credit-notes', '/purchasing/receipts', '/purchasing/debit-notes']) {
      await owner.data(p);
    }
    const cf = await owner.data('/reports/cash-flow');
    const tb = await owner.data('/reports/trial-balance');
    expect(tb.totals.debit).toBe(tb.totals.credit);
    const cash = tb.rows.filter((r: any) => ['1000', '1010'].includes(r.code)).reduce((n: number, r: any) => n + Number(r.debit) - Number(r.credit), 0);
    expect(Number(cf.closing)).toBeCloseTo(cash, 2);
  });
});
