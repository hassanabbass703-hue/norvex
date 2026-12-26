import argon2 from 'argon2';
import { z } from 'zod';
import { seedCompany } from '../company.js';
import { bad, forbidden, notFound } from '../errors.js';
import { paginate, route, type Ctx } from '../http.js';
import { PERMISSIONS } from '../permissions.js';
import { password } from './auth.js';

const name = z.string().trim().min(2).max(100);

route({ method: 'post', path: '/admin/companies', perm: 'admin.company', company: false, summary: 'Create a company with chart of accounts, branch and warehouse',
  body: z.object({ name, currency: z.enum(['USD', 'PKR', 'GBP', 'EUR', 'AED']) }),
  handler: async ({ db, body, audit }) => { const id = await seedCompany(db, body.name, body.currency); await audit('create', 'company', id, body); return { id }; } });

route({ method: 'put', path: '/admin/company', perm: 'admin.company', summary: 'Update settings of the selected company',
  body: z.object({ discountLimit: z.number().min(0).max(100) }),
  handler: async ({ db, companyId, body, audit }) => { await db.run('UPDATE companies SET discount_limit=$2 WHERE id=$1', [companyId, body.discountLimit]); await audit('update', 'company', companyId, body); } });

route({ method: 'get', path: '/admin/branches', perm: 'masterdata.read', summary: 'List branches',
  handler: async ({ db, companyId }) => db.many('SELECT id, name FROM branches WHERE company_id=$1 ORDER BY name', [companyId]) });

route({ method: 'post', path: '/admin/branches', perm: 'admin.company', summary: 'Create a branch', body: z.object({ name }),
  handler: async ({ db, companyId, body, audit }) => { const r = await db.one('INSERT INTO branches (company_id, name) VALUES ($1,$2) RETURNING id', [companyId, body.name]); await audit('create', 'branch', r.id, body); return r; } });

/** Nobody may hand out, or take control of, more access than they hold themselves. */
async function assertGrantable(ctx: Ctx, roleIds: string[]) {
  const roles = await ctx.db.many('SELECT permissions FROM roles WHERE id = ANY($1::uuid[])', [roleIds]);
  if (roles.length !== new Set(roleIds).size) throw notFound('Role');
  if (roles.some((r) => r.permissions.some((p: string) => !ctx.perms.has(p)))) throw forbidden('You cannot grant permissions you do not hold');
}
async function assertManageable(ctx: Ctx, userId: string) {
  if (!(await ctx.db.maybe('SELECT 1 FROM users WHERE id=$1', [userId]))) throw notFound('User');
  const held = await ctx.db.many('SELECT role_id FROM user_roles WHERE user_id=$1', [userId]);
  await assertGrantable(ctx, held.map((h) => h.role_id));
}

route({ method: 'get', path: '/admin/users', perm: 'admin.users', company: false, summary: 'List users',
  handler: async (ctx) => paginate(ctx, {
    sql: `SELECT u.id, u.name, u.email, u.active, coalesce(string_agg(r.name, ', '),'') AS roles FROM users u
          LEFT JOIN user_roles ur ON ur.user_id=u.id LEFT JOIN roles r ON r.id=ur.role_id GROUP BY u.id`,
    params: [], search: ['name', 'email'], sort: ['name', 'email'], defaultSort: 'name' }) });

route({ method: 'post', path: '/admin/users', perm: 'admin.users', company: false, summary: 'Create a user with roles',
  body: z.object({ name, email: z.email(), password, roleIds: z.array(z.uuid()).min(1) }),
  handler: async (ctx) => {
    const { db, orgId, body } = ctx;
    await assertGrantable(ctx, body.roleIds);
    const u = await db.one('INSERT INTO users (org_id, email, name, password_hash) VALUES ($1,$2,$3,$4) RETURNING id',
      [orgId, body.email, body.name, await argon2.hash(body.password, { type: argon2.argon2id })]);
    for (const r of body.roleIds) await db.run('INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)', [u.id, r]);
    await ctx.audit('create', 'user', u.id, { email: body.email, roleIds: body.roleIds });
    return u;
  } });

route({ method: 'put', path: '/admin/users/:id', perm: 'admin.users', company: false, summary: 'Activate, deactivate or reset password; revokes sessions',
  body: z.object({ active: z.boolean().optional(), password: password.optional() }),
  handler: async (ctx) => {
    const { db, id, userId, body } = ctx;
    if (id === userId) throw bad('Change your own account from your profile');
    await assertManageable(ctx, id);
    if (body.active !== undefined) await db.run('UPDATE users SET active=$2 WHERE id=$1', [id, body.active]);
    if (body.password) await db.run('UPDATE users SET password_hash=$2, failed_logins=0, locked_until=NULL WHERE id=$1', [id, await argon2.hash(body.password, { type: argon2.argon2id })]);
    await db.run('DELETE FROM sessions WHERE user_id=$1', [id]);
    await ctx.audit('update', 'user', id, { active: body.active, passwordReset: !!body.password });
  } });

route({ method: 'get', path: '/admin/roles', perm: 'admin.users', company: false, summary: 'List roles and the permission catalogue',
  handler: async ({ db }) => ({ roles: await db.many('SELECT id, name, permissions FROM roles ORDER BY name'), permissions: PERMISSIONS }) });

route({ method: 'post', path: '/admin/roles', perm: 'admin.users', company: false, summary: 'Create a custom role',
  body: z.object({ name, permissions: z.array(z.enum(PERMISSIONS)).min(1) }),
  handler: async (ctx) => {
    if (ctx.body.permissions.some((p) => !ctx.perms.has(p))) throw forbidden('You cannot grant permissions you do not hold');
    const r = await ctx.db.one('INSERT INTO roles (name, permissions) VALUES ($1,$2) RETURNING id', [ctx.body.name, ctx.body.permissions]);
    await ctx.audit('create', 'role', r.id, ctx.body);
    return r;
  } });

route({ method: 'get', path: '/admin/audit', perm: 'audit.read', company: false, summary: 'Audit log of the organization',
  handler: async (ctx) => paginate(ctx, {
    sql: 'SELECT a.id, a.at, u.name AS user_name, a.action, a.entity, a.entity_id FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id',
    params: [], search: ['user_name', 'action', 'entity'], sort: ['at', 'action', 'entity'], defaultSort: 'at' }) });
