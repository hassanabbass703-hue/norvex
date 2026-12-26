// Fresh *_test database, then the built server.
import pg from 'pg';
import { migrate } from '../../dist/server/src/migrate.js';
const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
await c.connect();
if (!(await c.query('SELECT current_database() d')).rows[0].d.endsWith('_test')) throw new Error('E2E only runs against a *_test database');
await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
await c.end();
await migrate(process.env.MIGRATION_DATABASE_URL);
await import('../../dist/server/src/main.js');
