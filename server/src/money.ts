import { Decimal } from 'decimal.js';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export const D = (v: Decimal.Value) => new Decimal(v);
export const money = (v: Decimal.Value) => D(v).toDecimalPlaces(2);
export const m = (v: Decimal.Value) => money(v).toFixed(2);
export const q = (v: Decimal.Value) => D(v).toDecimalPlaces(4).toFixed(4);
export const sum = (values: Decimal.Value[]) => values.reduce<Decimal>((a, b) => a.plus(b), D(0));

export interface LineInput { qty: Decimal.Value; price: Decimal.Value; discount?: Decimal.Value; taxRate?: Decimal.Value }
/** Net is rounded first, tax is computed on the rounded net. */
export function lineAmounts(l: LineInput) {
  const net = money(D(l.qty).times(l.price).times(D(100).minus(l.discount ?? 0)).dividedBy(100));
  const tax = money(net.times(l.taxRate ?? 0).dividedBy(100));
  return { net, tax };
}
/** Share of a line amount for the next slice of quantity. Slices always add up to the whole, with no lost cents. */
export function slice(total: Decimal.Value, lineQty: Decimal.Value, doneBefore: Decimal.Value, now: Decimal.Value) {
  const upTo = (x: Decimal) => money(D(total).times(x).dividedBy(lineQty));
  return upTo(D(doneBefore).plus(now)).minus(upTo(D(doneBefore)));
}
