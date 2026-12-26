import { z } from 'zod';
import { bad, conflict, forbidden, notFound } from '../errors.js';
import { paginate, route, type Ctx } from '../http.js';
import { CONTROL_KEYS, nextNumber, postJournal } from '../ledger.js';
import { D, m, q, sum } from '../money.js';
import { lockProducts, move } from '../stock.js';

const date = z.iso.date();
const amount = z.number().positive().max(1e12).multipleOf(0.01);
const reason = z.string().trim().min(3).max(500);

async function cashAccount(ctx: Ctx, id: string) {
  if (!(await ctx.db.maybe('SELECT 1 FROM accounts WHERE id=$1 AND company_id=$2 AND is_cash', [id, ctx.companyId]))) throw notFound('Cash or bank account');
}

// ---------- Payments ----------
route({ method: 'get', path: '/payments', perm: 'accounting.read', summary: 'List receipts and supplier payments',
  handler: (ctx) => paginate(ctx, {
    sql: `SELECT y.id, y.number, y.direction, p.name AS partner, a.name AS account, y.amount, y.pay_date, y.reference
          FROM payments y JOIN partners p ON p.id=y.partner_id JOIN accounts a ON a.id=y.account_id WHERE y.company_id=$1`,
    params: [ctx.companyId], search: ['number', 'partner', 'reference'], sort: ['number', 'pay_date', 'amount'], defaultSort: 'number' }) });

route({ method: 'post', path: '/payments', perm: 'accounting.write', summary: 'Record a receipt or payment and allocate it fully to invoices or bills',
  body: z.object({
    direction: z.enum(['in', 'out']), partnerId: z.uuid(), accountId: z.uuid(), date, reference: z.string().max(100).default(''),
    allocations: z.array(z.object({ docId: z.uuid(), amount })).min(1).max(100),
  }),
  handler: async (ctx) => {
    const { db, companyId, body } = ctx;
    await cashAccount(ctx, body.accountId);
    const kind = body.direction === 'in' ? 'invoice' : 'bill';
    if (new Set(body.allocations.map((a) => a.docId)).size !== body.allocations.length) throw bad('A document was listed twice');
    const total = m(sum(body.allocations.map((a) => a.amount)));
    const docs = [];
    for (const a of [...body.allocations].sort((x, y) => x.docId.localeCompare(y.docId))) {
      const doc = await db.maybe('SELECT * FROM trade_docs WHERE id=$1 AND company_id=$2 AND kind=$3 AND partner_id=$4 FOR UPDATE', [a.docId, companyId, kind, body.partnerId]);
      if (!doc) throw notFound(kind === 'invoice' ? 'Invoice for this customer' : 'Bill for this supplier');
      const settled = D(doc.settled).plus(a.amount);
      if (settled.gt(doc.total)) throw bad(`${doc.number} has only ${m(D(doc.total).minus(doc.settled))} outstanding`, 'OVERPAYMENT');
      docs.push({ id: doc.id, amount: m(a.amount), settled: m(settled), status: settled.eq(doc.total) ? 'paid' : 'partial' });
    }
    const number = await nextNumber(ctx, body.direction === 'in' ? 'RC' : 'PY');
    const pay = await db.one(`INSERT INTO payments (company_id, number, direction, partner_id, account_id, amount, pay_date, reference, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, number, amount`,
      [companyId, number, body.direction, body.partnerId, body.accountId, total, body.date, body.reference, ctx.userId]);
    for (const d of docs) {
      await db.run('INSERT INTO payment_allocations (company_id, payment_id, doc_id, amount) VALUES ($1,$2,$3,$4)', [companyId, pay.id, d.id, d.amount]);
      await db.run('UPDATE trade_docs SET settled=$2, status=$3 WHERE id=$1', [d.id, d.settled, d.status]);
    }
    await postJournal(ctx, { date: body.date, memo: `${body.direction === 'in' ? 'Customer receipt' : 'Supplier payment'} ${number}`, sourceType: 'payment', sourceId: pay.id,
      lines: body.direction === 'in'
        ? [{ account: { id: body.accountId }, debit: total }, { account: 'ar', credit: total }]
        : [{ account: 'ap', debit: total }, { account: { id: body.accountId }, credit: total }] });
    await ctx.audit('create', 'payment', pay.id, { number, total });
    return pay;
  } });

// ---------- Expenses ----------
route({ method: 'get', path: '/expenses', perm: 'expenses.write', summary: 'List expenses',
  handler: (ctx) => paginate(ctx, {
    sql: `SELECT e.id, e.number, e.description, a.name AS account, e.amount, e.expense_date, e.status, e.reject_reason
          FROM expenses e JOIN accounts a ON a.id=e.account_id WHERE e.company_id=$1`,
    params: [ctx.companyId], search: ['number', 'description', 'status'], sort: ['number', 'expense_date', 'amount', 'status'], defaultSort: 'number' }) });

route({ method: 'post', path: '/expenses', perm: 'expenses.write', summary: 'Submit an expense for approval',
  body: z.object({ accountId: z.uuid(), description: z.string().trim().min(3).max(300), amount, date }),
  handler: async (ctx) => {
    if (!(await ctx.db.maybe("SELECT 1 FROM accounts WHERE id=$1 AND company_id=$2 AND type='expense'", [ctx.body.accountId, ctx.companyId]))) throw notFound('Expense account');
    const r = await ctx.db.one('INSERT INTO expenses (company_id, number, account_id, description, amount, expense_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, number',
      [ctx.companyId, await nextNumber(ctx, 'EXP'), ctx.body.accountId, ctx.body.description, ctx.body.amount, ctx.body.date, ctx.userId]);
    await ctx.audit('create', 'expense', r.id, ctx.body);
    return r;
  } });

async function lockExpense(ctx: Ctx, status: string) {
  const e = await ctx.db.maybe('SELECT * FROM expenses WHERE id=$1 AND company_id=$2 FOR UPDATE', [ctx.id, ctx.companyId]);
  if (!e) throw notFound('Expense');
  if (e.status !== status) throw conflict(`${e.number} is ${e.status}`);
  return e;
}
const notOwn = (ctx: Ctx, creator: string) => { if (creator === ctx.userId) throw forbidden('Segregation of duties: you cannot approve or reject your own submission'); };

route({ method: 'post', path: '/expenses/:id/approve', perm: 'expenses.approve', summary: 'Approve expense and accrue it',
  handler: async (ctx) => {
    const e = await lockExpense(ctx, 'pending'); notOwn(ctx, e.created_by);
    await ctx.db.run("UPDATE expenses SET status='approved', approved_by=$2 WHERE id=$1", [e.id, ctx.userId]);
    await postJournal(ctx, { date: e.expense_date, memo: `Expense ${e.number}: ${e.description}`, sourceType: 'expense', sourceId: e.id,
      lines: [{ account: { id: e.account_id }, debit: e.amount }, { account: 'accrued', credit: e.amount }] });
    await ctx.audit('approve', 'expense', e.id);
  } });
route({ method: 'post', path: '/expenses/:id/reject', perm: 'expenses.approve', summary: 'Reject expense', body: z.object({ reason }),
  handler: async (ctx) => {
    const e = await lockExpense(ctx, 'pending'); notOwn(ctx, e.created_by);
    await ctx.db.run("UPDATE expenses SET status='rejected', reject_reason=$2 WHERE id=$1", [e.id, ctx.body.reason]);
    await ctx.audit('reject', 'expense', e.id, ctx.body);
  } });
route({ method: 'post', path: '/expenses/:id/pay', perm: 'accounting.write', summary: 'Pay an approved expense', body: z.object({ accountId: z.uuid(), date }),
  handler: async (ctx) => {
    const e = await lockExpense(ctx, 'approved');
    await cashAccount(ctx, ctx.body.accountId);
    await ctx.db.run("UPDATE expenses SET status='paid' WHERE id=$1", [e.id]);
    await postJournal(ctx, { date: ctx.body.date, memo: `Payment of expense ${e.number}`, sourceType: 'expense_payment', sourceId: e.id,
      lines: [{ account: 'accrued', debit: e.amount }, { account: { id: ctx.body.accountId }, credit: e.amount }] });
    await ctx.audit('pay', 'expense', e.id);
  } });

// ---------- Stock transfers and adjustments ----------
route({ method: 'get', path: '/inventory/requests', perm: 'inventory.read', summary: 'List transfers and adjustments',
  handler: (ctx) => paginate(ctx, {
    sql: `SELECT r.id, r.number, r.kind, p.sku, w.name AS warehouse, t.name AS to_warehouse, r.qty, r.reason, r.status, r.created_at
          FROM stock_requests r JOIN products p ON p.id=r.product_id JOIN warehouses w ON w.id=r.warehouse_id
          LEFT JOIN warehouses t ON t.id=r.to_warehouse_id WHERE r.company_id=$1`,
    params: [ctx.companyId], search: ['number', 'sku', 'status', 'kind'], sort: ['number', 'created_at', 'status'], defaultSort: 'created_at' }) });

route({ method: 'get', path: '/inventory/balances', perm: 'inventory.read', summary: 'Stock by product and warehouse',
  handler: (ctx) => paginate(ctx, {
    sql: `SELECT p.id::text || w.id::text AS id, p.sku, p.name, w.name AS warehouse, b.on_hand, b.reserved, (b.on_hand - b.reserved) AS available
          FROM inventory_balances b JOIN products p ON p.id=b.product_id JOIN warehouses w ON w.id=b.warehouse_id WHERE b.company_id=$1`,
    params: [ctx.companyId], search: ['sku', 'name', 'warehouse'], sort: ['sku', 'warehouse', 'on_hand'], defaultSort: 'sku' }) });

route({ method: 'get', path: '/inventory/movements', perm: 'inventory.read', summary: 'Stock movement history',
  handler: (ctx) => paginate(ctx, {
    sql: `SELECT v.id, v.at, p.sku, w.name AS warehouse, v.qty, v.value, v.reason FROM inventory_movements v
          JOIN products p ON p.id=v.product_id JOIN warehouses w ON w.id=v.warehouse_id WHERE v.company_id=$1`,
    params: [ctx.companyId], search: ['sku', 'warehouse', 'reason'], sort: ['at', 'sku'], defaultSort: 'at' }) });

route({ method: 'post', path: '/inventory/requests', perm: 'inventory.write', summary: 'Request a transfer or adjustment',
  body: z.object({
    kind: z.enum(['transfer', 'adjustment']), productId: z.uuid(), warehouseId: z.uuid(), toWarehouseId: z.uuid().optional(),
    qty: z.number().min(-1e9).max(1e9).multipleOf(0.0001).refine((n) => n !== 0, 'Quantity cannot be zero'), unitCost: z.number().min(0).multipleOf(0.01).optional(), reason,
  }),
  handler: async (ctx) => {
    const { db, companyId, body } = ctx;
    if (!(await db.maybe('SELECT 1 FROM products WHERE id=$1 AND company_id=$2 AND is_stock', [body.productId, companyId]))) throw notFound('Stock product');
    if (body.kind === 'transfer' && (!body.toWarehouseId || body.toWarehouseId === body.warehouseId || body.qty < 0)) throw bad('A transfer needs a different destination and a positive quantity');
    for (const w of [body.warehouseId, body.toWarehouseId]) {
      if (w && !(await db.maybe('SELECT 1 FROM warehouses WHERE id=$1 AND company_id=$2', [w, companyId]))) throw notFound('Warehouse');
    }
    const r = await db.one(`INSERT INTO stock_requests (company_id, number, kind, product_id, warehouse_id, to_warehouse_id, qty, unit_cost, reason, status, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10) RETURNING id, number`,
      [companyId, await nextNumber(ctx, body.kind === 'transfer' ? 'TR' : 'ADJ'), body.kind, body.productId, body.warehouseId,
        body.kind === 'transfer' ? body.toWarehouseId : null, q(body.qty), body.unitCost ?? null, body.reason, ctx.userId]);
    await ctx.audit('create', body.kind, r.id, body);
    return r;
  } });

async function lockRequest(ctx: Ctx, kind: string, status: string) {
  const r = await ctx.db.maybe('SELECT * FROM stock_requests WHERE id=$1 AND company_id=$2 AND kind=$3 FOR UPDATE', [ctx.id, ctx.companyId, kind]);
  if (!r) throw notFound('Stock request');
  if (r.status !== status) throw conflict(`${r.number} is ${r.status}`);
  return r;
}
route({ method: 'post', path: '/inventory/adjustments/:id/approve', perm: 'inventory.approve', summary: 'Approve adjustment: move stock and post the difference',
  handler: async (ctx) => {
    const r = await lockRequest(ctx, 'adjustment', 'pending'); notOwn(ctx, r.created_by);
    const product = (await lockProducts(ctx, [r.product_id])).get(r.product_id)!;
    let value: string | undefined;
    if (D(r.qty).gt(0)) {
      const unit = r.unit_cost ?? (D(product.stock_qty).gt(0) ? D(product.stock_value).div(product.stock_qty).toString() : null);
      if (unit === null) throw bad('Give a unit cost: there is no average cost yet');
      value = m(D(unit).times(r.qty));
    }
    const moved = await move(ctx, { productId: r.product_id, warehouseId: r.warehouse_id, qty: r.qty, value, reason: 'adjustment', sourceId: r.id });
    await ctx.db.run("UPDATE stock_requests SET status='approved', approved_by=$2, value=$3 WHERE id=$1", [r.id, ctx.userId, moved]);
    const gain = D(r.qty).gt(0);
    await postJournal(ctx, { date: new Date().toISOString().slice(0, 10), memo: `Stock adjustment ${r.number}: ${r.reason}`, sourceType: 'adjustment', sourceId: r.id,
      lines: gain ? [{ account: 'inventory', debit: moved }, { account: 'inv_gain', credit: moved }] : [{ account: 'inv_loss', debit: moved }, { account: 'inventory', credit: moved }] });
    await ctx.audit('approve', 'adjustment', r.id);
  } });
route({ method: 'post', path: '/inventory/adjustments/:id/reject', perm: 'inventory.approve', summary: 'Reject adjustment',
  handler: async (ctx) => {
    const r = await lockRequest(ctx, 'adjustment', 'pending'); notOwn(ctx, r.created_by);
    await ctx.db.run("UPDATE stock_requests SET status='rejected', approved_by=$2 WHERE id=$1", [r.id, ctx.userId]);
    await ctx.audit('reject', 'adjustment', r.id);
  } });
route({ method: 'post', path: '/inventory/transfers/:id/dispatch', perm: 'inventory.write', summary: 'Dispatch transfer from source',
  handler: async (ctx) => {
    const r = await lockRequest(ctx, 'transfer', 'pending');
    await move(ctx, { productId: r.product_id, warehouseId: r.warehouse_id, qty: D(r.qty).negated().toString(), reason: 'transfer_out', sourceId: r.id, keepValue: true });
    await ctx.db.run("UPDATE stock_requests SET status='dispatched' WHERE id=$1", [r.id]);
    await ctx.audit('dispatch', 'transfer', r.id);
  } });
route({ method: 'post', path: '/inventory/transfers/:id/receive', perm: 'inventory.write', summary: 'Receive transfer at destination',
  handler: async (ctx) => {
    const r = await lockRequest(ctx, 'transfer', 'dispatched');
    await move(ctx, { productId: r.product_id, warehouseId: r.to_warehouse_id, qty: r.qty, reason: 'transfer_in', sourceId: r.id, keepValue: true });
    await ctx.db.run("UPDATE stock_requests SET status='received' WHERE id=$1", [r.id]);
    await ctx.audit('receive', 'transfer', r.id);
  } });

// ---------- General ledger ----------
route({ method: 'get', path: '/accounting/accounts', perm: 'expenses.write', summary: 'Chart of accounts',
  handler: async ({ db, companyId }) => db.many('SELECT id, code, name, type, is_cash, system_key FROM accounts WHERE company_id=$1 ORDER BY code', [companyId]) });
route({ method: 'post', path: '/accounting/accounts', perm: 'accounting.write', summary: 'Create account',
  body: z.object({ code: z.string().regex(/^\d{3,8}$/, 'Use 3 to 8 digits'), name: z.string().trim().min(2).max(100), type: z.enum(['asset', 'liability', 'equity', 'income', 'expense']), isCash: z.boolean().default(false) }),
  handler: async ({ db, companyId, body, audit }) => {
    const r = await db.one('INSERT INTO accounts (company_id, code, name, type, is_cash) VALUES ($1,$2,$3,$4,$5) RETURNING id', [companyId, body.code, body.name, body.type, body.isCash]);
    await audit('create', 'account', r.id, body); return r;
  } });

route({ method: 'get', path: '/accounting/journals', perm: 'accounting.read', summary: 'List journals',
  handler: (ctx) => paginate(ctx, {
    sql: `SELECT j.id, j.number, j.entry_date, j.memo, j.status, j.source_type, (j.reverses_id IS NOT NULL) AS is_reversal,
            (SELECT coalesce(sum(debit),0) FROM journal_lines l WHERE l.entry_id=j.id)::numeric(18,2) AS amount
          FROM journal_entries j WHERE j.company_id=$1`,
    params: [ctx.companyId], search: ['number', 'memo', 'source_type'], sort: ['number', 'entry_date', 'amount'], defaultSort: 'number' }) });
route({ method: 'get', path: '/accounting/journals/:id', perm: 'accounting.read', summary: 'Journal with lines',
  handler: async ({ db, companyId, id }) => {
    const j = await db.maybe('SELECT * FROM journal_entries WHERE id=$1 AND company_id=$2', [id, companyId]);
    if (!j) throw notFound('Journal');
    return { ...j, lines: await db.many('SELECT a.code, a.name, l.debit, l.credit FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE l.entry_id=$1 ORDER BY l.debit DESC', [id]) };
  } });

route({ method: 'post', path: '/accounting/journals', perm: 'accounting.write', summary: 'Create a draft manual journal (control accounts excluded)',
  body: z.object({ date, memo: z.string().trim().min(3).max(300), lines: z.array(z.object({ accountId: z.uuid(), debit: z.number().min(0).multipleOf(0.01).default(0), credit: z.number().min(0).multipleOf(0.01).default(0) })).min(2).max(100) }),
  handler: async (ctx) => {
    const { body } = ctx;
    for (const l of body.lines) {
      if ((l.debit === 0) === (l.credit === 0)) throw bad('Each line needs either a debit or a credit');
      const a = await ctx.db.maybe('SELECT system_key, name FROM accounts WHERE id=$1 AND company_id=$2', [l.accountId, ctx.companyId]);
      if (!a) throw notFound('Account');
      if (CONTROL_KEYS.includes(a.system_key)) throw bad(`${a.name} is a control account and is only updated by business documents`);
    }
    const id = await postJournal(ctx, { date: body.date, memo: body.memo, sourceType: 'manual', draft: true,
      lines: body.lines.map((l) => ({ account: { id: l.accountId }, debit: m(l.debit), credit: m(l.credit) })) });
    await ctx.audit('create', 'journal', id);
    return { id };
  } });
route({ method: 'post', path: '/accounting/journals/:id/post', perm: 'accounting.approve', summary: 'Approve and post a draft journal',
  handler: async (ctx) => {
    const j = await ctx.db.maybe('SELECT * FROM journal_entries WHERE id=$1 AND company_id=$2 FOR UPDATE', [ctx.id, ctx.companyId]);
    if (!j) throw notFound('Journal');
    if (j.status !== 'draft') throw conflict('This journal is already posted');
    notOwn(ctx, j.created_by);
    await ctx.db.run("UPDATE journal_entries SET status='posted', posted_by=$2 WHERE id=$1", [j.id, ctx.userId]);
    await ctx.audit('post', 'journal', j.id);
  } });
route({ method: 'post', path: '/accounting/journals/:id/reverse', perm: 'accounting.approve', summary: 'Reverse a posted manual journal', body: z.object({ date }),
  handler: async (ctx) => {
    const j = await ctx.db.maybe("SELECT * FROM journal_entries WHERE id=$1 AND company_id=$2", [ctx.id, ctx.companyId]);
    if (!j) throw notFound('Journal');
    if (j.status !== 'posted' || j.source_type !== 'manual' || j.reverses_id) throw bad('Only a posted manual journal can be reversed here. Correct documents with credit or debit notes.');
    const lines = await ctx.db.many('SELECT account_id, debit, credit FROM journal_lines WHERE entry_id=$1', [j.id]);
    const id = await postJournal(ctx, { date: ctx.body.date, memo: `Reversal of ${j.number}`, sourceType: 'reversal', reversesId: j.id,
      lines: lines.map((l) => ({ account: { id: l.account_id }, debit: l.credit, credit: l.debit })) });
    await ctx.audit('reverse', 'journal', j.id, { reversal: id });
    return { id };
  } });

route({ method: 'get', path: '/accounting/periods', perm: 'accounting.read', summary: 'Periods that have been closed or reopened',
  handler: async ({ db, companyId }) => db.many("SELECT to_char(month,'YYYY-MM') AS month, closed FROM accounting_periods WHERE company_id=$1 ORDER BY month DESC", [companyId]) });
route({ method: 'post', path: '/accounting/periods', perm: 'accounting.approve', summary: 'Close or reopen a month',
  body: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), closed: z.boolean() }),
  handler: async ({ db, companyId, body, audit }) => {
    await db.run('INSERT INTO accounting_periods (company_id, month, closed) VALUES ($1,$2,$3) ON CONFLICT (company_id, month) DO UPDATE SET closed=$3', [companyId, `${body.month}-01`, body.closed]);
    await audit(body.closed ? 'close' : 'reopen', 'period', body.month);
  } });

// ---------- Bank reconciliation ----------
route({ method: 'get', path: '/accounting/reconciliation/:id', perm: 'accounting.read', summary: 'Cash account lines with match status',
  handler: async (ctx) => {
    await cashAccount(ctx, ctx.id);
    const lines = await ctx.db.many(`SELECT l.id, j.entry_date, j.number, j.memo, (l.debit - l.credit) AS amount, b.statement_ref
      FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id AND j.status='posted' LEFT JOIN bank_matches b ON b.journal_line_id=l.id
      WHERE l.account_id=$1 ORDER BY j.entry_date DESC, j.number DESC LIMIT 500`, [ctx.id]);
    const totals = await ctx.db.one(`SELECT coalesce(sum(l.debit - l.credit),0)::numeric(18,2) AS book,
      coalesce(sum(l.debit - l.credit) FILTER (WHERE b.journal_line_id IS NOT NULL),0)::numeric(18,2) AS reconciled
      FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id AND j.status='posted' LEFT JOIN bank_matches b ON b.journal_line_id=l.id WHERE l.account_id=$1`, [ctx.id]);
    return { lines, ...totals };
  } });
route({ method: 'post', path: '/accounting/reconciliation/:id/match', perm: 'accounting.approve', summary: 'Match or unmatch a ledger line to a bank statement line',
  body: z.object({ statementRef: z.string().trim().max(100) }),
  handler: async (ctx) => {
    const line = await ctx.db.maybe(`SELECT l.id FROM journal_lines l JOIN accounts a ON a.id=l.account_id AND a.is_cash JOIN journal_entries j ON j.id=l.entry_id AND j.status='posted'
      WHERE l.id=$1 AND l.company_id=$2`, [ctx.id, ctx.companyId]);
    if (!line) throw notFound('Ledger line');
    if (!ctx.body.statementRef) await ctx.db.run('DELETE FROM bank_matches WHERE journal_line_id=$1', [ctx.id]);
    else await ctx.db.run('INSERT INTO bank_matches (company_id, journal_line_id, statement_ref, matched_by) VALUES ($1,$2,$3,$4)', [ctx.companyId, ctx.id, ctx.body.statementRef, ctx.userId]);
    await ctx.audit(ctx.body.statementRef ? 'match' : 'unmatch', 'bank_line', ctx.id, ctx.body);
  } });
