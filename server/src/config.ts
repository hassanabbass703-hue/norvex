import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  MIGRATION_DATABASE_URL: z.string().optional(),
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SESSION_HOURS: z.coerce.number().positive().default(12),
  LOGIN_LIMIT: z.coerce.number().int().positive().default(20),
  LOG_LEVEL: z.string().default('info'),
  ALLOW_REGISTRATION: z.enum(['true', 'false']).default('true'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  process.exit(1);
}
export const config = parsed.data;
