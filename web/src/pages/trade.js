import { all, api, can } from '../core/api.js';
import { badge, button, dataList, formModal, h, modal, money, num, page, table, today } from '../core/ui.js';

export const KINDS = {
  quotation: { path: '/sales/quotations', title: 'Quotations', party: 'customer', perm: 'sales.write', create: true },
  sales_order: { path: '/sales/orders', title: 'Sales orders', party: 'customer', perm: 'sales.write', create: true, warehouse: true },
  delivery: { path: '/sales/deliveries', title: 'Deliveries', party: 'customer' },
  invoice: { path: '/sales/invoices', title: 'Invoices', party: 'customer', money: true },
  credit_note: { path: '/sales/credit-notes', title: 'Credit notes', party: 'customer' },
  purchase_request: { path: '/purchasing/requests', title: 'Purchase requests', perm: 'purchasing.write', create: true, buying: true },
  purchase_order: { path: '/purchasing/orders', title: 'Purchase orders', party: 'supplier', perm: 'purchasing.write', create: true, warehouse: true, buying: true },
  goods_receipt: { path: '/purchasing/receipts', title: 'Goods receipts', party: 'supplier' },
  bill: { path: '/purchasing/bills', title: 'Supplier bills', party: 'supplier', money: true },
  debit_note: { path: '/purchasing/debit-notes', title: 'Debit notes', party: 'supplier' },
};
const opts = (rows, label = (r) => r.name) => rows.map((r) => ({ value: r.id, label: label(r) }));
const partyField = async (kind) => ({ name: 'partnerId', label: kind === 'customer' ? 'Customer' : 'Supplier', type: 'select', options: opts((await all(`/${kind}s`)).filter((p) => p.active)) });
const warehouseField = async () => ({ name: 'warehouseId', label: 'Warehouse', type: 'select', options: opts(await api('/warehouses')) });

function lineEditor(products, buying) {
  const body = h('tbody', {});
  const total = h('strong', {});
  const rows = [];
  const recalc = () => {
    let sum = 0;
    for (const r of rows) { const net = Math.round(r.qty.value * r.price.value * (100 - r.discount.value)) / 100; sum += net + Math.round(net * r.tax.value) / 100; }
    total.textContent = `Estimated total: ${money(sum)}`;
  };
  const add = () => {
    const input = (label, value, step, min = '0') => h('input', { type: 'number', value, step, min, required: true, 'aria-label': label, oninput: recalc });
    const r = { qty: input('Quantity', 1, '0.0001', '0.0001'), price: input('Unit price', 0, '0.01'), discount: input('Discount %', 0, '0.01'), tax: input('Tax %', 0, '0.01') };
    r.product = h('select', { required: true, 'aria-label': 'Product', onchange: () => {
      const p = products.find((x) => x.id === r.product.value);
      if (p) { r.price.value = buying ? p.purchase_price : p.sale_price; r.tax.value = p.tax_rate; recalc(); }
    } }, h('option', { value: '' }, 'Choose product…'), products.map((p) => h('option', { value: p.id }, `${p.sku} · ${p.name}`)));
    const tr = h('tr', {}, [r.product, r.qty, r.price, r.discount, r.tax].map((x) => h('td', {}, x)),
      h('td', {}, button('Remove', async () => { if (rows.length > 1) { rows.splice(rows.indexOf(r), 1); tr.remove(); recalc(); } })));
    rows.push(r); body.append(tr); recalc();
  };
  add();
  const el = h('div', {}, h('div', { class: 'scroll' }, h('table', { class: 'lines' },
    h('thead', {}, h('tr', {}, ['Product', 'Quantity', 'Price', 'Disc %', 'Tax %', 'Remove'].map((x) => h('th', {}, x)))), body)),
  button('Add line', async () => add()), h('p', {}, total));
  return { el, value: () => rows.map((r) => ({ productId: r.product.value, qty: Number(r.qty.value), price: Number(r.price.value), discount: Number(r.discount.value), taxRate: Number(r.tax.value) })) };
}

export async function newDoc(kind) {
  const k = KINDS[kind];
  const fields = [];
  if (k.party) fields.push(await partyField(k.party));
  if (k.warehouse) fields.push(await warehouseField());
  fields.push({ name: 'date', label: 'Date', type: 'date' }, { name: 'notes', label: 'Notes', required: false, wide: true });
  const editor = lineEditor((await all('/products')).filter((p) => p.active), k.buying);
  formModal(`New ${k.title.replace(/s$/, '').toLowerCase()}`, fields, (v, run) => run(k.path, { ...v, lines: editor.value() }), { extra: editor.el });
}

/** Pick quantities per line for delivery, receipt, billing or returns. */
function pickForm(title, doc, rows, available, send, { priced = false, fields = [] } = {}) {
  const picks = rows.filter((l) => available(l) > 0.00001).map((l) => {
    const max = Number(available(l).toFixed(4));
    return {
      line: l,
      qty: h('input', { type: 'number', min: '0', max, step: '0.0001', value: max, 'aria-label': `Quantity ${l.sku}` }),
      price: priced ? h('input', { type: 'number', min: '0', step: '0.01', value: l.price, 'aria-label': `Price ${l.sku}` }) : null,
    };
  });
  if (!picks.length) throw new Error('Nothing left to process on this document');
  const extra = h('table', { class: 'lines' }, h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', {}, 'Quantity'), priced ? h('th', {}, 'Price') : null)),
    h('tbody', {}, picks.map((p) => h('tr', {}, h('td', {}, `${p.line.sku} · ${p.line.name}`), h('td', {}, p.qty), priced ? h('td', {}, p.price) : null))));
  formModal(`${title}: ${doc.number}`, [{ name: 'date', label: 'Date', type: 'date' }, ...fields], (v, run) =>
    send(v, picks.filter((p) => Number(p.qty.value) > 0).map((p) => ({ lineId: p.line.id, qty: Number(p.qty.value), ...(priced ? { price: Number(p.price.value) } : {}) })), run), { extra, label: title });
}

function actionsFor(kind, d) {
  const k = KINDS[kind];
  const base = `${k.path}/${d.id}`;
  const done = () => { document.querySelectorAll('dialog').forEach((x) => x.close()); window.dispatchEvent(new Event('refresh')); };
  const simple = (label, path, body, cls) => button(label, async () => { await api(path, { method: 'POST', body, key: crypto.randomUUID() }); done(); }, cls);
  const open = (fn) => async () => { document.querySelector('dialog[open]')?.close(); await fn(); };
  const out = [];
  const approver = { quotation: 'sales.approve', purchase_request: 'purchasing.approve', purchase_order: 'purchasing.approve' }[kind];
  if (approver && d.status === 'pending' && can(approver)) {
    out.push(simple('Approve', `${base}/approve`, {}, 'primary'),
      button('Reject', async () => { const reason = prompt('Reason for rejection'); if (reason) { await api(`${base}/reject`, { method: 'POST', body: { reason } }); done(); } }, 'danger'));
  }
  const openOrder = ['open', 'partial'].includes(d.status);
  if (kind === 'quotation' && d.status === 'approved' && can('sales.write')) {
    out.push(button('Convert to order', open(async () => formModal(`Convert ${d.number}`, [await warehouseField(), { name: 'date', label: 'Order date', type: 'date' }],
      (v, run) => run(`${base}/convert`, v))), 'primary'));
  }
  if (kind === 'sales_order' && openOrder) {
    if (can('inventory.write')) out.push(button('Deliver', open(async () => pickForm('Deliver', d, d.lines.filter((l) => l.is_stock), (l) => l.qty - l.fulfilled, (v, lines, run) => run(`${base}/deliver`, { ...v, lines }))), 'primary'));
    if (can('sales.write')) out.push(button('Create invoice', async () => { await api(`${base}/invoice`, { method: 'POST', body: { date: today() }, key: crypto.randomUUID() }); done(); }));
    if (d.status === 'open' && can('sales.write')) out.push(button('Cancel order', async () => { if (confirm(`Cancel ${d.number}?`)) { await api(`${base}/cancel`, { method: 'POST' }); done(); } }, 'danger'));
  }
  if (kind === 'purchase_request' && d.status === 'approved' && can('purchasing.write')) {
    out.push(button('Create purchase order', open(async () => formModal(`Order for ${d.number}`, [await partyField('supplier'), await warehouseField(), { name: 'date', label: 'Date', type: 'date' }],
      (v, run) => run(`${base}/order`, v))), 'primary'));
  }
  if (kind === 'purchase_order' && openOrder) {
    if (can('inventory.write')) out.push(button('Receive goods', open(async () => pickForm('Receive', d, d.lines.filter((l) => l.is_stock), (l) => l.qty - l.fulfilled, (v, lines, run) => run(`${base}/receive`, { ...v, lines }))), 'primary'));
    if (can('purchasing.write')) out.push(button('Record bill', open(async () => pickForm('Record bill', d, d.lines, (l) => (l.is_stock ? l.fulfilled : l.qty) - l.billed,
      (v, lines, run) => run(`${base}/bill`, { ...v, lines }), { priced: true, fields: [{ name: 'supplierRef', label: 'Supplier invoice number' }] }))));
  }
  if (['invoice', 'bill'].includes(kind) && openOrder) {
    if (kind === 'invoice' && can('sales.approve')) out.push(button('Credit note / return', open(async () => pickForm('Credit', d, d.lines, (l) => l.qty - l.returned,
      (v, lines, run) => run(`${base}/credit`, { ...v, lines }), { fields: [{ name: 'restock', label: 'Return goods to stock', type: 'checkbox' }] }))));
    if (kind === 'bill' && can('purchasing.approve')) out.push(button('Debit note / return', open(async () => pickForm('Return', d, d.lines.filter((l) => l.is_stock), (l) => l.qty - l.returned,
      (v, lines, run) => run(`${base}/debit`, { ...v, lines })))));
  }
  return out;
}

export async function openDoc(kind, id) {
  const d = await api(`${KINDS[kind].path}/${id}`);
  const facts = [['Date', d.doc_date], ['Due', d.due_date], [KINDS[kind].party === 'supplier' ? 'Supplier' : 'Customer', d.partner], ['Warehouse', d.warehouse], ['From', d.source_number], ['Notes', d.notes]];
  const dlg = modal(`${d.number}`, h('p', {}, badge(d.status)), h('p', {}, facts.filter(([, v]) => v).map(([l, v]) => h('div', {}, `${l}: ${v}`))),
    table([{ key: 'sku', label: 'SKU' }, { key: 'name', label: 'Item' }, { key: 'qty', label: 'Qty', type: 'qty' }, { key: 'price', label: 'Price', type: 'money' }, { key: 'tax', label: 'Tax', type: 'money' }, { key: 'net', label: 'Net', type: 'money' },
      ...(['sales_order', 'purchase_order'].includes(kind) ? [{ key: 'fulfilled', label: kind === 'sales_order' ? 'Delivered' : 'Received', render: (r) => num(r.fulfilled) }, { key: 'billed', label: 'Billed', render: (r) => num(r.billed) }] : [])], d.lines),
    h('p', {}, h('strong', {}, `Total ${money(d.total)}`), ['invoice', 'bill'].includes(kind) ? ` · Outstanding ${money(d.total - d.settled)}` : ''),
    d.related.length ? h('p', {}, 'Related: ', d.related.map((r) => `${r.number} (${r.status})`).join(', ')) : null,
    h('div', { class: 'row' }, actionsFor(kind, d), button('Print', async () => window.print()), button('Close', async () => dlg.close())));
}

export function docs(kind) {
  const k = KINDS[kind];
  const cols = [{ key: 'number', label: 'Number', sort: true }, { key: 'doc_date', label: 'Date', sort: true },
    ...(k.party ? [{ key: 'partner', label: k.party === 'customer' ? 'Customer' : 'Supplier', sort: true }] : []),
    { key: 'status', label: 'Status', type: 'badge', sort: true }, { key: 'total', label: 'Total', type: 'money', sort: true },
    ...(k.money ? [{ key: 'due_date', label: 'Due' }, { key: 'outstanding', label: 'Outstanding', type: 'money' }] : [])];
  return page(k.title, null, k.create && can(k.perm) ? button('New', () => newDoc(kind), 'primary') : null,
    dataList(k.path, cols, { name: kind, actions: (r) => button('Open', () => openDoc(kind, r.id)) }));
}
