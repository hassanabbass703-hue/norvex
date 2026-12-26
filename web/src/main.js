import { api, can, session } from './core/api.js';
import { field, h, modal, skeleton, toast } from './core/ui.js';
import { icon } from './core/icons.js';
import { apply, load as loadPrefs, prefs, resolvedTheme, update } from './core/prefs.js';
import { approvals } from './pages/smart.js';
import { appearance } from './pages/appearance.js';
import { dashboard } from './pages/dashboard.js';
import { partners, partnerForm, products, productForm } from './pages/master.js';
import { docs, KINDS, newDoc } from './pages/trade.js';
import { accountsPage, balances, expenses, journals, movements, payments, reconciliation, stockRequests } from './pages/finance.js';
import { reports } from './pages/reports.js';
import { audit, settings, users } from './pages/admin.js';

const NAV = [
  ['Workspace', [['dashboard', 'Dashboard', 'reports.read', dashboard], ['approvals', 'Approvals & suggestions', null, approvals], ['reports', 'Reports', 'reports.read', reports]]],
  ['Sales', [['customers', 'Customers', 'masterdata.read', () => partners('customer')], ...['quotation', 'sales_order', 'delivery', 'invoice', 'credit_note'].map((k) => [k, KINDS[k].title, 'sales.read', () => docs(k)])]],
  ['Purchasing', [['suppliers', 'Suppliers', 'masterdata.read', () => partners('supplier')], ...['purchase_request', 'purchase_order', 'goods_receipt', 'bill', 'debit_note'].map((k) => [k, KINDS[k].title, 'purchasing.read', () => docs(k)])]],
  ['Inventory', [['products', 'Products', 'masterdata.read', products], ['stock', 'Stock on hand', 'inventory.read', balances], ['movements', 'Movements', 'inventory.read', movements], ['stock-requests', 'Transfers & adjustments', 'inventory.read', stockRequests]]],
  ['Finance', [['payments', 'Payments', 'accounting.read', payments], ['expenses', 'Expenses', 'expenses.write', expenses], ['journals', 'Journals', 'accounting.read', journals], ['accounts', 'Chart of accounts', 'accounting.read', accountsPage], ['reconciliation', 'Bank reconciliation', 'accounting.read', reconciliation]]],
  ['System', [['users', 'Users & roles', 'admin.users', users], ['audit', 'Audit log', 'audit.read', audit], ['settings', 'Settings', null, settings], ['appearance', 'Appearance', null, () => appearance(allowed().map(([k, l]) => [k, l]))]]],
];
const ICON = { dashboard: 'layout-dashboard', approvals: 'sparkles', reports: 'chart-column', customers: 'users', quotation: 'file-text', sales_order: 'shopping-cart', delivery: 'truck', invoice: 'receipt', credit_note: 'undo-2',
  suppliers: 'building-2', purchase_request: 'clipboard-list', purchase_order: 'clipboard-check', goods_receipt: 'package-check', bill: 'file-input', debit_note: 'undo-2', products: 'package', stock: 'boxes', movements: 'history',
  'stock-requests': 'arrow-left-right', payments: 'wallet', expenses: 'credit-card', journals: 'book-open', accounts: 'list-tree', reconciliation: 'landmark', users: 'user-cog', audit: 'scroll-text', settings: 'settings', appearance: 'palette' };
const app = document.getElementById('app');
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* preference only */ } } };
const allowed = () => NAV.flatMap(([, items]) => items).filter(([, , perm]) => !perm || can(perm));
let main, nav, shell, crumbs, renderSeq = 0;

async function render() {
  if (!session.me) return;
  const id = location.hash.slice(2);
  const item = allowed().find(([key]) => key === id) || allowed()[0];
  const mine = ++renderSeq;
  for (const a of nav.querySelectorAll('a')) a.toggleAttribute('aria-current', false);
  nav.querySelector(`a[href="#/${item[0]}"]`)?.setAttribute('aria-current', 'page');
  shell.classList.remove('open');
  const group = NAV.find(([, items]) => items.some(([k]) => k === item[0]))[0];
  crumbs.replaceChildren(h('span', {}, group), h('span', { 'aria-hidden': 'true' }, '/'), h('b', {}, item[1]));
  document.title = `${item[1]} · NOVEX ERP`;
  main.replaceChildren(skeleton());
  try {
    const content = await item[3]();
    if (mine === renderSeq) main.replaceChildren(...content);
  } catch (e) { if (mine === renderSeq) main.replaceChildren(h('div', { class: 'empty error', role: 'alert' }, e.message)); }
}

function palette() {
  if (document.querySelector('dialog[open]')) return;
  const list = h('nav', { 'aria-label': 'Results' });
  let seq = 0;
  const link = (label, go) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); d.close(); go(); } }, label);
  const creators = [['New customer', 'masterdata.write', () => partnerForm('customer')], ['New supplier', 'masterdata.write', () => partnerForm('supplier')], ['New product', 'masterdata.write', () => productForm()],
    ...['quotation', 'sales_order', 'purchase_request', 'purchase_order'].map((k) => [`New ${KINDS[k].title.replace(/s$/, '').toLowerCase()}`, KINDS[k].perm, () => newDoc(k)])];
  const update = async (term) => {
    const mine = ++seq, t = term.toLowerCase();
    const items = [
      ...creators.filter(([l, p]) => can(p) && l.toLowerCase().includes(t)).map(([l, , go]) => link(l, () => Promise.resolve(go()).catch((e) => toast(e.message, true)))),
      ...allowed().filter(([, l]) => `go to ${l}`.toLowerCase().includes(t)).map(([k, l]) => link(`Go to ${l}`, () => { location.hash = `/${k}`; })),
    ];
    list.replaceChildren(...items.slice(0, 14)); // commands filter at once
    if (term.length < 2) return;
    const found = await api(`/search?q=${encodeURIComponent(term)}`).catch(() => []);
    if (mine !== seq) return; // a newer keystroke has taken over
    list.append(...found.map((r) => link(`${r.label} (${r.type.replace('_', ' ')})`, () => { location.hash = `/${r.page}`; })));
  };
  const input = h('input', { type: 'search', placeholder: 'Search records or type a command…', 'aria-label': 'Search or command', oninput: (e) => update(e.target.value),
    onkeydown: (e) => {
      const links = [...list.querySelectorAll('a')];
      let at = links.findIndex((a) => a.classList.contains('active'));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        links[at]?.classList.remove('active');
        at = (at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + links.length) % links.length;
        links[at]?.classList.add('active'); links[at]?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') { e.preventDefault(); (links[at] || links[0])?.click(); }
    } });
  const d = modal('Search and commands', input, list);
  update('');
  input.focus();
}

function buildShell() {
  nav = h('nav', { 'aria-label': 'Main' }, NAV.map(([group, items]) => {
    const visible = items.filter(([, , p]) => !p || can(p));
    return visible.length ? [h('h3', {}, group), visible.map(([k, l]) => h('a', { href: `#/${k}`, title: l }, icon(ICON[k]), h('span', {}, l)))] : null;
  }));
  const companySelect = h('select', { 'aria-label': 'Company', value: session.companyId, onchange: (e) => { session.companyId = e.target.value; store.set('novex-company', session.companyId); render(); } },
    session.me.companies.map((c) => h('option', { value: c.id }, c.name)));
  main = h('main', { id: 'main', tabindex: '-1' });
  crumbs = h('div', { class: 'crumbs' });
  const iconButton = (label, ic, fn) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, onclick: fn }, icon(ic));
  const searchButton = h('button', { class: 'search-btn', type: 'button', 'aria-label': 'Search or create… Ctrl K', onclick: palette }, icon('search', 16), h('span', {}, 'Search or create…'), h('kbd', {}, 'Ctrl K'));
  const theme = iconButton('Theme', resolvedTheme() === 'dark' ? 'sun' : 'moon', () => {
    update({ theme: resolvedTheme() === 'dark' ? 'light' : 'dark' }, (m) => toast(m, true));
    theme.replaceChildren(icon(resolvedTheme() === 'dark' ? 'sun' : 'moon')); render();
  });
  shell = h('div', { class: 'shell' }, h('aside', {}, h('div', { class: 'brand' }, h('span', { class: 'logo' }, 'N'), h('div', {}, h('b', {}, 'NOVEX'), h('small', {}, 'Complete Business Control'))), nav),
    h('div', { style: 'min-width:0' }, h('header', { class: 'top' },
      iconButton('Toggle menu', 'menu', () => {
        if (window.matchMedia('(max-width:900px)').matches) shell.classList.toggle('open');
        else update({ sidebar: prefs.sidebar === 'full' ? 'icons' : 'full' }, (m) => toast(m, true));
      }),
      companySelect, searchButton, h('div', { class: 'spacer' }), theme,
      iconButton('Appearance', 'palette', () => { location.hash = '/appearance'; }),
      h('span', { class: 'user' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, session.me.user.name.slice(0, 1).toUpperCase()), h('span', {}, session.me.user.name)),
      iconButton('Sign out', 'log-out', async () => { await api('/auth/logout', { method: 'POST' }); location.hash = ''; location.reload(); })),
    crumbs, main));
  app.replaceChildren(shell);
}

function authScreen(register = false) {
  const fields = register
    ? [{ name: 'organization', label: 'Organization' }, { name: 'company', label: 'Company' }, { name: 'currency', label: 'Currency', type: 'select', options: ['PKR', 'USD', 'GBP', 'EUR', 'AED'].map((c) => ({ value: c, label: c })) },
      { name: 'name', label: 'Your name' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'password', label: 'Password (10+ characters)', type: 'password' }]
    : [{ name: 'email', label: 'Email', type: 'email' }, { name: 'password', label: 'Password', type: 'password' }];
  const error = h('div', { class: 'error', role: 'alert' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); error.textContent = '';
    try { await api(register ? '/auth/register' : '/auth/login', { method: 'POST', body: Object.fromEntries(new FormData(form)) }); await start(); }
    catch (err) { error.textContent = err.message; }
  } }, h('div', { class: 'fields' }, fields.map(field)), error, h('div', { class: 'row' },
    h('button', { class: 'btn', type: 'button', onclick: () => authScreen(!register) }, register ? 'I have an account' : 'Create organization'),
    h('button', { class: 'btn primary', type: 'submit' }, register ? 'Create' : 'Sign in')));
  const point = (ic, title, text) => h('li', {}, h('span', { class: 'chip' }, icon(ic, 20)), h('div', {}, h('b', {}, title), h('span', {}, text)));
  app.replaceChildren(h('main', { class: 'auth-split' },
    h('section', { class: 'hero' }, h('div', { class: 'brand' }, h('span', { class: 'logo' }, 'N'), h('div', {}, h('b', {}, 'NOVEX'), h('small', {}, 'ERP'))),
      h('h1', {}, 'One Platform. Complete Business Control.'),
      h('ul', {}, point('receipt', 'Connected sales and purchasing', 'Documents post to stock and the ledger.'), point('sparkles', 'Smart suggestions', 'Reorder, overdue and cash warnings.'), point('palette', 'Yours to shape', 'Colours, density and dashboard layout.'))),
    h('section', { class: 'auth' }, h('div', { class: 'card' }, h('h2', {}, register ? 'Create your organization' : 'Sign in'), form))));
}

async function start() {
  try {
    session.companyId = '';
    session.me = await api('/auth/me');
  } catch (e) {
    if (e.status === 401) return authScreen();
    return app.replaceChildren(h('main', { class: 'auth' }, h('h1', {}, 'NOVEX ERP'), h('p', { class: 'error', role: 'alert' }, e.message)));
  }
  session.csrf = session.me.csrf;
  const saved = store.get('novex-company');
  session.companyId = session.me.companies.some((c) => c.id === saved) ? saved : session.me.companies[0].id;
  try { await loadPrefs(); } catch (e) { toast(e.message, true); }
  if (!location.hash || location.hash === '#/') history.replaceState(null, '', `#/${prefs.startPage}`);
  buildShell();
  await render();
}

apply();
window.addEventListener('hashchange', () => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); render(); });
window.addEventListener('refresh', render);
window.addEventListener('signed-out', () => authScreen());
window.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && session.me) { e.preventDefault(); palette(); } });
if (location.protocol === 'file:') {
  app.replaceChildren(h('main', { class: 'auth' }, h('h1', {}, 'NOVEX ERP'), h('div', { class: 'card' }, h('h2', {}, 'This file needs the NOVEX server'),
    h('p', {}, 'Opened straight from disk, there is no database to talk to, so nothing is shown.'),
    h('p', {}, 'Unzip the project, follow README.md, then open http://localhost:3000. The server serves this same page.'))));
} else start();
