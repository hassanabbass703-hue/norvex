import { z } from 'zod';
import { bad, conflict, forbidden, notFound } from '../errors.js';
import { paginate, route, type Ctx } from '../http.js';
import { nextNumber, postJournal, type JLine } from '../ledger.js';
import { D, lineAmounts, m, q, slice, sum } from '../money.js';
import type { Permission } from '../permissions.js';
import { lockProducts, move, reserve } from '../stock.js';

const date = z.iso.date();
const qty = z.number().positive().max(1e9).multipleOf(0.0001);
const price = z.number().min(0).max(1e12).multipleOf(0.01);
const lines = z.array(z.object({
  productId: z.uuid(), qty, price, discount: z.number().min(0).max(100).default(0), taxRate: z.number().min(0).max(100).default(0),
})).min(1).max(200);
const picks = z.array(z.object({ lineId: z.uuid(), qty })).min(1).max(200);
const notes = z.string().max(1000).default('');
type NewLine = z.infer<typeof lines>[number];

async function partner(ctx: Ctx, id: string, kind: 'customer' | 'supplier') {
  const p = await ctx.db.maybe('SELECT * FROM partners WHERE id=$1 AND company_id=$2 AND kind=$3 AND active', [id, ctx.companyId, kind]);
  if (!p) throw notFound(kind === 'customer' ? 'Customer' : 'Supplier');
  return p;
}
async function warehouse(ctx: Ctx, id: string) {
  if (!(await ctx.db.maybe('SELECT 1 FROM warehouses WHERE id=$1 AND company_id=$2', [id, ctx.companyId]))) throw notFound('Warehouse');
}

interface Head { kind: string; prefix: string; status: string; date: string; partnerId?: string | null; warehouseId?: string | null; sourceId?: string | null; due?: string | null; notes?: string }
interface Row { productId: string; sourceLineId?: string | null; qty: string; price: string; discount: string; taxRate: string; net: string; tax: string; cost?: string }

async function createDoc(ctx: Ctx, head: Head, rows: Row[]) {
  const subtotal = sum(rows.map((r) => r.net));
  const tax = sum(rows.map((r) => r.tax));
  const number = await nextNumber(ctx, head.prefix);
  const doc = await ctx.db.one(
    `INSERT INTO trade_docs (company_id, kind, number, status, partner_id, warehouse_id, source_id, doc_date, due_date, notes, subtotal, tax, total, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, number, status, total`,
    [ctx.companyId, head.kind, number, head.status, head.partnerId ?? null, head.warehouseId ?? null, head.sourceId ?? null, head.date,
      head.due ?? null, head.notes ?? '', m(subtotal), m(tax), m(subtotal.plus(tax)), ctx.userId]);
  for (const r of rows) {
    await ctx.db.run(`INSERT INTO trade_lines (company_id, doc_id, product_id, source_line_id, qty, price, discount, tax_rate, net, tax, cost)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [ctx.companyId, doc.id, r.productId, r.sourceLineId ?? null, r.qty, r.price, r.discount, r.taxRate, r.net, r.tax, r.cost ?? '0']);
  }
  await ctx.audit('create', head.kind, doc.id, { number, total: doc.total });
  return doc;
}

async function priced(ctx: Ctx, input: NewLine[]): Promise<Row[]> {
  const found = await ctx.db.many('SELECT id FROM products WHERE company_id=$1 AND active AND id = ANY($2::uuid[])', [ctx.companyId, input.map((l) => l.productId)]);
  if (found.length !== new Set(input.map((l) => l.productId)).size) throw notFound('Active product');
  return input.map((l) => {
    const a = lineAmounts(l);
    return { productId: l.productId, qty: q(l.qty), price: m(l.price), discount: m(l.discount), taxRate: m(l.taxRate), net: m(a.net), tax: m(a.tax) };
  });
}

/** Row lock on the document serialises concurrent transitions, so it cannot be converted or billed twice. */
async function lockDoc(ctx: Ctx, id: string, kind: string, statuses: string[]) {
  const doc = await ctx.db.maybe('SELECT * FROM trade_docs WHERE id=$1 AND company_id=$2 AND kind=$3 FOR UPDATE', [id, ctx.companyId, kind]);
  if (!doc) throw notFound('Document');
  if (!statuses.includes(doc.status)) throw conflict(`${doc.number} is ${doc.status}; this action is not allowed`);
  const rows = await ctx.db.many(
    `SELECT l.*, p.is_stock, p.sku FROM trade_lines l JOIN products p ON p.id=l.product_id WHERE l.doc_id=$1 ORDER BY l.product_id, l.id`, [id]);
  return { doc, rows };
}
const setStatus = async (ctx: Ctx, id: string, status: string) => { await ctx.db.run('UPDATE trade_docs SET status=$2 WHERE id=$1', [id, status]); };

/** Recalculates an order's status from its lines. */
async function progress(ctx: Ctx, orderId: string) {
  const r = await ctx.db.one(
    `SELECT bool_and(l.billed = l.qty AND (NOT p.is_stock OR l.fulfilled = l.qty)) AS done, bool_or(l.billed > 0 OR l.fulfilled > 0) AS started
     FROM trade_lines l JOIN products p ON p.id=l.product_id WHERE l.doc_id=$1`, [orderId]);
  await setStatus(ctx, orderId, r.done ? 'done' : r.started ? 'partial' : 'open');
}

function selectLines(rows: any[], wanted: { lineId: string; qty: number }[], available: (r: any) => ReturnType<typeof D>) {
  if (new Set(wanted.map((w) => w.lineId)).size !== wanted.length) throw bad('A line was listed twice');
  return wanted.map((w) => {
    const row = rows.find((r) => r.id === w.lineId);
    if (!row) throw notFound('Line');
    if (D(w.qty).gt(available(row))) throw bad(`${row.sku}: only ${available(row).toString()} available for this action`, 'QUANTITY_EXCEEDED');
    return { row, qty: q(w.qty) };
  }).sort((a, b) => a.row.product_id.localeCompare(b.row.product_id));
}
const part = (row: any, done: string, now: string): Row => ({
  productId: row.product_id, sourceLineId: row.id, qty: now, price: row.price, discount: row.discount, taxRate: row.tax_rate,
  net: m(slice(row.net, row.qty, done, now)), tax: m(slice(row.tax, row.qty, done, now)),
});
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function approval(ctx: Ctx, kind: string, next: string) {
  const { doc } = await lockDoc(ctx, ctx.id, kind, ['pending']);
  if (doc.created_by === ctx.userId) throw forbidden('Segregation of duties: you cannot approve or reject your own document');
  await ctx.db.run('UPDATE trade_docs SET status=$2, approved_by=$3 WHERE id=$1', [doc.id, next, ctx.userId]);
  await ctx.audit(next === 'rejected' ? 'reject' : 'approve', kind, doc.id, ctx.body);
  return { id: doc.id, status: next };
}
function approvals(path: string, kind: string, perm: Permission, approvedStatus: string) {
  route({ method: 'post', path: `${path}/:id/approve`, perm, summary: `Approve ${kind}`, handler: (ctx) => approval(ctx, kind, approvedStatus) });
  route({ method: 'post', path: `${path}/:id/reject`, perm, summary: `Reject ${kind}`, body: z.object({ reason: z.string().trim().min(3).max(500) }),
    handler: (ctx) => approval(ctx, kind, 'rejected') });
}

// ---------- Reading ----------
const KINDS: [string, string, Permission][] = [
  ['/sales/quotations', 'quotation', 'sales.read'], ['/sales/orders', 'sales_order', 'sales.read'], ['/sales/deliveries', 'delivery', 'sales.read'],
  ['/sales/invoices', 'invoice', 'sales.read'], ['/sales/credit-notes', 'credit_note', 'sales.read'],
  ['/purchasing/requests', 'purchase_request', 'purchasing.read'], ['/purchasing/orders', 'purchase_order', 'purchasing.read'],
  ['/purchasing/receipts', 'goods_receipt', 'purchasing.read'], ['/purchasing/bills', 'bill', 'purchasing.read'],
  ['/purchasing/debit-notes', 'debit_note', 'purchasing.read'],
];
for (const [path, kind, perm] of KINDS) {
  route({ method: 'get', path, perm, summary: `List ${kind}`,
    handler: (ctx) => paginate(ctx, {
      sql: `SELECT d.id, d.number, d.doc_date, d.due_date, d.status, coalesce(p.name,'') AS partner, d.total, (d.total - d.settled) AS outstanding, d.created_at
            FROM trade_docs d LEFT JOIN partners p ON p.id=d.partner_id WHERE d.company_id=$1 AND d.kind=$2`,
      params: [ctx.companyId, kind], search: ['number', 'partner', 'status'],
      sort: ['number', 'doc_date', 'total', 'created_at', 'partner', 'status'], defaultSort: 'created_at' }) });
  route({ method: 'get', path: `${path}/:id`, perm, summary: `Get ${kind} with lines`,
    handler: async ({ db, companyId, id }) => {
      const doc = await db.maybe(`SELECT d.*, p.name AS partner, w.name AS warehouse, s.number AS source_number FROM trade_docs d
        LEFT JOIN partners p ON p.id=d.partner_id LEFT JOIN warehouses w ON w.id=d.warehouse_id LEFT JOIN trade_docs s ON s.id=d.source_id
        WHERE d.id=$1 AND d.company_id=$2 AND d.kind=$3`, [id, companyId, kind]);
      if (!doc) throw notFound('Document');
      const rows = await db.many(`SELECT l.id, l.product_id, pr.sku, pr.name, pr.is_stock, l.qty, l.price, l.discount, l.tax_rate, l.net, l.tax, l.fulfilled, l.billed, l.returned
        FROM trade_lines l JOIN products pr ON pr.id=l.product_id WHERE l.doc_id=$1 ORDER BY pr.sku, l.id`, [id]);
      const related = await db.many('SELECT id, kind, number, status, total FROM trade_docs WHERE source_id=$1 ORDER BY created_at', [id]);
      return { ...doc, lines: rows, related };
    } });
}

// ---------- Sales ----------
const saleHead = z.object({ partnerId: z.uuid(), date, notes, lines });
async function discountLimit(ctx: Ctx) { return Number((await ctx.db.one('SELECT discount_limit FROM companies WHERE id=$1', [ctx.companyId])).discount_limit); }

route({ method: 'post', path: '/sales/quotations', perm: 'sales.write', summary: 'Create quotation; large discounts need approval', body: saleHead,
  handler: async (ctx) => {
    await partner(ctx, ctx.body.partnerId, 'customer');
    const limit = await discountLimit(ctx);
    const status = ctx.body.lines.some((l) => l.discount > limit) ? 'pending' : 'approved';
    return createDoc(ctx, { kind: 'quotation', prefix: 'QT', status, date: ctx.body.date, partnerId: ctx.body.partnerId, notes: ctx.body.notes }, await priced(ctx, ctx.body.lines));
  } });
approvals('/sales/quotations', 'quotation', 'sales.approve', 'approved');

async function createOrder(ctx: Ctx, head: { partnerId: string; warehouseId: string; date: string; notes?: string; sourceId?: string }, rows: Row[]) {
  await warehouse(ctx, head.warehouseId);
  // Lock the customer so two orders cannot both slip under the credit limit.
  await ctx.db.run('SELECT 1 FROM partners WHERE id=$1 FOR UPDATE', [head.partnerId]);
  const customer = await partner(ctx, head.partnerId, 'customer');
  const order = await createDoc(ctx, { kind: 'sales_order', prefix: 'SO', status: 'open', ...head }, rows);
  if (D(customer.credit_limit).gt(0)) {
    const e = await ctx.db.one(
      `SELECT coalesce((SELECT sum(total - settled) FROM trade_docs WHERE partner_id=$1 AND kind='invoice'),0)
            + coalesce((SELECT sum((l.net + l.tax) * (l.qty - l.billed) / l.qty) FROM trade_lines l JOIN trade_docs d ON d.id=l.doc_id
                        WHERE d.partner_id=$1 AND d.kind='sales_order' AND d.status IN ('open','partial')),0) AS exposure`, [head.partnerId]);
    if (D(e.exposure).gt(customer.credit_limit)) throw bad(`Credit limit exceeded: exposure ${m(e.exposure)} against limit ${m(customer.credit_limit)}`, 'CREDIT_LIMIT');
  }
  const products = await lockProducts(ctx, rows.map((r) => r.productId));
  for (const r of [...rows].sort((a, b) => a.productId.localeCompare(b.productId))) {
    if (products.get(r.productId)!.is_stock) await reserve(ctx, r.productId, head.warehouseId, r.qty);
  }
  return order;
}

route({ method: 'post', path: '/sales/orders', perm: 'sales.write', summary: 'Create sales order and reserve stock', body: saleHead.extend({ warehouseId: z.uuid() }),
  handler: async (ctx) => {
    const limit = await discountLimit(ctx);
    if (ctx.body.lines.some((l) => l.discount > limit)) throw bad(`Discounts above ${limit}% need an approved quotation`, 'APPROVAL_REQUIRED');
    return createOrder(ctx, ctx.body, await priced(ctx, ctx.body.lines));
  } });

route({ method: 'post', path: '/sales/quotations/:id/convert', perm: 'sales.write', summary: 'Convert approved quotation to sales order',
  body: z.object({ warehouseId: z.uuid(), date }),
  handler: async (ctx) => {
    const { doc, rows } = await lockDoc(ctx, ctx.id, 'quotation', ['approved']);
    const order = await createOrder(ctx, { partnerId: doc.partner_id, warehouseId: ctx.body.warehouseId, date: ctx.body.date, sourceId: doc.id },
      rows.map((r) => ({ productId: r.product_id, sourceLineId: r.id, qty: r.qty, price: r.price, discount: r.discount, taxRate: r.tax_rate, net: r.net, tax: r.tax })));
    await setStatus(ctx, doc.id, 'converted');
    return order;
  } });

route({ method: 'post', path: '/sales/orders/:id/cancel', perm: 'sales.write', summary: 'Cancel an untouched order and release stock',
  handler: async (ctx) => {
    const { doc, rows } = await lockDoc(ctx, ctx.id, 'sales_order', ['open']);
    await lockProducts(ctx, rows.map((r) => r.product_id));
    for (const r of rows.filter((x) => x.is_stock)) {
      await ctx.db.run('UPDATE inventory_balances SET reserved = reserved - $3 WHERE product_id=$1 AND warehouse_id=$2', [r.product_id, doc.warehouse_id, r.qty]);
    }
    await setStatus(ctx, doc.id, 'cancelled');
    await ctx.audit('cancel', 'sales_order', doc.id);
  } });

route({ method: 'post', path: '/sales/orders/:id/deliver', perm: 'inventory.write', summary: 'Deliver (part of) an order; posts cost of goods sold',
  body: z.object({ date, lines: picks }),
  handler: async (ctx) => {
    const { doc, rows } = await lockDoc(ctx, ctx.id, 'sales_order', ['open', 'partial']);
    const chosen = selectLines(rows.filter((r) => r.is_stock), ctx.body.lines, (r) => D(r.qty).minus(r.fulfilled));
    await lockProducts(ctx, chosen.map((c) => c.row.product_id));
    const out: Row[] = [];
    for (const c of chosen) {
      const cost = await move(ctx, { productId: c.row.product_id, warehouseId: doc.warehouse_id, qty: D(c.qty).negated().toString(), reason: 'delivery', sourceId: doc.id, releaseReserved: true });
      await ctx.db.run('UPDATE trade_lines SET fulfilled = fulfilled + $2, cost = cost + $3 WHERE id=$1', [c.row.id, c.qty, cost]);
      out.push({ ...part(c.row, c.row.fulfilled, c.qty), cost });
    }
    const delivery = await createDoc(ctx, { kind: 'delivery', prefix: 'DN', status: 'done', date: ctx.body.date, partnerId: doc.partner_id, warehouseId: doc.warehouse_id, sourceId: doc.id }, out);
    const cogs = m(sum(out.map((r) => r.cost!)));
    await postJournal(ctx, { date: ctx.body.date, memo: `Cost of goods ${delivery.number}`, sourceType: 'delivery', sourceId: delivery.id,
      lines: [{ account: 'cogs', debit: cogs }, { account: 'inventory', credit: cogs }] });
    await progress(ctx, doc.id);
    return delivery;
  } });

route({ method: 'post', path: '/sales/orders/:id/invoice', perm: 'sales.write', summary: 'Invoice everything delivered and not yet billed; posts receivable',
  body: z.object({ date }),
  handler: async (ctx) => {
    const { doc, rows } = await lockDoc(ctx, ctx.id, 'sales_order', ['open', 'partial']);
    const open = rows.map((r) => ({ r, now: D(r.is_stock ? r.fulfilled : r.qty).minus(r.billed) })).filter((x) => x.now.gt(0));
    if (!open.length) throw bad('Nothing to invoice yet. Deliver goods first.');
    const out = open.map((x) => part(x.r, x.r.billed, q(x.now)));
    for (const x of open) await ctx.db.run('UPDATE trade_lines SET billed = billed + $2 WHERE id=$1', [x.r.id, q(x.now)]);
    const customer = await ctx.db.one('SELECT payment_days FROM partners WHERE id=$1', [doc.partner_id]);
    const inv = await createDoc(ctx, { kind: 'invoice', prefix: 'INV', status: 'open', date: ctx.body.date, due: addDays(ctx.body.date, customer.payment_days),
      partnerId: doc.partner_id, warehouseId: doc.warehouse_id, sourceId: doc.id }, out);
    const tax = m(sum(out.map((r) => r.tax)));
    await postJournal(ctx, { date: ctx.body.date, memo: `Sales invoice ${inv.number}`, sourceType: 'invoice', sourceId: inv.id,
      lines: [{ account: 'ar', debit: inv.total }, { account: 'revenue', credit: m(sum(out.map((r) => r.net))) }, { account: 'output_tax', credit: tax }] });
    await progress(ctx, doc.id);
    return inv;
  } });

async function settle(ctx: Ctx, doc: any, amount: string) {
  const settled = D(doc.settled).plus(amount);
  if (settled.gt(doc.total)) throw bad(`The amount is more than the ${m(D(doc.total).minus(doc.settled))} outstanding on ${doc.number}. Refunds are not supported.`);
  await ctx.db.run('UPDATE trade_docs SET settled=$2, status=$3 WHERE id=$1', [doc.id, m(settled), settled.eq(doc.total) ? 'paid' : 'partial']);
}

route({ method: 'post', path: '/sales/invoices/:id/credit', perm: 'sales.approve', summary: 'Credit note, optionally returning goods to stock',
  body: z.object({ date, restock: z.boolean().default(true), lines: picks }),
  handler: async (ctx) => {
    const { doc, rows } = await lockDoc(ctx, ctx.id, 'invoice', ['open', 'partial']);
    const chosen = selectLines(rows, ctx.body.lines, (r) => D(r.qty).minus(r.returned));
    await lockProducts(ctx, chosen.map((c) => c.row.product_id));
    const out: Row[] = [];
    let restockValue = D(0);
    for (const c of chosen) {
      const row = part(c.row, c.row.returned, c.qty);
      await ctx.db.run('UPDATE trade_lines SET returned = returned + $2 WHERE id=$1', [c.row.id, c.qty]);
      if (ctx.body.restock && c.row.is_stock) {
        // Goods come back at the average cost they left at.
        const order = await ctx.db.one('SELECT cost, fulfilled, returned FROM trade_lines WHERE id=$1 FOR UPDATE', [c.row.source_line_id]);
        const value = m(slice(order.cost, order.fulfilled, order.returned, c.qty));
        await ctx.db.run('UPDATE trade_lines SET returned = returned + $2 WHERE id=$1', [c.row.source_line_id, c.qty]);
        await move(ctx, { productId: c.row.product_id, warehouseId: doc.warehouse_id, qty: c.qty, value, reason: 'sales_return', sourceId: doc.id });
        restockValue = restockValue.plus(value);
        row.cost = value;
      }
      out.push(row);
    }
    const note = await createDoc(ctx, { kind: 'credit_note', prefix: 'CN', status: 'posted', date: ctx.body.date, partnerId: doc.partner_id, sourceId: doc.id }, out);
    await settle(ctx, doc, note.total);
    await postJournal(ctx, { date: ctx.body.date, memo: `Credit note ${note.number} for ${doc.number}`, sourceType: 'credit_note', sourceId: note.id, lines: [
      { account: 'revenue', debit: m(sum(out.map((r) => r.net))) }, { account: 'output_tax', debit: m(sum(out.map((r) => r.tax))) }, { account: 'ar', credit: note.total },
      { account: 'inventory', debit: m(restockValue) }, { account: 'cogs', credit: m(restockValue) },
    ] });
    return note;
  } });

// ---------- Purchasing ----------
route({ method: 'post', path: '/purchasing/requests', perm: 'purchasing.write', summary: 'Create purchase request (needs approval)', body: z.object({ date, notes, lines }),
  handler: async (ctx) => createDoc(ctx, { kind: 'purchase_request', prefix: 'PR', status: 'pending', date: ctx.body.date, notes: ctx.body.notes }, await priced(ctx, ctx.body.lines)) });
approvals('/purchasing/requests', 'purchase_request', 'purchasing.approve', 'approved');

const poHead = z.object({ partnerId: z.uuid(), warehouseId: z.uuid(), date, notes });
async function createPo(ctx: Ctx, head: z.infer<typeof poHead> & { sourceId?: string }, rows: Row[]) {
  await partner(ctx, head.partnerId, 'supplier');
  await warehouse(ctx, head.warehouseId);
  return createDoc(ctx, { kind: 'purchase_order', prefix: 'PO', status: 'pending', ...head }, rows);
}
route({ method: 'post', path: '/purchasing/orders', perm: 'purchasing.write', summary: 'Create purchase order (needs approval)', body: poHead.extend({ lines }),
  handler: async (ctx) => createPo(ctx, ctx.body, await priced(ctx, ctx.body.lines)) });
route({ method: 'post', path: '/purchasing/requests/:id/order', perm: 'purchasing.write', summary: 'Select supplier and raise order from approved request', body: poHead,
  handler: async (ctx) => {
    const { doc, rows } = await lockDoc(ctx, ctx.id, 'purchase_request', ['approved']);
    const order = await createPo(ctx, { ...ctx.body, sourceId: doc.id },
      rows.map((r) => ({ productId: r.product_id, sourceLineId: r.id, qty: r.qty, price: r.price, discount: r.discount, taxRate: r.tax_rate, net: r.net, tax: r.tax })));
    await setStatus(ctx, doc.id, 'converted');
    return order;
  } });
approvals('/purchasing/orders', 'purchase_order', 'purchasing.approve', 'open');

route({ method: 'post', path: '/purchasing/orders/:id/receive', perm: 'inventory.write', summary: 'Receive goods; updates stock and GRNI',
  body: z.object({ date, lines: picks }),
  handler: async (ctx) => {
    const { doc, rows } = await lockDoc(ctx, ctx.id, 'purchase_order', ['open', 'partial']);
    const chosen = selectLines(rows.filter((r) => r.is_stock), ctx.body.lines, (r) => D(r.qty).minus(r.fulfilled));
    await lockProducts(ctx, chosen.map((c) => c.row.product_id));
    const out: Row[] = [];
    for (const c of chosen) {
      const row = part(c.row, c.row.fulfilled, c.qty);
      await move(ctx, { productId: c.row.product_id, warehouseId: doc.warehouse_id, qty: c.qty, value: row.net, reason: 'goods_receipt', sourceId: doc.id });
      await ctx.db.run('UPDATE trade_lines SET fulfilled = fulfilled + $2 WHERE id=$1', [c.row.id, c.qty]);
      out.push(row);
    }
    const grn = await createDoc(ctx, { kind: 'goods_receipt', prefix: 'GRN', status: 'done', date: ctx.body.date, partnerId: doc.partner_id, warehouseId: doc.warehouse_id, sourceId: doc.id }, out);
    const value = m(sum(out.map((r) => r.net)));
    await postJournal(ctx, { date: ctx.body.date, memo: `Goods received ${grn.number}`, sourceType: 'goods_receipt', sourceId: grn.id,
      lines: [{ account: 'inventory', debit: value }, { account: 'grni', credit: value }] });
    await progress(ctx, doc.id);
    return grn;
  } });

route({ method: 'post', path: '/purchasing/orders/:id/bill', perm: 'purchasing.write', summary: 'Record supplier bill for received goods; a price change needs purchasing.approve',
  body: z.object({ date, supplierRef: z.string().trim().min(1).max(60), lines: z.array(z.object({ lineId: z.uuid(), qty, price: price.optional() })).min(1) }),
  handler: async (ctx) => {
    const { doc, rows } = await lockDoc(ctx, ctx.id, 'purchase_order', ['open', 'partial']);
    const chosen = selectLines(rows, ctx.body.lines, (r) => D(r.is_stock ? r.fulfilled : r.qty).minus(r.billed));
    const ref = `Supplier ref: ${ctx.body.supplierRef}`;
    if (await ctx.db.maybe("SELECT 1 FROM trade_docs WHERE company_id=$1 AND kind='bill' AND partner_id=$2 AND lower(notes)=lower($3)", [ctx.companyId, doc.partner_id, ref])) {
      throw conflict('A bill with this supplier reference already exists');
    }
    const out: Row[] = [];
    let clearing = D(0), variance = D(0), services = D(0);
    for (const c of chosen) {
      const row = part(c.row, c.row.billed, c.qty);
      const orderNet = D(row.net);
      const override = ctx.body.lines.find((l) => l.lineId === c.row.id)!.price;
      if (override !== undefined && !D(override).eq(c.row.price)) {
        if (!ctx.perms.has('purchasing.approve')) throw forbidden('Billing at a price different from the order needs purchase approval rights');
        const a = lineAmounts({ qty: c.qty, price: override, discount: c.row.discount, taxRate: c.row.tax_rate });
        Object.assign(row, { price: m(override), net: m(a.net), tax: m(a.tax) });
      }
      if (c.row.is_stock) { clearing = clearing.plus(orderNet); variance = variance.plus(D(row.net).minus(orderNet)); }
      else services = services.plus(row.net);
      await ctx.db.run('UPDATE trade_lines SET billed = billed + $2 WHERE id=$1', [c.row.id, c.qty]);
      out.push(row);
    }
    const supplier = await ctx.db.one('SELECT payment_days FROM partners WHERE id=$1', [doc.partner_id]);
    const bill = await createDoc(ctx, { kind: 'bill', prefix: 'BILL', status: 'open', date: ctx.body.date, due: addDays(ctx.body.date, supplier.payment_days),
      partnerId: doc.partner_id, warehouseId: doc.warehouse_id, sourceId: doc.id, notes: ref }, out);
    const journal: JLine[] = [
      { account: 'grni', debit: m(clearing) }, { account: 'ppv', debit: m(variance) }, { account: 'services', debit: m(services) },
      { account: 'input_tax', debit: m(sum(out.map((r) => r.tax))) }, { account: 'ap', credit: bill.total },
    ];
    await postJournal(ctx, { date: ctx.body.date, memo: `Supplier bill ${bill.number}`, sourceType: 'bill', sourceId: bill.id, lines: journal });
    await progress(ctx, doc.id);
    return bill;
  } });

route({ method: 'post', path: '/purchasing/bills/:id/debit', perm: 'purchasing.approve', summary: 'Purchase return: debit note and stock issue',
  body: z.object({ date, lines: picks }),
  handler: async (ctx) => {
    const { doc, rows } = await lockDoc(ctx, ctx.id, 'bill', ['open', 'partial']);
    const chosen = selectLines(rows.filter((r) => r.is_stock), ctx.body.lines, (r) => D(r.qty).minus(r.returned));
    await lockProducts(ctx, chosen.map((c) => c.row.product_id));
    const out: Row[] = [];
    let cost = D(0);
    for (const c of chosen) {
      const value = await move(ctx, { productId: c.row.product_id, warehouseId: doc.warehouse_id, qty: D(c.qty).negated().toString(), reason: 'purchase_return', sourceId: doc.id });
      cost = cost.plus(value);
      out.push({ ...part(c.row, c.row.returned, c.qty), cost: value });
      await ctx.db.run('UPDATE trade_lines SET returned = returned + $2 WHERE id=$1', [c.row.id, c.qty]);
    }
    const note = await createDoc(ctx, { kind: 'debit_note', prefix: 'DBN', status: 'posted', date: ctx.body.date, partnerId: doc.partner_id, sourceId: doc.id }, out);
    await settle(ctx, doc, note.total);
    const net = sum(out.map((r) => r.net));
    await postJournal(ctx, { date: ctx.body.date, memo: `Debit note ${note.number} for ${doc.number}`, sourceType: 'debit_note', sourceId: note.id, lines: [
      { account: 'ap', debit: note.total }, { account: 'input_tax', credit: m(sum(out.map((r) => r.tax))) },
      { account: 'inventory', credit: m(cost) }, { account: 'ppv', credit: m(net.minus(cost)) },
    ] });
    return note;
  } });

export { settle };
