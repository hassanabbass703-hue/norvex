import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { registry } from './http.js';
import { loginSchema, registerSchema } from './routes/auth.js';
import './routes/admin.js';
import './routes/master.js';
import './routes/trade.js';
import './routes/finance.js';
import './routes/reports.js';
import './routes/smart.js';
import { pool } from './db.js';

const schema = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' });
const json = (s: z.ZodType) => ({ required: true, content: { 'application/json': { schema: schema(s) } } });
const paths: Record<string, any> = {};
for (const r of registry) {
  const path = r.path.replace(/:(\w+)/g, '{$1}');
  (paths[path] ??= {})[r.method] = {
    summary: r.summary, description: `Permission: ${r.perm}`,
    parameters: [
      ...[...r.path.matchAll(/:(\w+)/g)].map((x) => ({ in: 'path', name: x[1], required: true, schema: { type: 'string', format: 'uuid' } })),
      ...(r.company === false ? [] : [{ in: 'header', name: 'X-Company-Id', required: true, schema: { type: 'string', format: 'uuid' } }]),
      ...(r.method === 'get' ? [] : [{ in: 'header', name: 'X-CSRF-Token', required: true, schema: { type: 'string' } },
        { in: 'header', name: 'Idempotency-Key', required: false, schema: { type: 'string' } }]),
    ],
    ...(r.body ? { requestBody: json(r.body) } : {}),
    responses: { 200: { description: 'Success' }, 400: { description: 'Validation error' }, 401: { description: 'Not signed in' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' }, 409: { description: 'Conflict' }, 422: { description: 'Business rule' } },
  };
}
const open = (summary: string, body?: z.ZodType) => ({ summary, security: [], ...(body ? { requestBody: json(body) } : {}), responses: { 200: { description: 'Success' } } });
paths['/auth/register'] = { post: open('Create organization and owner', registerSchema) };
paths['/auth/login'] = { post: open('Sign in', loginSchema) };
paths['/auth/logout'] = { post: open('Sign out') };
paths['/auth/me'] = { get: { summary: 'Current user, companies, permissions, CSRF token', responses: { 200: { description: 'Success' } } } };
writeFileSync('docs/openapi.json', JSON.stringify({ openapi: '3.1.0', info: { title: 'NOVEX ERP API', version: '0.1.0' }, servers: [{ url: '/api/v1' }],
  components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'novex_session' } } }, security: [{ session: [] }], paths }, null, 2));
console.log(`openapi.json: ${Object.keys(paths).length} paths`);
await pool.end();
