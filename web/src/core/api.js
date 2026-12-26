export const session = { csrf: '', companyId: '', me: null };
export const can = (p) => !!session.me && session.me.permissions.includes(p);
export const company = () => session.me.companies.find((c) => c.id === session.companyId);

export async function api(path, { method = 'GET', body, key } = {}) {
  const headers = {};
  if (session.companyId) headers['X-Company-Id'] = session.companyId;
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-CSRF-Token'] = session.csrf;
    if (key) headers['Idempotency-Key'] = key;
  }
  let res;
  try { res = await fetch(`/api/v1${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }); }
  catch { throw new Error('Cannot reach the server. Check your connection and try again.'); }
  const json = await res.json().catch(() => null);
  if (!json || !json.success) {
    const error = new Error(json?.error?.message || `Request failed (${res.status})`);
    error.status = res.status;
    if (res.status === 401 && session.me) { session.me = null; window.dispatchEvent(new Event('signed-out')); }
    throw error;
  }
  return json.data;
}
/** Every page of a paginated list, for pick lists. */
export async function all(path) {
  const out = [];
  for (let page = 1; ; page++) {
    const r = await api(`${path}?size=100&page=${page}&dir=asc`);
    out.push(...r.items);
    if (out.length >= r.total || !r.items.length) return out;
  }
}
