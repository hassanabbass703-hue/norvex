import pg from 'pg';
import { config } from './config.js';

// DATE columns stay as 'YYYY-MM-DD' strings so no timezone can shift them.
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 20 });

export class Db {
  constructor(private readonly client: pg.PoolClient) {}
  async many<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.client.query(sql, params)).rows as T[];
  }
  async maybe<T = any>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.many<T>(sql, params))[0];
  }
  async one<T = any>(sql: string, params: unknown[] = []): Promise<T> {
    const row = await this.maybe<T>(sql, params);
    if (!row) throw new Error('Expected a row');
    return row;
  }
  async run(sql: string, params: unknown[] = []): Promise<number> {
    return (await this.client.query(sql, params)).rowCount ?? 0;
  }
  setOrg(orgId: string): Promise<number> {
    return this.run("SELECT set_config('app.org', $1, true)", [orgId]);
  }
}

export async function tx<T>(work: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(new Db(client));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
