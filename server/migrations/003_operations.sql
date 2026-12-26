CREATE TABLE sequences (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  prefix text NOT NULL,
  last_value int NOT NULL,
  PRIMARY KEY (company_id, prefix)
);

CREATE TABLE partners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  kind text NOT NULL CHECK (kind IN ('customer','supplier')),
  name text NOT NULL,
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  credit_limit numeric(18,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  payment_days int NOT NULL DEFAULT 30 CHECK (payment_days BETWEEN 0 AND 365),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, kind, name),
  UNIQUE (company_id, id)
);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  sku text NOT NULL,
  name text NOT NULL,
  barcode text NOT NULL DEFAULT '',
  unit text NOT NULL DEFAULT 'unit',
  is_stock boolean NOT NULL DEFAULT true,
  sale_price numeric(18,2) NOT NULL DEFAULT 0 CHECK (sale_price >= 0),
  purchase_price numeric(18,2) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  tax_rate numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND 100),
  reorder_point numeric(18,4) NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  stock_qty numeric(18,4) NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  stock_value numeric(18,2) NOT NULL DEFAULT 0 CHECK (stock_value >= 0),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, sku),
  UNIQUE (company_id, id)
);

CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  branch_id uuid NOT NULL,
  name text NOT NULL,
  UNIQUE (company_id, name),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, branch_id) REFERENCES branches (company_id, id)
);

CREATE TABLE inventory_balances (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL,
  product_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  on_hand numeric(18,4) NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved numeric(18,4) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  CHECK (reserved <= on_hand),
  PRIMARY KEY (product_id, warehouse_id),
  FOREIGN KEY (company_id, product_id) REFERENCES products (company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES warehouses (company_id, id)
);

CREATE TABLE inventory_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL,
  product_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  qty numeric(18,4) NOT NULL CHECK (qty <> 0),
  value numeric(18,2) NOT NULL,
  reason text NOT NULL,
  source_id uuid NOT NULL,
  created_by uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, product_id) REFERENCES products (company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES warehouses (company_id, id)
);
CREATE INDEX movements_product ON inventory_movements (company_id, product_id, at);
CREATE TRIGGER movements_immutable BEFORE UPDATE OR DELETE ON inventory_movements FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE trade_docs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  kind text NOT NULL CHECK (kind IN ('quotation','sales_order','delivery','invoice','credit_note',
                                     'purchase_request','purchase_order','goods_receipt','bill','debit_note')),
  number text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','pending','approved','rejected','converted','open','partial','done','paid','cancelled','posted')),
  partner_id uuid,
  warehouse_id uuid,
  source_id uuid,
  doc_date date NOT NULL,
  due_date date,
  notes text NOT NULL DEFAULT '',
  subtotal numeric(18,2) NOT NULL DEFAULT 0,
  tax numeric(18,2) NOT NULL DEFAULT 0,
  total numeric(18,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  settled numeric(18,2) NOT NULL DEFAULT 0 CHECK (settled >= 0),
  CHECK (settled <= total),
  created_by uuid NOT NULL,
  approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, partner_id) REFERENCES partners (company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES warehouses (company_id, id),
  FOREIGN KEY (company_id, source_id) REFERENCES trade_docs (company_id, id)
);
CREATE INDEX trade_list ON trade_docs (company_id, kind, created_at DESC);
CREATE INDEX trade_source ON trade_docs (source_id);
CREATE UNIQUE INDEX one_order_per_quote ON trade_docs (source_id) WHERE kind = 'sales_order' AND status <> 'cancelled';
CREATE UNIQUE INDEX one_po_per_request ON trade_docs (source_id) WHERE kind = 'purchase_order' AND status NOT IN ('cancelled','rejected');

CREATE TABLE trade_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL,
  doc_id uuid NOT NULL,
  product_id uuid NOT NULL,
  source_line_id uuid REFERENCES trade_lines,
  qty numeric(18,4) NOT NULL CHECK (qty > 0),
  price numeric(18,2) NOT NULL CHECK (price >= 0),
  discount numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount BETWEEN 0 AND 100),
  tax_rate numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND 100),
  net numeric(18,2) NOT NULL,
  tax numeric(18,2) NOT NULL,
  fulfilled numeric(18,4) NOT NULL DEFAULT 0,  -- delivered (sales) or received (purchase)
  billed numeric(18,4) NOT NULL DEFAULT 0,     -- invoiced / billed
  returned numeric(18,4) NOT NULL DEFAULT 0,
  cost numeric(18,2) NOT NULL DEFAULT 0,       -- cost of goods (delivery lines)
  CHECK (fulfilled BETWEEN 0 AND qty),
  CHECK (billed BETWEEN 0 AND qty),
  CHECK (returned BETWEEN 0 AND qty),
  FOREIGN KEY (company_id, doc_id) REFERENCES trade_docs (company_id, id),
  FOREIGN KEY (company_id, product_id) REFERENCES products (company_id, id)
);
CREATE INDEX trade_lines_doc ON trade_lines (doc_id);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  number text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('in','out')),
  partner_id uuid NOT NULL,
  account_id uuid NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  pay_date date NOT NULL,
  reference text NOT NULL DEFAULT '',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, partner_id) REFERENCES partners (company_id, id),
  FOREIGN KEY (company_id, account_id) REFERENCES accounts (company_id, id)
);
CREATE TABLE payment_allocations (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  doc_id uuid NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (payment_id, doc_id),
  FOREIGN KEY (company_id, payment_id) REFERENCES payments (company_id, id),
  FOREIGN KEY (company_id, doc_id) REFERENCES trade_docs (company_id, id)
);

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  number text NOT NULL,
  account_id uuid NOT NULL,
  description text NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  expense_date date NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','paid')),
  reject_reason text NOT NULL DEFAULT '',
  created_by uuid NOT NULL,
  approved_by uuid,
  UNIQUE (company_id, number),
  FOREIGN KEY (company_id, account_id) REFERENCES accounts (company_id, id)
);

CREATE TABLE stock_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('app.org', true), '')::uuid,
  company_id uuid NOT NULL REFERENCES companies,
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('transfer','adjustment')),
  product_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  to_warehouse_id uuid,
  qty numeric(18,4) NOT NULL CHECK (qty <> 0),
  unit_cost numeric(18,2) CHECK (unit_cost >= 0),
  value numeric(18,2),
  reason text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','approved','rejected','dispatched','received')),
  created_by uuid NOT NULL,
  approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  CHECK (kind <> 'transfer' OR (to_warehouse_id IS NOT NULL AND to_warehouse_id <> warehouse_id AND qty > 0)),
  FOREIGN KEY (company_id, product_id) REFERENCES products (company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES warehouses (company_id, id),
  FOREIGN KEY (company_id, to_warehouse_id) REFERENCES warehouses (company_id, id)
);

-- Row level security on every tenant table. The runtime role is not the owner, so it cannot bypass this.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['companies','branches','roles','user_roles','audit_logs','idempotency_keys','accounts',
    'accounting_periods','journal_entries','journal_lines','bank_matches','sequences','partners','products','warehouses',
    'inventory_balances','inventory_movements','trade_docs','trade_lines','payments','payment_allocations','expenses','stock_requests']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (org_id = nullif(current_setting(''app.org'', true), '''')::uuid) WITH CHECK (org_id = nullif(current_setting(''app.org'', true), '''')::uuid)', t);
  END LOOP;
END $$;
-- users/organizations must be readable before login; once a tenant is set they are scoped to it.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON users USING (coalesce(current_setting('app.org', true), '') = '' OR org_id = nullif(current_setting('app.org', true), '')::uuid);
