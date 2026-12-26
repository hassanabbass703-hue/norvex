import type { Db } from './db.js';
import { SYSTEM_ACCOUNTS } from './ledger.js';

export async function seedCompany(db: Db, name: string, currency: string): Promise<string> {
  const c = await db.one('INSERT INTO companies (name, currency) VALUES ($1,$2) RETURNING id', [name, currency]);
  const b = await db.one("INSERT INTO branches (company_id, name) VALUES ($1,'Head Office') RETURNING id", [c.id]);
  await db.run("INSERT INTO warehouses (company_id, branch_id, name) VALUES ($1,$2,'Main Warehouse')", [c.id, b.id]);
  for (const [code, accountName, type, key, isCash] of SYSTEM_ACCOUNTS) {
    await db.run('INSERT INTO accounts (company_id, code, name, type, system_key, is_cash) VALUES ($1,$2,$3,$4,$5,$6)',
      [c.id, code, accountName, type, key, isCash]);
  }
  return c.id;
}
