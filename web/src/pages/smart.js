import { api, can } from '../core/api.js';
import { icon } from '../core/icons.js';
import { badge, button, formModal, h, money, page, table, toast } from '../core/ui.js';

export function insightList(items) {
  if (!items.length) return h('div', { class: 'empty' }, icon('circle-check', 34), h('div', {}, 'Nothing needs attention right now.'));
  return h('ul', { class: 'insights' }, items.map((i) => h('li', { class: i.level }, icon(i.level === 'info' ? 'info' : 'triangle-alert', 18),
    h('a', { href: `#/${i.page}` }, h('b', {}, i.title), h('span', {}, i.amount ? `${money(i.amount)} ${i.detail}` : i.detail)))));
}

async function requestStock(row) {
  const body = { date: new Date().toLocaleDateString('en-CA'), notes: 'Created from a reorder suggestion',
    lines: [{ productId: row.productId, qty: row.suggest, price: Number(row.price), discount: 0, taxRate: Number(row.taxRate) }] };
  formModal(`Purchase request for ${row.sku}`, [{ name: 'qty', label: 'Quantity', type: 'number', step: '0.0001', value: row.suggest, min: 0.0001 }],
    (v, run) => run('/purchasing/requests', { ...body, lines: [{ ...body.lines[0], qty: v.qty }] }), { label: 'Create request' });
}

/** Approvals inbox and reorder suggestions in one place. */
export async function approvals() {
  const [rows, smart] = await Promise.all([api('/approvals'), api('/insights')]);
  const decide = (row, verb) => async () => {
    let body = {};
    if (verb === 'reject' && !['expense', 'adjustment'].includes(row.type)) { const reason = prompt('Reason for rejection'); if (!reason) return; body = { reason }; }
    if (verb === 'reject' && row.type === 'expense') { const reason = prompt('Reason for rejection'); if (!reason) return; body = { reason }; }
    const action = row.type === 'journal' ? 'post' : verb;
    await api(`${row.path}/${row.id}/${action}`, { method: 'POST', body, key: crypto.randomUUID() });
    toast(verb === 'reject' ? `${row.number} rejected` : `${row.number} approved`);
    window.dispatchEvent(new Event('refresh'));
  };
  const actions = (r) => (r.own ? h('span', { class: 'muted' }, 'Needs another user')
    : [button('Approve', decide(r, 'approve'), 'primary'), r.type === 'journal' ? null : button('Reject', decide(r, 'reject'), 'danger')]);
  return page('Approvals & suggestions', 'What is waiting for you, and what your records suggest doing next.', null,
    h('section', { class: 'card' }, h('h2', {}, `Waiting for approval (${rows.length})`), table([
      { key: 'type', label: 'Type', render: (r) => badge(r.type.replace('_', ' ')) }, { key: 'number', label: 'Number' },
      { key: 'amount', label: 'Amount', type: 'money' }, { key: 'created_at', label: 'Raised', type: 'time' }], rows, actions)),
    h('section', { class: 'card' }, h('h2', {}, 'Reorder suggestions'),
      h('p', { class: 'muted' }, 'Calculated as the last 30 days of deliveries plus the reorder point, minus stock and open orders.'),
      table([{ key: 'sku', label: 'SKU' }, { key: 'name', label: 'Product' }, { key: 'stock', label: 'On hand', type: 'qty' }, { key: 'onOrder', label: 'On order', type: 'qty' },
        { key: 'daysOfCover', label: 'Days of cover' }, { key: 'suggest', label: 'Suggested', type: 'qty' }, { key: 'price', label: 'Unit price', render: (r) => money(r.price) }],
      smart.reorder, can('purchasing.write') ? (r) => button('Create request', () => requestStock(r)) : null)));
}
