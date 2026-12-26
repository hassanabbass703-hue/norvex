import { all, api, can } from '../core/api.js';
import { button, dataList, formModal, h, modal, money, page, table, today } from '../core/ui.js';

const post = (path, body) => api(path, { method: 'POST', body, key: crypto.randomUUID() });
const refresh = () => window.dispatchEvent(new Event('refresh'));
const accounts = async (filter) => (await api('/accounting/accounts')).filter(filter).map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }));

export async function newPayment(direction) {
  const party = direction === 'in' ? 'customers' : 'suppliers';
  const docPath = direction === 'in' ? '/sales/invoices' : '/purchasing/bills';
  const [partners, cash, docs] = [(await all(`/${party}`)).filter((p) => Number(p.balance) > 0), await accounts((a) => a.is_cash), await all(docPath)];
  const box = h('div', {});
  let inputs = [];
  const d = formModal(direction === 'in' ? 'Customer receipt' : 'Supplier payment', [
    { name: 'partnerId', label: direction === 'in' ? 'Customer' : 'Supplier', type: 'select', options: partners.map((p) => ({ value: p.id, label: p.name })) },
    { name: 'accountId', label: 'Cash or bank account', type: 'select', options: cash },
    { name: 'date', label: 'Date', type: 'date' }, { name: 'reference', label: 'Reference', required: false },
  ], (v, run) => run('/payments', { ...v, direction, allocations: inputs.filter((i) => Number(i.el.value) > 0).map((i) => ({ docId: i.id, amount: Number(i.el.value) })) }), { extra: box });
  d.querySelector('[name=partnerId]').addEventListener('change', (e) => {
    const name = partners.find((p) => p.id === e.target.value)?.name;
    const open = docs.filter((x) => x.partner === name && Number(x.outstanding) > 0);
    inputs = open.map((x) => ({ id: x.id, el: h('input', { type: 'number', step: '0.01', min: '0', max: x.outstanding, value: 0, 'aria-label': `Amount for ${x.number}` }), doc: x }));
    box.replaceChildren(h('table', { class: 'lines' }, h('tbody', {}, inputs.map((i) => h('tr', {}, h('td', {}, `${i.doc.number}: ${money(i.doc.outstanding)} due`), h('td', {}, i.el),
      h('td', {}, button('Pay in full', async () => { i.el.value = i.doc.outstanding; })))))));
  });
}
export function payments() {
  return page('Payments', 'Each payment is allocated in full to open invoices or bills.', can('accounting.write') ? [button('New receipt', () => newPayment('in'), 'primary'), button('New supplier payment', () => newPayment('out'))] : null,
    dataList('/payments', [{ key: 'number', label: 'Number', sort: true }, { key: 'pay_date', label: 'Date', sort: true }, { key: 'direction', label: 'Direction' }, { key: 'partner', label: 'Party' },
      { key: 'account', label: 'Account' }, { key: 'amount', label: 'Amount', type: 'money', sort: true }, { key: 'reference', label: 'Reference' }], { name: 'payments' }));
}

export function expenses() {
  const create = async () => formModal('New expense', [
    { name: 'accountId', label: 'Expense account', type: 'select', options: await accounts((a) => a.type === 'expense' && !['cogs', 'ppv', 'inv_loss'].includes(a.system_key)) },
    { name: 'date', label: 'Date', type: 'date' }, { name: 'amount', label: 'Amount', type: 'number', min: '0.01' }, { name: 'description', label: 'Description', wide: true },
  ], (v, run) => run('/expenses', v));
  const actions = (r) => {
    const out = [];
    if (r.status === 'pending' && can('expenses.approve')) out.push(button('Approve', async () => { await post(`/expenses/${r.id}/approve`); refresh(); }),
      button('Reject', async () => { const reason = prompt('Reason for rejection'); if (reason) { await post(`/expenses/${r.id}/reject`, { reason }); refresh(); } }, 'danger'));
    if (r.status === 'approved' && can('accounting.write')) out.push(button('Pay', async () => formModal(`Pay ${r.number}`, [
      { name: 'accountId', label: 'Paid from', type: 'select', options: await accounts((a) => a.is_cash) }, { name: 'date', label: 'Date', type: 'date' }], (v, run) => run(`/expenses/${r.id}/pay`, v))));
    return out;
  };
  return page('Expenses', 'A second user approves what you submit.', button('New expense', create, 'primary'),
    dataList('/expenses', [{ key: 'number', label: 'Number', sort: true }, { key: 'expense_date', label: 'Date', sort: true }, { key: 'description', label: 'Description' }, { key: 'account', label: 'Account' },
      { key: 'amount', label: 'Amount', type: 'money', sort: true }, { key: 'status', label: 'Status', type: 'badge', sort: true }], { name: 'expenses', actions }));
}

export function stockRequests() {
  const create = async (kind) => {
    const products = (await all('/products')).filter((p) => p.is_stock).map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }));
    const wh = (await api('/warehouses')).map((w) => ({ value: w.id, label: w.name }));
    formModal(kind === 'transfer' ? 'New stock transfer' : 'New stock adjustment', [
      { name: 'productId', label: 'Product', type: 'select', options: products },
      { name: 'warehouseId', label: kind === 'transfer' ? 'From warehouse' : 'Warehouse', type: 'select', options: wh },
      ...(kind === 'transfer' ? [{ name: 'toWarehouseId', label: 'To warehouse', type: 'select', options: wh }] : []),
      { name: 'qty', label: kind === 'transfer' ? 'Quantity' : 'Change (+ found, − lost)', type: 'number', step: '0.0001' },
      ...(kind === 'adjustment' ? [{ name: 'unitCost', label: 'Unit cost (optional, for gains)', type: 'number', required: false, min: 0 }] : []),
      { name: 'reason', label: 'Reason', wide: true },
    ], (v, run) => run('/inventory/requests', { ...v, kind }));
  };
  const actions = (r) => {
    const act = (label, path) => button(label, async () => { await post(path); refresh(); });
    if (r.kind === 'adjustment' && r.status === 'pending' && can('inventory.approve')) return [act('Approve', `/inventory/adjustments/${r.id}/approve`), act('Reject', `/inventory/adjustments/${r.id}/reject`)];
    if (r.kind === 'transfer' && can('inventory.write') && r.status === 'pending') return act('Dispatch', `/inventory/transfers/${r.id}/dispatch`);
    if (r.kind === 'transfer' && can('inventory.write') && r.status === 'dispatched') return act('Receive', `/inventory/transfers/${r.id}/receive`);
    return null;
  };
  return page('Transfers & adjustments', null, can('inventory.write') ? [button('New transfer', () => create('transfer'), 'primary'), button('New adjustment', () => create('adjustment'))] : null,
    dataList('/inventory/requests', [{ key: 'number', label: 'Number', sort: true }, { key: 'kind', label: 'Type' }, { key: 'sku', label: 'SKU' }, { key: 'warehouse', label: 'From' }, { key: 'to_warehouse', label: 'To' },
      { key: 'qty', label: 'Qty', type: 'qty' }, { key: 'reason', label: 'Reason' }, { key: 'status', label: 'Status', type: 'badge', sort: true }], { name: 'stock-requests', actions }));
}
export const balances = () => page('Stock on hand', 'Available = on hand minus reserved for open sales orders.', null,
  dataList('/inventory/balances', [{ key: 'sku', label: 'SKU', sort: true }, { key: 'name', label: 'Name' }, { key: 'warehouse', label: 'Warehouse', sort: true }, { key: 'on_hand', label: 'On hand', type: 'qty', sort: true },
    { key: 'reserved', label: 'Reserved', type: 'qty' }, { key: 'available', label: 'Available', type: 'qty' }], { name: 'stock' }));
export const movements = () => page('Stock movements', 'Permanent history.', null,
  dataList('/inventory/movements', [{ key: 'at', label: 'When', type: 'time', sort: true }, { key: 'sku', label: 'SKU', sort: true }, { key: 'warehouse', label: 'Warehouse' }, { key: 'qty', label: 'Qty', type: 'qty' },
    { key: 'value', label: 'Value', type: 'money' }, { key: 'reason', label: 'Reason' }], { name: 'movements' }));

export function journals() {
  const create = async () => {
    const list = await accounts((a) => !['ar', 'ap', 'inventory', 'grni', 'accrued', 'input_tax', 'output_tax'].includes(a.system_key));
    const rows = [];
    const body = h('tbody', {});
    const add = () => {
      const r = { account: h('select', { required: true, 'aria-label': 'Account' }, h('option', { value: '' }, 'Choose…'), list.map((a) => h('option', { value: a.value }, a.label))),
        debit: h('input', { type: 'number', min: '0', step: '0.01', value: 0, 'aria-label': 'Debit' }), credit: h('input', { type: 'number', min: '0', step: '0.01', value: 0, 'aria-label': 'Credit' }) };
      rows.push(r); body.append(h('tr', {}, h('td', {}, r.account), h('td', {}, r.debit), h('td', {}, r.credit)));
    };
    add(); add();
    formModal('New journal (draft)', [{ name: 'date', label: 'Date', type: 'date' }, { name: 'memo', label: 'Memo' }],
      (v, run) => run('/accounting/journals', { ...v, lines: rows.map((r) => ({ accountId: r.account.value, debit: Number(r.debit.value), credit: Number(r.credit.value) })) }),
      { extra: h('div', {}, h('table', { class: 'lines' }, h('thead', {}, h('tr', {}, h('th', {}, 'Account'), h('th', {}, 'Debit'), h('th', {}, 'Credit'))), body), button('Add line', async () => add())) });
  };
  const view = async (r) => {
    const j = await api(`/accounting/journals/${r.id}`);
    const done = () => { dlg.close(); refresh(); };
    const dlg = modal(`${j.number}: ${j.memo}`, table([{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }], j.lines),
      h('div', { class: 'row' },
        j.status === 'draft' && can('accounting.approve') ? button('Approve and post', async () => { await post(`/accounting/journals/${j.id}/post`); done(); }, 'primary') : null,
        j.status === 'posted' && j.source_type === 'manual' && can('accounting.approve') ? button('Reverse', async () => { if (confirm('Post a reversing journal dated today?')) { await post(`/accounting/journals/${j.id}/reverse`, { date: today() }); done(); } }, 'danger') : null,
        button('Close', async () => dlg.close())));
  };
  return page('Journals', 'Posted entries cannot be edited. Corrections are new entries.', can('accounting.write') ? button('New journal', create, 'primary') : null,
    dataList('/accounting/journals', [{ key: 'number', label: 'Number', sort: true }, { key: 'entry_date', label: 'Date', sort: true }, { key: 'memo', label: 'Memo' }, { key: 'source_type', label: 'Source' },
      { key: 'status', label: 'Status', type: 'badge' }, { key: 'amount', label: 'Amount', type: 'money', sort: true }], { name: 'journals', actions: (r) => button('Open', () => view(r)) }));
}

export async function accountsPage() {
  const [list, periods] = [await api('/accounting/accounts'), await api('/accounting/periods')];
  const newAccount = async () => formModal('New account', [{ name: 'code', label: 'Code' }, { name: 'name', label: 'Name' },
    { name: 'type', label: 'Type', type: 'select', options: ['asset', 'liability', 'equity', 'income', 'expense'].map((v) => ({ value: v, label: v })) },
    { name: 'isCash', label: 'This is a cash or bank account', type: 'checkbox', value: false }], (v, run) => run('/accounting/accounts', v));
  const period = async () => formModal('Close or reopen a month', [{ name: 'month', label: 'Month', type: 'month' }, { name: 'closed', label: 'Closed (untick to reopen)', type: 'checkbox' }], (v, run) => run('/accounting/periods', v));
  return page('Chart of accounts', null, [can('accounting.write') ? button('New account', newAccount, 'primary') : null, can('accounting.approve') ? button('Close / reopen month', period) : null],
    h('div', { class: 'card' }, table([{ key: 'code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'type', label: 'Type' }, { key: 'is_cash', label: 'Cash/bank' }], list)),
    h('div', { class: 'card' }, h('h2', {}, 'Accounting periods'), periods.length ? table([{ key: 'month', label: 'Month' }, { key: 'closed', label: 'Closed' }], periods) : 'All months are open.'));
}

export async function reconciliation() {
  const cash = await accounts((a) => a.is_cash);
  const out = h('div', {});
  const select = h('select', { 'aria-label': 'Bank account', onchange: () => load() }, cash.map((a) => h('option', { value: a.value }, a.label)));
  const statement = h('input', { type: 'number', step: '0.01', placeholder: 'Statement ending balance', 'aria-label': 'Statement ending balance', oninput: () => diff() });
  const summary = h('p', {});
  let data;
  const diff = () => { summary.textContent = `Book balance ${money(data.book)} · Matched ${money(data.reconciled)}${statement.value === '' ? '' : ` · Statement minus matched ${money(statement.value - data.reconciled)}`}`; };
  async function load() {
    data = await api(`/accounting/reconciliation/${select.value}`);
    diff();
    out.replaceChildren(table([{ key: 'entry_date', label: 'Date' }, { key: 'number', label: 'Journal' }, { key: 'memo', label: 'Memo' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'statement_ref', label: 'Statement ref' }], data.lines,
      can('accounting.approve') ? (l) => button(l.statement_ref ? 'Unmatch' : 'Match', async () => {
        const ref = l.statement_ref ? '' : prompt('Bank statement reference for this line');
        if (ref === null) return;
        await post(`/accounting/reconciliation/${l.id}/match`, { statementRef: ref }); await load();
      }) : null));
  }
  await load();
  return page('Bank reconciliation', 'Match ledger lines against your bank statement.', null, h('div', { class: 'card' }, h('div', { class: 'tools' }, select, statement), summary, out));
}
