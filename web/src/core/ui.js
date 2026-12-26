import { api, company } from './api.js';
import { icon } from './icons.js';
import { prefs, update } from './prefs.js';

/** DOM builder. Text is always inserted as text nodes, never parsed as HTML. */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.dataset.initial = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(3)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  if (attrs && attrs.value !== undefined && attrs.value !== null) el.value = attrs.value;
  return el;
}
export const today = () => new Date().toLocaleDateString('en-CA');
export const num = (v) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 4 });
export const money = (v) => `${company().currency} ${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const badge = (s) => h('span', { class: `badge s-${s}` }, s);

export function toast(message, bad = false) {
  const t = h('div', { class: bad ? 'toast bad' : 'toast' }, message);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), bad ? 7000 : 3000);
}
export function button(label, onclick, cls = '') {
  const b = h('button', { type: 'button', class: `btn ${cls}` }, label);
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await onclick(); } catch (e) { toast(e.message, true); } finally { b.disabled = false; }
  });
  return b;
}
export function modal(title, ...content) {
  const d = h('dialog', { 'aria-label': title }, h('h2', {}, title), ...content);
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}

export function field(f) {
  let input;
  if (f.type === 'select') input = h('select', { name: f.name, required: f.required !== false, value: f.value ?? '' },
    h('option', { value: '' }, 'Choose…'), f.options.map((o) => h('option', { value: o.value }, o.label)));
  else if (f.type === 'checkbox') { input = h('input', { type: 'checkbox', name: f.name }); input.checked = f.value !== false; return h('label', {}, input, ` ${f.label}`); }
  else input = h(f.type === 'textarea' ? 'textarea' : 'input', { type: f.type === 'textarea' ? undefined : f.type || 'text', name: f.name, value: f.value ?? (f.type === 'date' ? today() : ''),
    required: f.required !== false, step: f.type === 'number' ? f.step || '0.01' : undefined, min: f.min });
  return h('label', { class: f.wide ? 'wide' : '' }, f.label, input);
}

/**
 * Modal form. One idempotency key per form instance: a double click or retry cannot create two records.
 * A changed payload gets a new key.
 */
export function formModal(title, fields, submit, { extra, label = 'Save' } = {}) {
  const error = h('div', { class: 'error', role: 'alert' });
  const save = h('button', { class: 'btn primary', type: 'submit' }, label);
  let key, last, dirty = false;
  const close = () => { if (!dirty || confirm('Discard unsaved changes?')) d.close(); };
  const form = h('form', {
    oninput: () => { dirty = true; },
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = ''; save.disabled = true;
      const values = {};
      for (const f of fields) {
        const el = form.elements.namedItem(f.name);
        if (f.type === 'checkbox') values[f.name] = el.checked;
        else if (f.type === 'number') values[f.name] = el.value === '' ? undefined : Number(el.value);
        else values[f.name] = el.value === '' && f.required === false && f.type === 'select' ? undefined : el.value;
      }
      try {
        const run = async (path, body, method = 'POST') => {
          const payload = JSON.stringify([path, body]);
          if (payload !== last) { key = crypto.randomUUID(); last = payload; }
          return api(path, { method, body, key });
        };
        await submit(values, run);
        d.close(); toast('Saved'); window.dispatchEvent(new Event('refresh'));
      } catch (err) { error.textContent = err.message; } finally { save.disabled = false; }
    },
  }, h('div', { class: 'fields' }, fields.map(field)), extra, error,
  h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), save));
  const d = modal(title, form);
  d.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  return d;
}

export function csv(filename, rows) {
  const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`; // spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  if (!rows.length) return toast('Nothing to export', true);
  const keys = Object.keys(rows[0]).filter((k) => k !== 'id');
  const text = [keys.map(cell).join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\r\n');
  const a = h('a', { href: URL.createObjectURL(new Blob(['\ufeff', text], { type: 'text/csv' })), download: `${filename}.csv` });
  document.body.append(a); a.click(); a.remove();
}

function cell(col, row) {
  if (col.render) return col.render(row);
  const v = row[col.key];
  if (v === null || v === undefined) return '';
  if (col.type === 'money') return money(v);
  if (col.type === 'qty') return num(v);
  if (col.type === 'badge') return badge(v);
  if (col.type === 'time') return new Date(v).toLocaleString();
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return v;
}
export const skeleton = () => h('div', { class: 'skeleton', 'aria-busy': 'true', 'aria-label': 'Loading' }, [1, 2, 3, 4, 5].map(() => h('i', {})));
export function table(cols, rows, actions, sort) {
  if (!rows.length) return h('div', { class: 'empty' }, icon('inbox', 34), h('div', {}, 'No records yet.'));
  const isNum = (c) => (c.type === 'money' || c.type === 'qty' ? 'num' : '');
  return h('div', { class: 'scroll', tabindex: '0' }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map((c) => h('th', { class: isNum(c), scope: 'col' }, sort && c.sort ? h('button', { type: 'button', onclick: () => sort(c.key) }, `${c.label} ↕`) : c.label)),
      actions ? h('th', { scope: 'col' }, h('span', {}, 'Actions')) : null)),
    h('tbody', {}, rows.map((r) => h('tr', {}, cols.map((c) => h('td', { class: isNum(c) }, cell(c, r))), actions ? h('td', { class: 'actions' }, actions(r)) : null)))));
}

/** Server-side search, sort and paging. */
export function dataList(path, cols, { actions, name } = {}) {
  const state = { q: '', page: 1, sort: '', dir: 'desc' };
  const body = h('div', {}, skeleton());
  const key = name || path;
  const visible = () => cols.filter((c) => !(prefs.columns[key] || []).includes(c.key));
  let last = [];
  const info = h('span', {});
  let seq = 0, timer;
  const load = async () => {
    const mine = ++seq;
    try {
      const r = await api(`${path}?${new URLSearchParams({ ...state, size: 20 })}`);
      if (mine !== seq) return;
      last = r.items;
      draw();
      const pages = Math.max(1, Math.ceil(r.total / r.size));
      info.textContent = `Page ${r.page} of ${pages} · ${r.total} records`;
      prev.disabled = state.page <= 1; next.disabled = state.page >= pages;
    } catch (e) { if (mine === seq) body.replaceChildren(h('div', { class: 'empty error' }, e.message)); }
  };
  const sortBy = (k) => { state.dir = state.sort === k && state.dir === 'asc' ? 'desc' : 'asc'; state.sort = k; state.page = 1; load(); };
  const draw = () => body.replaceChildren(table(visible(), last, actions, sortBy));
  const chooser = h('details', { class: 'menu' }, h('summary', { class: 'btn' }, icon('columns-3', 16), ' Columns'),
    h('div', { class: 'menu-list' }, cols.map((c, i) => {
      const box = h('input', { type: 'checkbox', disabled: i === 0 });
      box.checked = !(prefs.columns[key] || []).includes(c.key);
      box.addEventListener('change', () => {
        const hidden = new Set(prefs.columns[key] || []);
        if (box.checked) hidden.delete(c.key); else hidden.add(c.key);
        update({ columns: { ...prefs.columns, [key]: [...hidden] } }, (m) => toast(m, true)); draw();
      });
      return h('label', {}, box, ` ${c.label}`);
    })));
  const prev = h('button', { class: 'btn', type: 'button', onclick: () => { state.page--; load(); } }, 'Previous');
  const next = h('button', { class: 'btn', type: 'button', onclick: () => { state.page++; load(); } }, 'Next');
  const search = h('input', { type: 'search', placeholder: 'Search…', 'aria-label': 'Search records', oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { state.q = e.target.value; state.page = 1; load(); }, 250); } });
  const exporter = button('Export CSV', async () => {
    const rows = [];
    for (let page = 1; ; page++) {
      const r = await api(`${path}?${new URLSearchParams({ ...state, page, size: 100 })}`);
      rows.push(...r.items);
      if (rows.length >= r.total || !r.items.length) break;
    }
    csv(name || 'export', rows);
  });
  load();
  return h('div', { class: 'card' }, h('div', { class: 'tools' }, search, h('div', { class: 'spacer' }), chooser, exporter), body, h('div', { class: 'row' }, info, prev, next));
}
export function page(title, sub, actions, ...content) {
  return [h('div', { class: 'head' }, h('h1', {}, title), h('div', { class: 'spacer', style: 'flex:1' }), actions, sub ? h('div', { class: 'sub' }, sub) : null), ...content];
}
