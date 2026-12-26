import { pool, tx } from './db.js';
import { register, registerSchema } from './routes/auth.js';

// Demo data lives in its own organization, clearly labelled, and is never loaded by the application itself.
const password = process.env.SEED_PASSWORD;
if (!password || password.length < 10) throw new Error('Set SEED_PASSWORD (10+ characters). No default password is shipped.');

await tx(async (db) => {
  const input = registerSchema.parse({ organization: 'DEMO Trading (sample data)', company: 'DEMO Company', currency: 'PKR', name: 'Demo Owner', email: 'owner@demo.example', password });
  const { companyId } = await register(db, input);
  await db.run(`INSERT INTO partners (company_id, kind, name, email, credit_limit) VALUES
    ($1,'customer','DEMO Customer One','one@demo.example',500000), ($1,'customer','DEMO Customer Two','two@demo.example',0), ($1,'supplier','DEMO Supplier','supply@demo.example',0)`, [companyId]);
  await db.run(`INSERT INTO products (company_id, sku, name, sale_price, purchase_price, tax_rate, reorder_point, is_stock) VALUES
    ($1,'DEMO-001','Sample widget',1500,1000,0,10,true), ($1,'DEMO-002','Sample gadget',4200,3000,0,5,true), ($1,'DEMO-SVC','Sample installation',2500,0,0,0,false)`, [companyId]);
});
console.log('Demo organization created. Sign in as owner@demo.example with SEED_PASSWORD.');
await pool.end();
