import { createHash, randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { Db, tx } from './db.js';
import { AppError, conflict, forbidden } from './errors.js';
import type { Permission } from './permissions.js';

export interface Ctx<B = any> {
  db: Db; orgId: string; userId: string; companyId: string; perms: Set<string>;
  body: B; query: Record<string, string>; id: string;
  audit(action: string, entity: string, entityId?: string | null, details?: unknown): Promise<unknown>;
}

interface Spec<S extends z.ZodType> {
  method: 'get' | 'post' | 'put' | 'delete';
  path: string;
  perm: Permission | 'session';
  summary: string;
  body?: S;
  /** false for organisation-level routes that do not need X-Company-Id */
  company?: boolean;
  handler: (ctx: Ctx<z.infer<S>>) => Promise<unknown>;
}

export const registry: Spec<any>[] = [];
export function route<S extends z.ZodType>(spec: Spec<S>) { registry.push(spec); }

export const sha = (v: string) => createHash('sha256').update(v).digest('hex');
export const SESSION_COOKIE = 'novex_session';
export function readCookie(req: Request): string | undefined {
  return req.headers.cookie?.split(';').map((c) => c.trim().split('=')).find(([k]) => k === SESSION_COOKIE)?.[1];
}

const UUID = z.uuid();

export async function authenticate(db: Db, req: Request) {
  const token = readCookie(req);
  const s = token && await db.maybe<{ user_id: string; org_id: string; csrf: string }>(
    `SELECT s.user_id, u.org_id, s.csrf FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`, [sha(token)]);
  if (!s) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in');
  await db.setOrg(s.org_id);
  const rows = await db.many<{ p: string }>(
    `SELECT DISTINCT unnest(r.permissions) AS p FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`, [s.user_id]);
  return { userId: s.user_id, orgId: s.org_id, csrf: s.csrf, perms: new Set(rows.map((r) => r.p)) };
}

export function mount(router: Router) {
  for (const spec of registry) {
    router[spec.method](spec.path, async (req: Request, res: Response) => {
      const result = await tx(async (db) => {
        const auth = await authenticate(db, req);
        const write = spec.method !== 'get';
        if (write && req.headers['x-csrf-token'] !== auth.csrf) throw new AppError(403, 'CSRF', 'Security token missing or invalid. Reload the page.');
        if (spec.perm !== 'session' && !auth.perms.has(spec.perm)) throw forbidden();

        let companyId = '';
        if (spec.company !== false) {
          const header = UUID.safeParse(req.headers['x-company-id']);
          if (!header.success || !(await db.maybe('SELECT 1 FROM companies WHERE id = $1', [header.data]))) {
            throw forbidden('Unknown company');
          }
          companyId = header.data;
        }
        const id = req.params.id === undefined ? '' : String(req.params.id);
        if (id && !UUID.safeParse(id).success) throw new AppError(404, 'NOT_FOUND', 'Record not found');
        const body = spec.body ? spec.body.parse(req.body ?? {}) : {};

        // A repeated submit with the same key returns the first answer instead of doing the work twice.
        const key = write ? req.header('idempotency-key')?.slice(0, 100) : undefined;
        if (key) {
          const hash = sha(`${spec.method} ${req.path} ${companyId} ${JSON.stringify(req.body ?? {})}`);
          const fresh = await db.run(
            'INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [auth.userId, key, hash]);
          if (!fresh) {
            const old = await db.one('SELECT request_hash, response FROM idempotency_keys WHERE user_id=$1 AND key=$2', [auth.userId, key]);
            if (old.request_hash !== hash) throw conflict('Idempotency key was already used for a different request');
            return old.response;
          }
        }
        const ctx: Ctx = {
          db, orgId: auth.orgId, userId: auth.userId, companyId, perms: auth.perms, body, id,
          query: req.query as Record<string, string>,
          audit: (action, entity, entityId = null, details = {}) => db.run(
            'INSERT INTO audit_logs (company_id, user_id, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5,$6)',
            [companyId || null, auth.userId, action, entity, entityId, JSON.stringify(details)]),
        };
        const data = (await spec.handler(ctx)) ?? {};
        if (key) await db.run('UPDATE idempotency_keys SET response=$3 WHERE user_id=$1 AND key=$2', [auth.userId, key, JSON.stringify(data)]);
        return data;
      });
      res.json({ success: true, data: result, meta: { requestId: res.locals.requestId } });
    });
  }
}
export const newRequestId = () => randomUUID();

/** Server-side search, sort and pagination over a fixed query. Sort columns are whitelisted. */
export async function paginate(ctx: Ctx, opts: {
  sql: string; params: unknown[]; search: string[]; sort: string[]; defaultSort: string;
}) {
  const page = Math.max(1, Math.trunc(Number(ctx.query.page)) || 1);
  const size = Math.min(100, Math.max(1, Math.trunc(Number(ctx.query.size)) || 20));
  const params = [...opts.params];
  let where = '';
  const term = String(ctx.query.q ?? '').trim().slice(0, 100);
  if (term) {
    params.push(`%${term.replace(/[\\%_]/g, '\\$&')}%`);
    where = `WHERE ${opts.search.map((c) => `x.${c}::text ILIKE $${params.length}`).join(' OR ')}`;
  }
  const sort = opts.sort.includes(ctx.query.sort ?? '') ? ctx.query.sort! : opts.defaultSort;
  const dir = ctx.query.dir === 'asc' ? 'ASC' : 'DESC';
  const rows = await ctx.db.many(
    `SELECT *, count(*) OVER()::int AS _total FROM (${opts.sql}) x ${where}
     ORDER BY x.${sort} ${dir}, x.id LIMIT ${size} OFFSET ${(page - 1) * size}`, params);
  return { items: rows.map(({ _total, ...r }) => r), total: rows[0]?._total ?? 0, page, size };
}
