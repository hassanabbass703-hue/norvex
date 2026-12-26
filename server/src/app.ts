import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { pino } from 'pino';
import { ZodError } from 'zod';
import { config } from './config.js';
import { pool } from './db.js';
import { AppError } from './errors.js';
import { mount, newRequestId } from './http.js';
import { authRouter } from './routes/auth.js';
import './routes/admin.js';
import './routes/master.js';
import './routes/trade.js';
import './routes/finance.js';
import './routes/reports.js';
import './routes/smart.js';

export const log = pino({ level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL });
const PG_ERRORS: Record<string, [number, string, string?]> = {
  '23505': [409, 'DUPLICATE', 'A record with these details already exists'],
  '23503': [422, 'INVALID_REFERENCE', 'A referenced record does not exist'],
  '23514': [422, 'CONSTRAINT', 'The change would break a data rule'],
  '22003': [422, 'OUT_OF_RANGE', 'A number is too large'],
  '40001': [409, 'RETRY', 'Another change happened at the same time. Try again.'],
  '40P01': [409, 'RETRY', 'Another change happened at the same time. Try again.'],
  NVX01: [409, 'IMMUTABLE'], NVX02: [422, 'PERIOD_CLOSED'], NVX03: [422, 'UNBALANCED'],
};

export function createApp(htmlPath = 'dist/web/novex.html') {
  const app = express();
  const html = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : null;
  // CSP allows exactly the bundled inline script, identified by its hash.
  const hashes = [...(html ?? '').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => `'sha256-${createHash('sha256').update(x[1]!).digest('base64')}'`);
  app.disable('x-powered-by');
  if (config.NODE_ENV === 'production') app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'", ...hashes], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'],
    connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: config.NODE_ENV === 'production' ? [] : null,
  } } }));
  app.use((req, res, next) => {
    res.locals.requestId = newRequestId();
    res.setHeader('X-Request-Id', res.locals.requestId);
    const start = Date.now();
    res.on('finish', () => log.info({ requestId: res.locals.requestId, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start }));
    next();
  });
  app.get('/health', async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ status: 'ok' }); } catch { res.status(503).json({ status: 'database unavailable' }); }
  });
  const api = express.Router();
  api.use(express.json({ limit: '256kb' }));
  api.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  api.use(authRouter());
  mount(api);
  api.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Unknown endpoint')));
  app.use('/api/v1', api);
  app.get('/', (_req, res) => { if (html) res.type('html').send(html); else res.status(503).send('Run "npm run build" first.'); });

  app.use((error: any, _req: Request, res: Response, _next: NextFunction) => {
    let status = 500, code = 'INTERNAL', message = 'Something went wrong. Please try again.', details: unknown[] = [];
    if (error instanceof AppError) ({ status, code, message, details } = error);
    else if (error instanceof ZodError) {
      status = 400; code = 'VALIDATION_ERROR';
      details = error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
      message = `Check the form: ${error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`;
    } else if (PG_ERRORS[error.code]) {
      const [s, c, text] = PG_ERRORS[error.code]!; status = s; code = c; message = text ?? error.message;
    } else if (error.type === 'entity.parse.failed') { status = 400; code = 'BAD_JSON'; message = 'Request body is not valid JSON'; }
    else if (error.type === 'entity.too.large') { status = 413; code = 'TOO_LARGE'; message = 'Request is too large'; }
    if (status === 500) log.error({ requestId: res.locals.requestId, err: error }, 'unhandled error');
    res.status(status).json({ success: false, error: { code, message, details }, meta: { requestId: res.locals.requestId } });
  });
  return app;
}
