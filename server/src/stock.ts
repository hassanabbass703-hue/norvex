import type { Ctx } from './http.js';
import { bad, notFound } from './errors.js';
import { D, m, money, q } from './money.js';

/** Lock products in a stable order before any stock change, so concurrent requests queue instead of overselling. */
export async function lockProducts(ctx: Ctx, ids: string[]) {
  const rows = await ctx.db.many(
    'SELECT * FROM products WHERE company_id=$1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE', [ctx.companyId, ids]);
  if (rows.length !== new Set(ids).size) throw notFound('Product');
  return new Map(rows.map((r) => [r.id as string, r]));
}

export async function balance(ctx: Ctx, productId: string, warehouseId: string) {
  await ctx.db.run(
    'INSERT INTO inventory_balances (company_id, product_id, warehouse_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
    [ctx.companyId, productId, warehouseId]);
  return ctx.db.one('SELECT on_hand, reserved FROM inventory_balances WHERE product_id=$1 AND warehouse_id=$2 FOR UPDATE', [productId, warehouseId]);
}

export async function reserve(ctx: Ctx, productId: string, warehouseId: string, qty: string) {
  const b = await balance(ctx, productId, warehouseId);
  const free = D(b.on_hand).minus(b.reserved);
  if (D(qty).gt(free)) {
    const p = await ctx.db.one('SELECT sku FROM products WHERE id=$1', [productId]);
    throw bad(`Not enough stock of ${p.sku}: ${D(qty).toString()} needed, ${free.toString()} available`, 'INSUFFICIENT_STOCK');
  }
  await ctx.db.run('UPDATE inventory_balances SET reserved = reserved + $3 WHERE product_id=$1 AND warehouse_id=$2', [productId, warehouseId, qty]);
}

interface Move { productId: string; warehouseId: string; qty: string; reason: string; sourceId: string; value?: string; releaseReserved?: boolean; keepValue?: boolean }

/**
 * The only place stock quantity and value change. Positive qty is a receipt at `value`;
 * negative qty is an issue at weighted-average cost. `keepValue` is used by transfers,
 * which move units between warehouses without changing company-wide valuation.
 * Returns the absolute value moved.
 */
export async function move(ctx: Ctx, mv: Move): Promise<string> {
  const product = (await lockProducts(ctx, [mv.productId])).get(mv.productId)!;
  const b = await balance(ctx, mv.productId, mv.warehouseId);
  const qty = D(mv.qty);
  const release = mv.releaseReserved ? qty.abs() : D(0);
  const onHand = D(b.on_hand).plus(qty);
  if (onHand.lt(D(b.reserved).minus(release))) throw bad(`Not enough unreserved stock of ${product.sku} in this warehouse`, 'INSUFFICIENT_STOCK');

  let value = D(0);
  if (!mv.keepValue) {
    if (qty.gt(0)) value = money(mv.value ?? 0);
    else {
      const held = D(product.stock_qty);
      const out = qty.abs();
      // Taking the last unit takes the whole remaining value, so no rounding residue is left behind.
      value = out.eq(held) ? D(product.stock_value) : money(D(product.stock_value).times(out).dividedBy(held));
      value = value.negated();
    }
    await ctx.db.run('UPDATE products SET stock_qty = stock_qty + $2, stock_value = stock_value + $3 WHERE id=$1', [mv.productId, q(qty), m(value)]);
  }
  await ctx.db.run('UPDATE inventory_balances SET on_hand = $3, reserved = reserved - $4 WHERE product_id=$1 AND warehouse_id=$2',
    [mv.productId, mv.warehouseId, q(onHand), q(release)]);
  await ctx.db.run(
    'INSERT INTO inventory_movements (company_id, product_id, warehouse_id, qty, value, reason, source_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [ctx.companyId, mv.productId, mv.warehouseId, q(qty), m(value), mv.reason, mv.sourceId, ctx.userId]);
  return m(value.abs());
}
