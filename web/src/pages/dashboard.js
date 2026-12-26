import { ArcElement, BarController, BarElement, CategoryScale, Chart, DoughnutController, Legend, LinearScale, Tooltip } from 'chart.js';
import { api, session } from '../core/api.js';
import { icon } from '../core/icons.js';
import { prefs, update } from '../core/prefs.js';
import { button, h, money, page, table, toast, today } from '../core/ui.js';
import { insightList } from './smart.js';

Chart.register(ArcElement, BarController, BarElement, CategoryScale, DoughnutController, LinearScale, Legend, Tooltip);
let charts = [];

const change = (now, before) => {
  if (Number(before) === 0) return h('small', { class: 'trend' }, 'No earlier figure');
  const pct = ((now - before) / Math.abs(before)) * 100;
  return h('small', { class: `trend ${pct >= 0 ? 'up' : 'down'}` }, icon(pct >= 0 ? 'trending-up' : 'trending-down', 14), ` ${Math.abs(pct).toFixed(1)}% vs previous`);
};
const kpi = (title, ic, value, span = 3) => ({ title, span, draw: (x) => h('div', { class: 'kpi' }, h('span', { class: 'chip' }, icon(ic, 20)), h('div', {}, h('strong', {}, value(x)[0]), value(x)[1] ?? null)) });
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function chart(label, config, empty) {
  if (empty) return h('div', { class: 'empty' }, icon('chart-column', 30), h('div', {}, 'Nothing posted in this period.'));
  const canvas = h('canvas', { role: 'img', 'aria-label': label });
  queueMicrotask(() => requestAnimationFrame(() => { if (canvas.isConnected) charts.push(new Chart(canvas, config)); }));
  return h('div', { style: 'height:260px;position:relative' }, canvas);
}
const axis = () => ({ ticks: { color: css('--muted') }, grid: { color: css('--line') } });
const ranked = (rows) => {
  const max = Math.max(1, ...rows.map((r) => Number(r.value)));
  return rows.length ? h('ol', { class: 'ranked' }, rows.map((r) => h('li', {}, h('span', {}, r.name), h('b', {}, money(r.value)), h('i', { style: `width:${(Number(r.value) / max) * 100}%` }))))
    : h('div', { class: 'empty' }, 'No invoices in this period.');
};

const WIDGETS = {
  revenue: kpi('Revenue', 'trending-up', ({ d }) => [money(d.revenue), change(d.revenue, d.previous.revenue)]),
  net: kpi('Net profit', 'banknote', ({ d }) => [money(d.netProfit), change(d.netProfit, d.previous.netProfit)]),
  cash: kpi('Cash position', 'wallet', ({ d }) => [money(d.cash)]),
  receivable: kpi('Receivable', 'hand-coins', ({ d }) => [money(d.receivable), h('small', {}, `${d.open_invoices} open invoices`)]),
  gross: kpi('Gross profit', 'chart-column', ({ d }) => [money(d.grossProfit)]),
  expenses: kpi('Total expenses', 'receipt', ({ d }) => [money(d.expenses)]),
  payable: kpi('Payable', 'credit-card', ({ d }) => [money(d.payable)]),
  attention: kpi('Waiting for approval', 'clipboard-check', ({ d }) => [d.approvals, h('small', {}, `${d.low_stock} low-stock products`)]),
  trend: { title: 'Revenue and expenses', span: 8, draw: ({ d }) => chart('Revenue and expenses by month', { type: 'bar', data: { labels: d.trend.map((t) => t.month), datasets: [
    { label: 'Revenue', data: d.trend.map((t) => Number(t.revenue)), backgroundColor: prefs.accent, borderRadius: 8, maxBarThickness: 46 },
    { label: 'Expenses', data: d.trend.map((t) => Number(t.expenses)), backgroundColor: css('--muted'), borderRadius: 8, maxBarThickness: 46 }] },
  options: { maintainAspectRatio: false, animation: { duration: 350 }, color: css('--text'), scales: { x: axis(), y: axis() } } }, !d.trend.length) },
  insights: { title: 'Smart suggestions', span: 4, draw: ({ s }) => insightList(s.items) },
  breakdown: { title: 'Expense breakdown', span: 4, draw: ({ d }) => chart('Expense breakdown', { type: 'doughnut', data: { labels: d.expenseBreakdown.map((e) => e.name),
    datasets: [{ data: d.expenseBreakdown.map((e) => Number(e.amount)), backgroundColor: [prefs.accent, '#2f9bff', '#1fbf83', '#f0a429', '#f25f8b', '#8a93a8'], borderWidth: 0 }] },
  options: { maintainAspectRatio: false, cutout: '68%', plugins: { legend: { position: 'bottom', labels: { color: css('--text') } } } } }, !d.expenseBreakdown.length) },
  customers: { title: 'Top customers', span: 4, draw: ({ top }) => ranked(top.customers) },
  products: { title: 'Top products', span: 4, draw: ({ top }) => ranked(top.products) },
  activity: { title: 'Recent activity', span: 12, draw: ({ d }) => table([{ key: 'at', label: 'When', type: 'time' }, { key: 'user_name', label: 'User' }, { key: 'action', label: 'Action' }, { key: 'entity', label: 'Record' }], d.activity) },
};

/** Saved order first, then any widget added since the layout was saved. */
function layout() {
  const saved = prefs.dashboard.filter((w) => WIDGETS[w.id]);
  const missing = Object.keys(WIDGETS).filter((id) => !saved.some((w) => w.id === id)).map((id) => ({ id, hidden: false, span: WIDGETS[id].span }));
  return [...saved, ...missing];
}

export async function dashboard() {
  const year = today().slice(0, 4);
  const from = h('input', { type: 'date', value: `${year}-01-01`, 'aria-label': 'From date' });
  const to = h('input', { type: 'date', value: today(), 'aria-label': 'To date' });
  const grid = h('div', { class: 'widgets' });
  let data, editing = false, dragged;

  const save = (next) => { update({ dashboard: next }, (m) => toast(m, true)); draw(); };
  const moveTo = (id, index) => { const list = layout(); const [w] = list.splice(list.findIndex((x) => x.id === id), 1); list.splice(index, 0, w); save(list); };
  const patch = (id, change_) => save(layout().map((w) => (w.id === id ? { ...w, ...change_ } : w)));

  function draw() {
    charts.forEach((c) => c.destroy()); charts = [];
    const list = layout();
    grid.replaceChildren(...list.map((w, i) => {
      if (w.hidden && !editing) return null;
      const def = WIDGETS[w.id];
      const tool = (label, ic, fn) => h('button', { class: 'icon-btn', type: 'button', 'aria-label': `${label}: ${def.title}`, title: label, onclick: fn }, icon(ic, 15));
      const card = h('section', { class: `card widget span-${w.span}${w.hidden ? ' off' : ''}`, 'data-widget': w.id, draggable: editing ? 'true' : undefined },
        h('header', {}, editing ? icon('grip-vertical', 15) : null, h('h2', {}, def.title),
          editing ? h('div', { class: 'widget-tools' },
            tool('Move earlier', 'chevron-up', () => i > 0 && moveTo(w.id, i - 1)), tool('Move later', 'chevron-down', () => i < list.length - 1 && moveTo(w.id, i + 1)),
            tool('Change width', 'maximize-2', () => patch(w.id, { span: { 3: 4, 4: 6, 6: 8, 8: 12, 12: 3 }[w.span] || 4 })),
            tool(w.hidden ? 'Show' : 'Hide', w.hidden ? 'eye-off' : 'eye', () => patch(w.id, { hidden: !w.hidden }))) : null),
        def.draw(data));
      card.addEventListener('dragstart', () => { dragged = w.id; });
      card.addEventListener('dragover', (e) => { if (editing) e.preventDefault(); });
      card.addEventListener('drop', (e) => { e.preventDefault(); if (dragged && dragged !== w.id) moveTo(dragged, i); });
      return card;
    }).filter(Boolean));
  }
  async function load() {
    const range = `from=${from.value}&to=${to.value}`;
    const [d, s, top] = await Promise.all([api(`/dashboard?${range}`), api('/insights'), api(`/analytics/top?${range}`)]);
    data = { d, s, top };
    draw();
  }
  await load();

  const preset = (label, start) => button(label, async () => { from.value = start(); to.value = today(); await load(); });
  const customise = button('Customize', async () => {
    editing = !editing; customise.lastChild.textContent = editing ? 'Done' : 'Customize'; draw();
  });
  customise.prepend(icon('sliders-horizontal', 16), ' ');
  const hour = new Date().getHours();
  return page('Dashboard', `Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, ${session.me.user.name}. Every figure comes from posted records.`,
    [customise],
    h('div', { class: 'toolbar' }, preset('This month', () => `${today().slice(0, 7)}-01`), preset('This year', () => `${year}-01-01`), from, to, button('Apply', load)),
    grid);
}
