// Seeds 10,000 customers and 5,000 products into a *_test database and measures common reads.
import autocannon from 'autocannon';
import pg from 'pg';
import { migrate } from '../dist/server/src/migrate.js';

const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
await owner.connect();
if (!(await owner.query('SELECT current_database() d')).rows[0].d.endsWith('_test')) throw new Error('Load test only runs against a *_test database');
await owner.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
await migrate(process.env.MIGRATION_DATABASE_URL);
const { createApp } = await import('../dist/server/src/app.js');
const server = createApp().listen(3200);
const base = 'http://localhost:3200/api/v1';
const reg = await fetch(`${base}/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ organization: 'Load', company: 'Load Co', currency: 'USD', name: 'Load', email: 'load@test.example', password: 'load-test-password' }) });
const cookie = reg.headers.get('set-cookie').split(';')[0];
const me = (await (await fetch(`${base}/auth/me`, { headers: { cookie } })).json()).data;
const { id: company, org_id: org } = (await owner.query('SELECT id, org_id FROM companies')).rows[0];
await owner.query(`INSERT INTO partners (org_id, company_id, kind, name) SELECT $1,$2,'customer','Customer '||g FROM generate_series(1,10000) g`, [org, company]);
await owner.query(`INSERT INTO products (org_id, company_id, sku, name) SELECT $1,$2,'SKU-'||g,'Product '||g FROM generate_series(1,5000) g`, [org, company]);
await owner.query('ANALYZE');
await owner.end();
for (const path of ['/customers?size=20', '/products?size=20&q=Product%2049', '/dashboard']) {
  const r = await autocannon({ url: base + path, connections: 10, duration: 8, headers: { cookie, 'x-company-id': me.companies[0].id } });
  console.log(`${path}  p50=${r.latency.p50}ms p97.5=${r.latency.p97_5}ms p99=${r.latency.p99}ms  ${Math.round(r.requests.average)} req/s  errors=${r.errors + r.non2xx}`);
}
server.close();
process.exit(0);
