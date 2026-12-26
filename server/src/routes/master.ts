import { z } from 'zod';
import { notFound } from '../errors.js';
import { paginate, route } from '../http.js';

const text = z.string().trim().max(300).default('');
const amount = z.number().min(0).max(1e12).default(0);

for (const [path, kind] of [['customers', 'customer'], ['suppliers', 'supplier']] as const) {
  const body = z.object({
    name: z.string().trim().min(2).max(150), email: z.union([z.email(), z.literal('')]).default(''), phone: text, address: text,
    creditLimit: amount, paymentDays: z.number().int().min(0).max(365).default(30), active: z.boolean().default(true),
  });
  const values = (b: z.infer<typeof body>) => [b.name, b.email, b.phone, b.address, b.creditLimit, b.paymentDays, b.active];

  route({ method: 'get', path: `/${path}`, perm: 'masterdata.read', summary: `List ${path}`,
    handler: async (ctx) => paginate(ctx, {
      sql: `SELECT p.id, p.name, p.email, p.phone, p.address, p.credit_limit, p.payment_days, p.active,
              coalesce((SELECT sum(total - settled) FROM trade_docs d WHERE d.partner_id = p.id AND d.kind = $3),0)::numeric(18,2) AS balance
            FROM partners p WHERE p.company_id=$1 AND p.kind=$2`,
      params: [ctx.companyId, kind, kind === 'customer' ? 'invoice' : 'bill'],
      search: ['name', 'email', 'phone'], sort: ['name', 'balance'], defaultSort: 'name' }) });
  route({ method: 'post', path: `/${path}`, perm: 'masterdata.write', summary: `Create ${kind}`, body,
    handler: async ({ db, companyId, body: b, audit }) => {
      const r = await db.one(`INSERT INTO partners (company_id, kind, name, email, phone, address, credit_limit, payment_days, active)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [companyId, kind, ...values(b)]);
      await audit('create', kind, r.id, b); return r;
    } });
  route({ method: 'put', path: `/${path}/:id`, perm: 'masterdata.write', summary: `Update ${kind}`, body,
    handler: async ({ db, companyId, id, body: b, audit }) => {
      const n = await db.run(`UPDATE partners SET name=$4, email=$5, phone=$6, address=$7, credit_limit=$8, payment_days=$9, active=$10
        WHERE id=$1 AND company_id=$2 AND kind=$3`, [id, companyId, kind, ...values(b)]);
      if (!n) throw notFound(); await audit('update', kind, id, b);
    } });
}

const product = z.object({
  sku: z.string().trim().min(1).max(50), name: z.string().trim().min(2).max(150), barcode: text, unit: z.string().trim().min(1).max(20).default('unit'),
  isStock: z.boolean().default(true), salePrice: amount, purchasePrice: amount, taxRate: z.number().min(0).max(100).default(0),
  reorderPoint: amount, active: z.boolean().default(true),
});

route({ method: 'get', path: '/products', perm: 'masterdata.read', summary: 'List products with stock on hand',
  handler: async (ctx) => paginate(ctx, {
    sql: `SELECT id, sku, name, barcode, unit, is_stock, sale_price, purchase_price, tax_rate, reorder_point, stock_qty, stock_value, active,
            (is_stock AND active AND stock_qty <= reorder_point) AS low_stock FROM products WHERE company_id=$1`,
    params: [ctx.companyId], search: ['sku', 'name', 'barcode'], sort: ['sku', 'name', 'stock_qty', 'sale_price'], defaultSort: 'sku' }) });
route({ method: 'post', path: '/products', perm: 'masterdata.write', summary: 'Create product', body: product,
  handler: async ({ db, companyId, body: b, audit }) => {
    const r = await db.one(`INSERT INTO products (company_id, sku, name, barcode, unit, is_stock, sale_price, purchase_price, tax_rate, reorder_point, active)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [companyId, b.sku, b.name, b.barcode, b.unit, b.isStock, b.salePrice, b.purchasePrice, b.taxRate, b.reorderPoint, b.active]);
    await audit('create', 'product', r.id, b); return r;
  } });
route({ method: 'put', path: '/products/:id', perm: 'masterdata.write', summary: 'Update product (stock type cannot change)', body: product,
  handler: async ({ db, companyId, id, body: b, audit }) => {
    const n = await db.run(`UPDATE products SET sku=$3, name=$4, barcode=$5, unit=$6, sale_price=$7, purchase_price=$8, tax_rate=$9, reorder_point=$10, active=$11
      WHERE id=$1 AND company_id=$2`, [id, companyId, b.sku, b.name, b.barcode, b.unit, b.salePrice, b.purchasePrice, b.taxRate, b.reorderPoint, b.active]);
    if (!n) throw notFound(); await audit('update', 'product', id, b);
  } });

route({ method: 'get', path: '/warehouses', perm: 'masterdata.read', summary: 'List warehouses',
  handler: async ({ db, companyId }) => db.many(
    'SELECT w.id, w.name, b.name AS branch FROM warehouses w JOIN branches b ON b.id=w.branch_id WHERE w.company_id=$1 ORDER BY w.name', [companyId]) });
route({ method: 'post', path: '/warehouses', perm: 'inventory.approve', summary: 'Create warehouse',
  body: z.object({ name: z.string().trim().min(2).max(100), branchId: z.uuid() }),
  handler: async ({ db, companyId, body, audit }) => {
    const r = await db.one('INSERT INTO warehouses (company_id, branch_id, name) VALUES ($1,$2,$3) RETURNING id', [companyId, body.branchId, body.name]);
    await audit('create', 'warehouse', r.id, body); return r;
  } });
