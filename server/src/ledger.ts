import type { Ctx } from './http.js';
import { bad } from './errors.js';
import { D, m, sum } from './money.js';

export const SYSTEM_ACCOUNTS = [
  ['1000', 'Cash', 'asset', 'cash', true], ['1010', 'Bank', 'asset', 'bank', true],
  ['1100', 'Accounts receivable', 'asset', 'ar', false], ['1200', 'Inventory', 'asset', 'inventory', false],
  ['1300', 'Input tax recoverable', 'asset', 'input_tax', false],
  ['2000', 'Accounts payable', 'liability', 'ap', false], ['2050', 'Goods received not invoiced', 'liability', 'grni', false],
  ['2100', 'Output tax payable', 'liability', 'output_tax', false], ['2200', 'Accrued expenses', 'liability', 'accrued', false],
  ['3000', 'Owner equity', 'equity', 'equity', false], ['4000', 'Sales revenue', 'income', 'revenue', false],
  ['4900', 'Inventory gains', 'income', 'inv_gain', false], ['5000', 'Cost of goods sold', 'expense', 'cogs', false],
  ['5050', 'Purchase price variance', 'expense', 'ppv', false], ['5100', 'Inventory losses', 'expense', 'inv_loss', false],
  ['6000', 'General expenses', 'expense', null, false], ['6100', 'Rent', 'expense', null, false],
  ['6200', 'Utilities', 'expense', null, false], ['6300', 'Purchased services', 'expense', 'services', false],
] as const;

export type SystemKey = NonNullable<(typeof SYSTEM_ACCOUNTS)[number][3]>;
/** Accounts that only business documents may write to, so subledgers always reconcile. */
export const CONTROL_KEYS = ['ar', 'ap', 'inventory', 'grni', 'accrued', 'input_tax', 'output_tax'];

export async function accountId(ctx: Ctx, key: SystemKey): Promise<string> {
  return (await ctx.db.one('SELECT id FROM accounts WHERE company_id=$1 AND system_key=$2', [ctx.companyId, key])).id;
}

export async function nextNumber(ctx: Ctx, prefix: string): Promise<string> {
  const r = await ctx.db.one(
    `INSERT INTO sequences (company_id, prefix, last_value) VALUES ($1,$2,1)
     ON CONFLICT (company_id, prefix) DO UPDATE SET last_value = sequences.last_value + 1 RETURNING last_value`, [ctx.companyId, prefix]);
  return `${prefix}-${String(r.last_value).padStart(5, '0')}`;
}

export interface JLine { account: SystemKey | { id: string }; debit?: string; credit?: string }

/** Signed amounts are normalised: a negative debit becomes a credit. Zero lines are dropped. */
export async function postJournal(ctx: Ctx, entry: {
  date: string; memo: string; sourceType: string; sourceId?: string; lines: JLine[]; draft?: boolean; reversesId?: string;
}): Promise<string | null> {
  const lines = [];
  for (const l of entry.lines) {
    const net = D(l.debit ?? 0).minus(l.credit ?? 0);
    if (net.isZero()) continue;
    lines.push({
      account: typeof l.account === 'string' ? await accountId(ctx, l.account) : l.account.id,
      debit: net.gt(0) ? m(net) : '0', credit: net.lt(0) ? m(net.negated()) : '0',
    });
  }
  if (!lines.length) return null;
  if (!sum(lines.map((l) => l.debit)).eq(sum(lines.map((l) => l.credit)))) throw bad('Journal does not balance: debits must equal credits', 'UNBALANCED');
  const number = await nextNumber(ctx, 'JE');
  const { id } = await ctx.db.one(
    `INSERT INTO journal_entries (company_id, number, entry_date, memo, source_type, source_id, reverses_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [ctx.companyId, number, entry.date, entry.memo, entry.sourceType, entry.sourceId ?? null, entry.reversesId ?? null, ctx.userId]);
  for (const l of lines) {
    await ctx.db.run('INSERT INTO journal_lines (company_id, entry_id, account_id, debit, credit) VALUES ($1,$2,$3,$4,$5)',
      [ctx.companyId, id, l.account, l.debit, l.credit]);
  }
  if (!entry.draft) await ctx.db.run("UPDATE journal_entries SET status='posted', posted_by=$2 WHERE id=$1", [id, ctx.userId]);
  return id;
}
