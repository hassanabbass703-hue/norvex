import { z } from 'zod';
import { route, type Ctx } from '../http.js';
import { D, m } from '../money.js';
import { integrity } from './reports.js';

const widget = z.object({ id: z.string().max(30), hidden: z.boolean(), span: z.number().int().min(3).max(12) });
const preferences = z.strictObject({
  theme: z.enum(['system', 'dark', 'light']).optional(),
  accent: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  density: z.enum(['comfortable', 'compact']).optional(),
  radius: z.number().int().min(0).max(22).optional(),
  fontSize: z.number().int().min(13).max(17).optional(),
  sidebar: z.enum(['full', 'icons']).optional(),
  background: z.enum(['aurora', 'plain']).optional(),
  startPage: z.string().max(40).optional(),
  dashboard: z.array(widget).max(30).optional(),
  columns: z.record(z.string().max(40), z.array(z.string().max(40)).max(30)).optional(),
});

route({ method: 'get', path: '/preferences', perm: 'session', company: false, summary: 'Own appearance and layout preferences',
  handler: async ({ db, userId }) => (await db.maybe('SELECT data FROM user_preferences WHERE user_id=$1', [userId]))?.data ?? {} });
route({ method: 'put', path: '/preferences', perm: 'session', company: false, summary: 'Save own preferences', body: preferences,
  handler: async ({ db, userId, body }) => {
    await db.run('INSERT INTO user_preferences (user_id, data) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET data=$2, updated_at=now()', [userId, JSON.stringify(body)]);
  } });

/** Rule-based suggestions computed from the company's own records. Each one appears only to users allowed to see its source. */
route({ method: 'get', path: '/insights', perm: 'session', summary: 'Suggestions calculated from current records',
  handler: async (ctx: Ctx) => {
    const { db, companyId, perms } = ctx;
    const items: { level: 'bad' | 'warn' | 'info'; title: string; detail: string; page: string; amount?: string }[] = [];
    let reorder: any[] = [];
    if (perms.has('accounting.read') && !(await integrity(ctx)).ok) {
      items.push({ level: 'bad', title: 'Books do not reconcile', detail: 'Open Reports, then Reconciliation checks.', page: 'reports' });
    }
    if (perms.has('sales.read')) {
      const r = await db.one(`SELECT count(*)::int AS n, coalesce(sum(total-settled),0)::numeric(18,2) AS v FROM trade_docs
        WHERE company_id=$1 AND kind='invoice' AND total > settled AND due_date < current_date`, [companyId]);
      if (r.n) items.push({ level: 'bad', title: `${r.n} overdue invoice(s)`, detail: 'still to collect. Follow up with these customers.', amount: r.v, page: 'invoice' });
    }
    if (perms.has('purchasing.read')) {
      const r = await db.one(`SELECT count(*)::int AS n, coalesce(sum(total-settled),0)::numeric(18,2) AS v FROM trade_docs
        WHERE company_id=$1 AND kind='bill' AND total > settled AND due_date <= current_date + 7`, [companyId]);
      if (r.n) items.push({ level: 'warn', title: `${r.n} bill(s) due within 7 days or overdue`, detail: 'to pay.', amount: r.v, page: 'bill' });
    }
    if (perms.has('accounting.read')) {
      const r = await db.one(`SELECT coalesce(sum(l.debit-l.credit) FILTER (WHERE a.is_cash),0)::numeric(18,2) AS cash,
          coalesce(sum(l.credit-l.debit) FILTER (WHERE a.system_key='ap'),0)::numeric(18,2) AS ap
        FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id AND j.status='posted' JOIN accounts a ON a.id=l.account_id WHERE a.company_id=$1`, [companyId]);
      if (D(r.ap).gt(r.cash)) items.push({ level: 'warn', title: 'Cash is below what you owe suppliers', detail: 'is the shortfall between cash and supplier bills.', amount: m(D(r.ap).minus(r.cash)), page: 'reports' });
    }
    if (perms.has('inventory.read')) {
      // Demand = units delivered in the last 30 days. Suggest enough for 30 more days plus the reorder point, less what is already ordered.
      const rows = await db.many(`SELECT p.id, p.sku, p.name, p.stock_qty, p.reorder_point, p.purchase_price, p.tax_rate,
          coalesce((SELECT -sum(v.qty) FROM inventory_movements v WHERE v.product_id=p.id AND v.reason='delivery' AND v.at > now() - interval '30 days'),0) AS used,
          coalesce((SELECT sum(l.qty - l.fulfilled) FROM trade_lines l JOIN trade_docs d ON d.id=l.doc_id
            WHERE l.product_id=p.id AND d.kind='purchase_order' AND d.status IN ('pending','open','partial')),0) AS on_order
        FROM products p WHERE p.company_id=$1 AND p.is_stock AND p.active`, [companyId]);
      reorder = rows.flatMap((p) => {
        const daily = D(p.used).div(30);
        const cover = daily.gt(0) ? D(p.stock_qty).div(daily).floor().toNumber() : null;
        const low = D(p.reorder_point).gt(0) && D(p.stock_qty).lte(p.reorder_point);
        if (!low && !(cover !== null && cover < 14)) return [];
        const suggest = D(p.used).plus(p.reorder_point).minus(p.stock_qty).minus(p.on_order).ceil();
        return suggest.gt(0) ? [{ productId: p.id, sku: p.sku, name: p.name, stock: p.stock_qty, onOrder: p.on_order, daysOfCover: cover, suggest: suggest.toNumber(), price: m(p.purchase_price), taxRate: p.tax_rate }] : [];
      }).slice(0, 20);
      if (reorder.length) items.push({ level: 'warn', title: `${reorder.length} product(s) to reorder`, detail: 'Based on reorder points and the last 30 days of deliveries.', page: 'approvals' });
    }
    return { items, reorder };
  } });

route({ method: 'get', path: '/approvals', perm: 'session', summary: 'Everything waiting for this user to approve',
  handler: async ({ db, companyId, perms, userId }) => {
    const out: any[] = [];
    const add = async (perm: string, sql: string) => {
      if (perms.has(perm)) out.push(...await db.many(sql, [companyId, userId]));
    };
    await add('sales.approve', `SELECT id, 'quotation' AS type, number, total AS amount, created_at, created_by=$2 AS own, '/sales/quotations' AS path FROM trade_docs WHERE company_id=$1 AND kind='quotation' AND status='pending'`);
    for (const [kind, path] of [['purchase_request', '/purchasing/requests'], ['purchase_order', '/purchasing/orders']]) {
      await add('purchasing.approve', `SELECT id, '${kind}' AS type, number, total AS amount, created_at, created_by=$2 AS own, '${path}' AS path FROM trade_docs WHERE company_id=$1 AND kind='${kind}' AND status='pending'`);
    }
    await add('expenses.approve', `SELECT id, 'expense' AS type, number, amount, expense_date::timestamptz AS created_at, created_by=$2 AS own, '/expenses' AS path FROM expenses WHERE company_id=$1 AND status='pending'`);
    await add('inventory.approve', `SELECT id, 'adjustment' AS type, number, NULL::numeric AS amount, created_at, created_by=$2 AS own, '/inventory/adjustments' AS path FROM stock_requests WHERE company_id=$1 AND kind='adjustment' AND status='pending'`);
    await add('accounting.approve', `SELECT j.id, 'journal' AS type, number, (SELECT sum(debit) FROM journal_lines l WHERE l.entry_id=j.id) AS amount, created_at, created_by=$2 AS own, '/accounting/journals' AS path FROM journal_entries j WHERE company_id=$1 AND status='draft'`);
    return out.sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
  } });

route({ method: 'get', path: '/analytics/top', perm: 'reports.read', summary: 'Best customers and products by invoiced net value',
  handler: async ({ db, companyId, query }) => {
    const from = z.iso.date().catch('1900-01-01').parse(query.from), to = z.iso.date().catch('9999-12-31').parse(query.to);
    const customers = await db.many(`SELECT p.name, sum(d.subtotal)::numeric(18,2) AS value FROM trade_docs d JOIN partners p ON p.id=d.partner_id
      WHERE d.company_id=$1 AND d.kind='invoice' AND d.doc_date BETWEEN $2 AND $3 GROUP BY p.id ORDER BY value DESC LIMIT 5`, [companyId, from, to]);
    const products = await db.many(`SELECT p.name, sum(l.net)::numeric(18,2) AS value FROM trade_lines l JOIN trade_docs d ON d.id=l.doc_id JOIN products p ON p.id=l.product_id
      WHERE d.company_id=$1 AND d.kind='invoice' AND d.doc_date BETWEEN $2 AND $3 GROUP BY p.id ORDER BY value DESC LIMIT 5`, [companyId, from, to]);
    return { customers, products };
  } });
