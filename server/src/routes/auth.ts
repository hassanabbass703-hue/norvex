import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { tx, type Db } from '../db.js';
import { AppError, bad } from '../errors.js';
import { authenticate, readCookie, route, SESSION_COOKIE, sha } from '../http.js';
import { DEFAULT_ROLES } from '../permissions.js';
import { seedCompany } from '../company.js';

export const password = z.string().min(10, 'Use at least 10 characters').max(200);
export const registerSchema = z.object({
  organization: z.string().trim().min(2).max(100), company: z.string().trim().min(2).max(100),
  currency: z.enum(['USD', 'PKR', 'GBP', 'EUR', 'AED']), name: z.string().trim().min(2).max(100),
  email: z.email().max(200), password,
});
export const loginSchema = z.object({ email: z.email().max(200), password: z.string().min(1).max(200) });
const DUMMY_HASH = await argon2.hash('timing-equaliser-password', { type: argon2.argon2id });

export async function register(db: Db, input: z.infer<typeof registerSchema>) {
  const org = await db.one('INSERT INTO organizations (name) VALUES ($1) RETURNING id', [input.organization]);
  await db.setOrg(org.id);
  const hash = await argon2.hash(input.password, { type: argon2.argon2id });
  await db.run("SELECT set_config('app.org', '', true)");
  if (await db.maybe('SELECT 1 FROM users WHERE lower(email)=lower($1)', [input.email])) throw bad('That email is already registered', 'EMAIL_TAKEN');
  await db.setOrg(org.id);
  const user = await db.one('INSERT INTO users (org_id, email, name, password_hash) VALUES ($1,$2,$3,$4) RETURNING id',
    [org.id, input.email, input.name, hash]);
  for (const [name, permissions] of Object.entries(DEFAULT_ROLES)) {
    const role = await db.one('INSERT INTO roles (name, permissions) VALUES ($1,$2) RETURNING id', [name, permissions]);
    if (name === 'Owner') await db.run('INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)', [user.id, role.id]);
  }
  const companyId = await seedCompany(db, input.company, input.currency);
  await db.run('INSERT INTO audit_logs (company_id, user_id, action, entity, entity_id) VALUES ($1,$2,$3,$4,$5)',
    [companyId, user.id, 'register', 'organization', org.id]);
  return { userId: user.id as string, orgId: org.id as string, companyId };
}

async function startSession(db: Db, userId: string, res: Response) {
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(24).toString('base64url');
  await db.run('DELETE FROM sessions WHERE expires_at < now()');
  await db.run('INSERT INTO sessions (token_hash, user_id, csrf, expires_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4))',
    [sha(token), userId, csrf, config.SESSION_HOURS * 3600]);
  return () => res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: config.NODE_ENV === 'production', path: '/', maxAge: config.SESSION_HOURS * 3_600_000,
  });
}

async function profile(db: Db, userId: string) {
  const user = await db.one('SELECT id, name, email FROM users WHERE id=$1', [userId]);
  const companies = await db.many('SELECT id, name, currency, discount_limit FROM companies ORDER BY created_at');
  return { user, companies };
}

export function authRouter() {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60_000, limit: config.LOGIN_LIMIT, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', 'Too many attempts. Try again in 15 minutes.')),
  });
  const ok = (res: Response, data: unknown) => res.json({ success: true, data, meta: { requestId: res.locals.requestId } });

  router.post('/auth/register', limiter, async (req: Request, res: Response) => {
    if (config.ALLOW_REGISTRATION !== 'true') throw new AppError(403, 'REGISTRATION_CLOSED', 'Creating new organizations is disabled on this server');
    const input = registerSchema.parse(req.body);
    const { setCookie } = await tx(async (db) => {
      const { userId } = await register(db, input);
      return { setCookie: await startSession(db, userId, res) };
    });
    setCookie();
    ok(res, {});
  });

  router.post('/auth/login', limiter, async (req: Request, res: Response) => {
    const input = loginSchema.parse(req.body);
    // The failure counter must survive, so failures are returned (committed) rather than thrown inside the transaction.
    const outcome = await tx(async (db) => {
      const u = await db.maybe('SELECT id, org_id, password_hash, active, locked_until > now() AS locked FROM users WHERE lower(email)=lower($1) FOR UPDATE', [input.email]);
      const valid = await argon2.verify(u?.password_hash ?? DUMMY_HASH, input.password);
      if (!u || !u.active || u.locked) return null;
      if (!valid) {
        await db.run(`UPDATE users SET failed_logins = failed_logins + 1,
          locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id=$1`, [u.id]);
        return null;
      }
      await db.run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id=$1', [u.id]);
      const setCookie = await startSession(db, u.id, res);
      await db.setOrg(u.org_id);
      await db.run('INSERT INTO audit_logs (user_id, action, entity, entity_id) VALUES ($1,$2,$3,$4)', [u.id, 'login', 'user', u.id]);
      return { setCookie };
    });
    if (!outcome) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect, or the account is temporarily locked');
    outcome.setCookie();
    ok(res, {});
  });

  router.get('/auth/me', async (req, res) => {
    const data = await tx(async (db) => {
      const auth = await authenticate(db, req);
      return { ...(await profile(db, auth.userId)), csrf: auth.csrf, permissions: [...auth.perms] };
    });
    ok(res, data);
  });

  router.post('/auth/logout', async (req, res) => {
    const token = readCookie(req);
    if (token) await tx((db) => db.run('DELETE FROM sessions WHERE token_hash=$1', [sha(token)]));
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    ok(res, {});
  });
  return router;
}

route({
  method: 'post', path: '/auth/password', perm: 'session', company: false, summary: 'Change own password and end all sessions',
  body: z.object({ current: z.string().max(200), next: password }),
  handler: async ({ db, userId, body, audit }) => {
    const u = await db.one('SELECT password_hash FROM users WHERE id=$1', [userId]);
    if (!(await argon2.verify(u.password_hash, body.current))) throw bad('Current password is incorrect');
    await db.run('UPDATE users SET password_hash=$2 WHERE id=$1', [userId, await argon2.hash(body.next, { type: argon2.argon2id })]);
    await db.run('DELETE FROM sessions WHERE user_id=$1', [userId]);
    await audit('password.change', 'user', userId);
  },
});
