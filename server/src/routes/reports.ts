import { z } from 'zod';
import { bad, notFound } from '../errors.js';
import { route, type Ctx } from '../http.js';
import { D, m, sum } from '../money.js';

const today = () => new Date().toISOString().slice(0, 10);
function day(ctx: Ctx, key: string, fallback: string) {
  const v = ctx.query[key] || fallback;
  if (!z.iso.date().safeParse(v).success) throw bad(`Invalid date: ${key}`);
  return v;
}
const range = (ctx: Ctx) => ({ from: day(ctx, 'from', `${today().slice(0, 4)}-01-01`), to: day(ctx, 'to', today()) });

/** Signed debit-minus-credit per account from posted journals only. */
async function balances(ctx: Ctx, from: string, to: string) {
  return ctx.db.many(
    `SELECT a.id, a.code, a.name, a.type, a.system_key, a.is_cash, coalesce(sum(l.debit - l.credit) FILTER (WHERE j.id IS NOT NULL),0)::numeric(18,2) AS net
     FROM accounts a LEFT JOIN journal_lines l ON l.account_id=a.id
     LEFT JOIN journal_entries j ON j.id=l.entry_id AND j.status='posted' AND j.entry_date BETWEEN $2 AND $3
     WHERE a.company_id=$1 GROUP BY a.id ORDER BY a.code`, [ctx.companyId, from, to]);
}
async function profitLoss(ctx: Ctx, from: string, to: string) {
  const rows = await balances(ctx, from, to);
  const income = rows.filter((r) => r.type === 'income' && !D(r.net).isZero()).map((r) => ({ code: r.code, name: r.name, amount: m(D(r.net).negated()) }));
  const expenses = rows.filter((r) => r.type === 'expense' && !D(r.net).isZero()).map((r) => ({ code: r.code, name: r.name, amount: m(r.net), key: r.system_key }));
  const revenue = sum(income.map((r) => r.amount));
  const cogs = sum(expenses.filter((r) => r.key === 'cogs').map((r) => r.amount));
  const costs = sum(expenses.map((r) => r.amount));
  return { from, to, income, expenses, revenue: m(revenue), totalExpenses: m(costs), grossProfit: m(revenue.minus(cogs)), netProfit: m(revenue.minus(costs)) };
}

route({ method: 'get', path: '/reports/trial-balance', perm: 'accounting.read', summary: 'Trial balance as of a date',
  handler: async (ctx) => {
    const asOf = day(ctx, 'to', today());
    const rows = (await balances(ctx, '1900-01-01', asOf)).filter((r) => !D(r.net).isZero())
      .map((r) => ({ code: r.code, name: r.name, debit: D(r.net).gt(0) ? r.net : '0.00', credit: D(r.net).lt(0) ? m(D(r.net).negated()) : '0.00' }));
    return { asOf, rows, totals: { debit: m(sum(rows.map((r) => r.debit))), credit: m(sum(rows.map((r) => r.credit))) } };
  } });
route({ method: 'get', path: '/reports/profit-loss', perm: 'accounting.read', summary: 'Profit and loss', handler: async (ctx) => { const r = range(ctx); return profitLoss(ctx, r.from, r.to); } });
route({ method: 'get', path: '/reports/balance-sheet', perm: 'accounting.read', summary: 'Balance sheet as of a date',
  handler: async (ctx) => {
    const asOf = day(ctx, 'to', today());
    const rows = await balances(ctx, '1900-01-01', asOf);
    const section = (type: string, sign: number) => rows.filter((r) => r.type === type && !D(r.net).isZero()).map((r) => ({ code: r.code, name: r.name, amount: m(D(r.net).times(sign)) }));
    const assets = section('asset', 1), liabilities = section('liability', -1), equity = section('equity', -1);
    const earnings = sum(rows.filter((r) => r.type === 'income' || r.type === 'expense').map((r) => r.net)).negated();
    equity.push({ code: '', name: 'Current and retained earnings', amount: m(earnings) });
    const total = (x: { amount: string }[]) => m(sum(x.map((r) => r.amount)));
    return { asOf, assets, liabilities, equity, totalAssets: total(assets), totalLiabilities: total(liabilities), totalEquity: total(equity),
      balanced: D(total(assets)).eq(D(total(liabilities)).plus(total(equity))) };
  } });
route({ method: 'get', path: '/reports/cash-flow', perm: 'accounting.read', summary: 'Cash movement by source (direct method)',
  handler: async (ctx) => {
    const { from, to } = range(ctx);
    const q = `SELECT CASE WHEN j.source_type='payment' AND l.debit > 0 THEN 'Customer receipts' WHEN j.source_type='payment' THEN 'Supplier payments'
        WHEN j.source_type='expense_payment' THEN 'Expense payments' ELSE 'Manual journals and reversals' END AS source, (l.debit - l.credit) AS amount, j.entry_date
      FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id AND j.status='posted' JOIN accounts a ON a.id=l.account_id AND a.is_cash WHERE a.company_id=$1`;
    const rows = await ctx.db.many(`SELECT source, sum(amount)::numeric(18,2) AS amount FROM (${q}) x WHERE entry_date BETWEEN $2 AND $3 GROUP BY source ORDER BY source`, [ctx.companyId, from, to]);
    const opening = (await ctx.db.one(`SELECT coalesce(sum(amount),0)::numeric(18,2) AS v FROM (${q}) x WHERE entry_date < $2`, [ctx.companyId, from])).v;
    const net = sum(rows.map((r) => r.amount));
    return { from, to, rows, opening, netChange: m(net), closing: m(net.plus(opening)) };
  } });
route({ method: 'get', path: '/reports/general-ledger', perm: 'accounting.read', summary: 'Account activity with running balance',
  handler: async (ctx) => {
    const { from, to } = range(ctx);
    const id = ctx.query.accountId;
    if (!z.uuid().safeParse(id).success || !(await ctx.db.maybe('SELECT 1 FROM accounts WHERE id=$1 AND company_id=$2', [id, ctx.companyId]))) throw notFound('Account');
    const opening = (await ctx.db.one(`SELECT coalesce(sum(l.debit-l.credit),0)::numeric(18,2) AS v FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id
      AND j.status='posted' WHERE l.account_id=$1 AND j.entry_date < $2`, [id, from])).v;
    let running = D(opening);
    const rows = (await ctx.db.many(`SELECT j.entry_date, j.number, j.memo, l.debit, l.credit FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id
      AND j.status='posted' WHERE l.account_id=$1 AND j.entry_date BETWEEN $2 AND $3 ORDER BY j.entry_date, j.number`, [id, from, to]))
      .map((r) => { running = running.plus(r.debit).minus(r.credit); return { ...r, balance: m(running) }; });
    return { from, to, opening, rows, closing: m(running) };
  } });
route({ method: 'get', path: '/reports/aging', perm: 'reports.read', summary: 'Aged receivables or payables as of today',
  handler: async (ctx) => {
    const kind = ctx.query.kind === 'payable' ? 'bill' : 'invoice';
    const rows = await ctx.db.many(`SELECT p.name AS partner,
        coalesce(sum(total-settled) FILTER (WHERE due_date >= current_date),0)::numeric(18,2) AS not_due,
        coalesce(sum(total-settled) FILTER (WHERE current_date - due_date BETWEEN 1 AND 30),0)::numeric(18,2) AS d1_30,
        coalesce(sum(total-settled) FILTER (WHERE current_date - due_date BETWEEN 31 AND 60),0)::numeric(18,2) AS d31_60,
        coalesce(sum(total-settled) FILTER (WHERE current_date - due_date BETWEEN 61 AND 90),0)::numeric(18,2) AS d61_90,
        coalesce(sum(total-settled) FILTER (WHERE current_date - due_date > 90),0)::numeric(18,2) AS over_90,
        sum(total-settled)::numeric(18,2) AS total
      FROM trade_docs d JOIN partners p ON p.id=d.partner_id WHERE d.company_id=$1 AND d.kind=$2 AND d.total > d.settled GROUP BY p.id ORDER BY total DESC`, [ctx.companyId, kind]);
    return { kind, rows, total: m(sum(rows.map((r) => r.total))) };
  } });
route({ method: 'get', path: '/reports/statement/:id', perm: 'reports.read', summary: 'Customer or supplier statement',
  handler: async (ctx) => {
    const p = await ctx.db.maybe('SELECT name, kind FROM partners WHERE id=$1 AND company_id=$2', [ctx.id, ctx.companyId]);
    if (!p) throw notFound('Partner');
    const rows = await ctx.db.many(`SELECT * FROM (
        SELECT doc_date AS date, number, kind, CASE WHEN kind IN ('invoice','bill') THEN total ELSE -total END AS amount, created_at
          FROM trade_docs WHERE partner_id=$1 AND kind IN ('invoice','bill','credit_note','debit_note')
        UNION ALL SELECT pay_date, number, 'payment', -amount, created_at FROM payments WHERE partner_id=$1) x ORDER BY date, created_at`, [ctx.id]);
    let running = D(0);
    return { partner: p.name, rows: rows.map(({ created_at: _c, ...r }) => ({ ...r, balance: m((running = running.plus(r.amount))) })), balance: m(running) };
  } });
route({ method: 'get', path: '/reports/inventory-valuation', perm: 'reports.read', summary: 'Stock quantity and value at weighted average',
  handler: async (ctx) => {
    const rows = await ctx.db.many(`SELECT sku, name, stock_qty AS qty, CASE WHEN stock_qty > 0 THEN round(stock_value/stock_qty, 4) ELSE 0 END AS avg_cost, stock_value AS value
      FROM products WHERE company_id=$1 AND is_stock ORDER BY sku`, [ctx.companyId]);
    return { rows, total: m(sum(rows.map((r) => r.value))) };
  } });

/** Reconciles every subledger to the general ledger. Used by the UI and by the tests after each journey. */
export async function integrity(ctx: Ctx) {
  const rows = await balances(ctx, '1900-01-01', '9999-12-31');
  const gl = (key: string, sign = 1) => m(D(rows.find((r) => r.system_key === key)?.net ?? 0).times(sign));
  const one = async (sql: string) => (await ctx.db.one(sql, [ctx.companyId])).v as string;
  const checks = [
    { check: 'Ledger debits equal credits', expected: '0.00', actual: m(sum(rows.map((r) => r.net))) },
    { check: 'Receivables ledger = open invoices', expected: gl('ar'), actual: await one("SELECT coalesce(sum(total-settled),0)::numeric(18,2) AS v FROM trade_docs WHERE company_id=$1 AND kind='invoice'") },
    { check: 'Payables ledger = open bills', expected: gl('ap', -1), actual: await one("SELECT coalesce(sum(total-settled),0)::numeric(18,2) AS v FROM trade_docs WHERE company_id=$1 AND kind='bill'") },
    { check: 'Accrued expenses ledger = approved unpaid expenses', expected: gl('accrued', -1), actual: await one("SELECT coalesce(sum(amount),0)::numeric(18,2) AS v FROM expenses WHERE company_id=$1 AND status='approved'") },
    { check: 'Inventory ledger = stock valuation', expected: gl('inventory'), actual: await one('SELECT coalesce(sum(stock_value),0)::numeric(18,2) AS v FROM products WHERE company_id=$1') },
    { check: 'Inventory ledger = movement history', expected: gl('inventory'), actual: await one('SELECT coalesce(sum(value),0)::numeric(18,2) AS v FROM inventory_movements WHERE company_id=$1') },
    { check: 'Warehouse balances = movement history (mismatches)', expected: '0', actual: await one(`SELECT count(*)::text AS v FROM inventory_balances b WHERE b.company_id=$1 AND b.on_hand <>
        coalesce((SELECT sum(qty) FROM inventory_movements v WHERE v.product_id=b.product_id AND v.warehouse_id=b.warehouse_id),0)`) },
    { check: 'GRNI ledger = received not billed', expected: gl('grni', -1), actual: await one(`SELECT coalesce(sum(round(l.net*l.fulfilled/l.qty,2) - round(l.net*l.billed/l.qty,2)),0)::numeric(18,2) AS v
        FROM trade_lines l JOIN trade_docs d ON d.id=l.doc_id JOIN products p ON p.id=l.product_id WHERE d.company_id=$1 AND d.kind='purchase_order' AND p.is_stock`) },
  ].map((c) => ({ ...c, ok: D(c.expected).eq(c.actual) }));
  return { ok: checks.every((c) => c.ok), checks };
}
route({ method: 'get', path: '/reports/integrity', perm: 'accounting.read', summary: 'Subledger reconciliation checks', handler: integrity });

route({ method: 'get', path: '/dashboard', perm: 'reports.read', summary: 'Executive figures derived from posted records',
  handler: async (ctx) => {
    const { from, to } = range(ctx);
    const span = Date.parse(to) - Date.parse(from);
    const prevTo = new Date(Date.parse(from) - 86_400_000).toISOString().slice(0, 10);
    const prevFrom = new Date(Date.parse(prevTo) - span).toISOString().slice(0, 10);
    const pl = await profitLoss(ctx, from, to);
    const previous = await profitLoss(ctx, prevFrom, prevTo);
    const all = await balances(ctx, '1900-01-01', to);
    const total = (f: (r: any) => boolean, sign = 1) => m(sum(all.filter(f).map((r) => r.net)).times(sign));
    const trend = await ctx.db.many(`SELECT to_char(j.entry_date,'YYYY-MM') AS month,
        coalesce(sum(l.credit-l.debit) FILTER (WHERE a.type='income'),0)::numeric(18,2) AS revenue,
        coalesce(sum(l.debit-l.credit) FILTER (WHERE a.type='expense'),0)::numeric(18,2) AS expenses
      FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id AND j.status='posted' JOIN accounts a ON a.id=l.account_id
      WHERE a.company_id=$1 AND j.entry_date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`, [ctx.companyId, from, to]);
    const counts = await ctx.db.one(`SELECT
      (SELECT count(*)::int FROM trade_docs WHERE company_id=$1 AND status='pending') +
      (SELECT count(*)::int FROM expenses WHERE company_id=$1 AND status='pending') +
      (SELECT count(*)::int FROM stock_requests WHERE company_id=$1 AND kind='adjustment' AND status='pending') AS approvals,
      (SELECT count(*)::int FROM trade_docs WHERE company_id=$1 AND kind='invoice' AND total > settled) AS open_invoices,
      (SELECT count(*)::int FROM products WHERE company_id=$1 AND is_stock AND active AND stock_qty <= reorder_point) AS low_stock`, [ctx.companyId]);
    const activity = await ctx.db.many(`SELECT a.at, u.name AS user_name, a.action, a.entity FROM audit_logs a JOIN users u ON u.id=a.user_id
      WHERE a.company_id=$1 ORDER BY a.id DESC LIMIT 8`, [ctx.companyId]);
    return { from, to, revenue: pl.revenue, expenses: pl.totalExpenses, grossProfit: pl.grossProfit, netProfit: pl.netProfit,
      previous: { from: prevFrom, to: prevTo, revenue: previous.revenue, netProfit: previous.netProfit },
      cash: total((r) => r.is_cash), receivable: total((r) => r.system_key === 'ar'), payable: total((r) => r.system_key === 'ap', -1),
      expenseBreakdown: pl.expenses, trend, ...counts, activity };
  } });

route({ method: 'get', path: '/search', perm: 'session', summary: 'Search records the user may see',
  handler: async (ctx) => {
    const term = String(ctx.query.q ?? '').trim().slice(0, 60);
    if (term.length < 2) return [];
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    const out: { type: string; label: string; page: string }[] = [];
    const add = async (perm: string, sql: string) => { if (ctx.perms.has(perm)) out.push(...await ctx.db.many(sql, [ctx.companyId, like])); };
    await add('masterdata.read', `SELECT kind AS type, name AS label, kind || 's' AS page FROM partners WHERE company_id=$1 AND name ILIKE $2 LIMIT 6`);
    await add('masterdata.read', `SELECT 'product' AS type, sku || ' · ' || name AS label, 'products' AS page FROM products WHERE company_id=$1 AND (sku ILIKE $2 OR name ILIKE $2 OR barcode ILIKE $2) LIMIT 6`);
    for (const [perm, kinds] of [['sales.read', "'quotation','sales_order','invoice'"], ['purchasing.read', "'purchase_request','purchase_order','bill'"]] as const) {
      await add(perm, `SELECT kind AS type, number AS label, kind AS page FROM trade_docs WHERE company_id=$1 AND kind IN (${kinds}) AND number ILIKE $2 LIMIT 6`);
    }
    return out;
  } });
