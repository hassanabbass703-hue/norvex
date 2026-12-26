import { api, can } from '../core/api.js';
import { button, csv, h, money, page, table, today } from '../core/ui.js';

const m = (key, label) => ({ key, label, type: 'money' });
const amounts = [{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, m('amount', 'Amount')];
const section = (title, rows, total) => h('div', {}, h('h2', {}, title), table(amounts, rows), h('p', {}, h('strong', {}, `Total ${money(total)}`)));

const REPORTS = {
  'profit-loss': { label: 'Profit and loss', acc: true, dates: 2, draw: (r) => [section('Income', r.income, r.revenue), section('Expenses', r.expenses, r.totalExpenses), h('h2', {}, `Gross profit ${money(r.grossProfit)} · Net profit ${money(r.netProfit)}`)], rows: (r) => [...r.income, ...r.expenses] },
  'balance-sheet': { label: 'Balance sheet', acc: true, dates: 1, draw: (r) => [section('Assets', r.assets, r.totalAssets), section('Liabilities', r.liabilities, r.totalLiabilities), section('Equity', r.equity, r.totalEquity), h('p', {}, r.balanced ? 'Balanced: assets equal liabilities plus equity.' : 'NOT BALANCED')], rows: (r) => [...r.assets, ...r.liabilities, ...r.equity] },
  'trial-balance': { label: 'Trial balance', acc: true, dates: 1, draw: (r) => [table([{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, m('debit', 'Debit'), m('credit', 'Credit')], r.rows), h('p', {}, h('strong', {}, `Debit ${money(r.totals.debit)} · Credit ${money(r.totals.credit)}`))], rows: (r) => r.rows },
  'cash-flow': { label: 'Cash flow', acc: true, dates: 2, draw: (r) => [h('p', {}, `Opening ${money(r.opening)}`), table([{ key: 'source', label: 'Source' }, m('amount', 'Amount')], r.rows), h('p', {}, h('strong', {}, `Net change ${money(r.netChange)} · Closing ${money(r.closing)}`))], rows: (r) => r.rows },
  'general-ledger': { label: 'General ledger', acc: true, dates: 2, account: true, draw: (r) => [h('p', {}, `Opening ${money(r.opening)}`), table([{ key: 'entry_date', label: 'Date' }, { key: 'number', label: 'Journal' }, { key: 'memo', label: 'Memo' }, m('debit', 'Debit'), m('credit', 'Credit'), m('balance', 'Balance')], r.rows), h('p', {}, h('strong', {}, `Closing ${money(r.closing)}`))], rows: (r) => r.rows },
  'aging:receivable': { label: 'Aged receivables', aging: true },
  'aging:payable': { label: 'Aged payables', aging: true },
  'inventory-valuation': { label: 'Inventory valuation', draw: (r) => [table([{ key: 'sku', label: 'SKU' }, { key: 'name', label: 'Name' }, { key: 'qty', label: 'Qty', type: 'qty' }, m('avg_cost', 'Average cost'), m('value', 'Value')], r.rows), h('p', {}, h('strong', {}, `Total ${money(r.total)}`))], rows: (r) => r.rows },
  integrity: { label: 'Reconciliation checks', acc: true, draw: (r) => [h('p', {}, r.ok ? 'All subledgers agree with the general ledger.' : 'Differences found. Investigate before relying on reports.'), table([{ key: 'check', label: 'Check' }, { key: 'expected', label: 'Ledger' }, { key: 'actual', label: 'Records' }, { key: 'ok', label: 'Agrees' }], r.checks)], rows: (r) => r.checks },
};
for (const key of ['aging:receivable', 'aging:payable']) Object.assign(REPORTS[key], { draw: (r) => [table([{ key: 'partner', label: 'Party' }, m('not_due', 'Not due'), m('d1_30', '1–30'), m('d31_60', '31–60'), m('d61_90', '61–90'), m('over_90', '90+'), m('total', 'Total')], r.rows), h('p', {}, h('strong', {}, `Total ${money(r.total)}`))], rows: (r) => r.rows });

export async function reports() {
  const names = Object.entries(REPORTS).filter(([, r]) => !r.acc || can('accounting.read'));
  const select = h('select', { 'aria-label': 'Report' }, names.map(([k, r]) => h('option', { value: k }, r.label)));
  const from = h('input', { type: 'date', value: `${today().slice(0, 4)}-01-01`, 'aria-label': 'From date' });
  const to = h('input', { type: 'date', value: today(), 'aria-label': 'To date' });
  const account = can('accounting.read') ? h('select', { 'aria-label': 'Ledger account' }, (await api('/accounting/accounts')).map((a) => h('option', { value: a.id }, `${a.code} ${a.name}`))) : h('select', {});
  const out = h('div', { class: 'card' });
  let current = [];
  async function run() {
    const key = select.value, def = REPORTS[key];
    from.hidden = def.dates !== 2; to.hidden = !def.dates; account.hidden = !def.account;
    const [name, kind] = key.split(':');
    const params = new URLSearchParams({ from: from.value, to: to.value, ...(kind ? { kind } : {}), ...(def.account ? { accountId: account.value } : {}) });
    try {
      const data = await api(`/reports/${name}?${params}`);
      current = def.rows(data);
      out.replaceChildren(h('h2', {}, def.label), ...def.draw(data));
    } catch (e) { out.replaceChildren(h('div', { class: 'empty error' }, e.message)); }
  }
  for (const el of [select, from, to, account]) el.addEventListener('change', run);
  await run();
  return page('Reports', 'Calculated from posted records.', [button('Export CSV', async () => csv(select.value.replace(':', '-'), current)), button('Print / save PDF', async () => window.print())],
    h('div', { class: 'tools' }, select, from, to, account), out);
}
