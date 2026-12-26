import { api, session } from './api.js';

export const DEFAULTS = { theme: 'dark', accent: '#8b7cff', density: 'comfortable', radius: 14, fontSize: 14, sidebar: 'full', background: 'aurora', startPage: 'dashboard', dashboard: [], columns: {} };
export const ACCENTS = [['Violet', '#8b7cff'], ['Ocean', '#2f9bff'], ['Emerald', '#1fbf83'], ['Amber', '#f0a429'], ['Rose', '#f25f8b'], ['Graphite', '#8a93a8']];
const read = () => { try { return JSON.parse(localStorage.getItem('novex-prefs')) || {}; } catch { return {}; } };
export let prefs = { ...DEFAULTS, ...read() };

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** Black or white, whichever reads better on the chosen accent, so any custom colour stays legible. */
export const onColor = (hex) => (1.05 / (luminance(hex) + 0.05) >= (luminance(hex) + 0.05) / 0.05 ? '#ffffff' : '#000000');
export const resolvedTheme = () => (prefs.theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : prefs.theme);

export function apply() {
  const root = document.documentElement;
  Object.assign(root.dataset, { theme: resolvedTheme(), density: prefs.density, sidebar: prefs.sidebar, background: prefs.background });
  root.style.setProperty('--accent', prefs.accent);
  root.style.setProperty('--on-accent', onColor(prefs.accent));
  root.style.setProperty('--radius', `${prefs.radius}px`);
  root.style.fontSize = `${prefs.fontSize}px`;
}
function cache() { try { localStorage.setItem('novex-prefs', JSON.stringify(prefs)); } catch { /* cache only */ } }

let timer;
export function update(patch, onError) {
  prefs = { ...prefs, ...patch };
  apply(); cache();
  clearTimeout(timer);
  timer = setTimeout(() => { if (session.me) api('/preferences', { method: 'PUT', body: prefs }).catch((e) => onError?.(e.message)); }, 400);
}
/** The server copy wins, so the look follows the user to any device. */
export async function load() {
  prefs = { ...DEFAULTS, ...(await api('/preferences')) };
  apply(); cache();
}
export async function reset() { prefs = { ...DEFAULTS }; apply(); cache(); await api('/preferences', { method: 'PUT', body: prefs }); }
matchMedia('(prefers-color-scheme: light)').addEventListener('change', apply);
