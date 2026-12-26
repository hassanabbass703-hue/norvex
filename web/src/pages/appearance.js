import { icon } from '../core/icons.js';
import { ACCENTS, prefs, reset, update } from '../core/prefs.js';
import { button, h, page, toast } from '../core/ui.js';

const save = (patch) => update(patch, (m) => toast(m, true));
function segmented(label, key, options) {
  const group = h('div', { class: 'segmented', role: 'group', 'aria-label': label });
  const draw = () => group.replaceChildren(...options.map(([value, text]) => h('button', { type: 'button', 'aria-pressed': String(prefs[key] === value), onclick: () => { save({ [key]: value }); draw(); } }, text)));
  draw();
  return h('div', { class: 'setting' }, h('b', {}, label), group);
}
function slider(label, key, min, max, unit) {
  const out = h('output', {}, `${prefs[key]}${unit}`);
  const input = h('input', { type: 'range', min, max, value: prefs[key], 'aria-label': label, oninput: () => { out.textContent = `${input.value}${unit}`; save({ [key]: Number(input.value) }); } });
  return h('div', { class: 'setting' }, h('b', {}, label), h('div', { class: 'range' }, input, out));
}

export function appearance(pages) {
  const swatches = h('div', { class: 'swatches', role: 'group', 'aria-label': 'Accent colour' });
  const custom = h('input', { type: 'color', value: prefs.accent, 'aria-label': 'Custom accent colour', oninput: () => { save({ accent: custom.value }); draw(); } });
  const draw = () => swatches.replaceChildren(...ACCENTS.map(([name, hex]) => h('button', { type: 'button', class: 'swatch', style: `background:${hex}`, title: name, 'aria-label': name,
    'aria-pressed': String(prefs.accent === hex), onclick: () => { save({ accent: hex }); custom.value = hex; draw(); } }, prefs.accent === hex ? icon('circle-check', 18) : null)), custom);
  draw();
  const start = h('select', { 'aria-label': 'Start page', value: prefs.startPage, onchange: () => save({ startPage: start.value }) }, pages.map(([k, l]) => h('option', { value: k }, l)));
  return page('Appearance', 'Make NOVEX yours. Choices are saved to your account and follow you to any device.',
    button('Reset to default', async () => { await reset(); window.dispatchEvent(new Event('refresh')); }),
    h('div', { class: 'card settings' },
      segmented('Theme', 'theme', [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']]),
      h('div', { class: 'setting' }, h('b', {}, 'Accent colour'), swatches),
      segmented('Density', 'density', [['comfortable', 'Comfortable'], ['compact', 'Compact']]),
      segmented('Sidebar', 'sidebar', [['full', 'Full'], ['icons', 'Icons only']]),
      segmented('Background', 'background', [['aurora', 'Aurora'], ['plain', 'Plain']]),
      slider('Corner roundness', 'radius', 0, 22, 'px'),
      slider('Text size', 'fontSize', 13, 17, 'px'),
      h('div', { class: 'setting' }, h('b', {}, 'Start page'), start)),
    h('p', { class: 'muted' }, 'Dashboard widgets are arranged on the dashboard with Customize. Table columns are chosen on each list.'));
}
