# Database ERD

Generated from the migrated database.

```mermaid
erDiagram
  users ||--o{ user_preferences : "user_id"
  user_preferences {
    uuid user_id
    uuid org_id
    jsonb data
    timestamptz updated_at
  }
  companies ||--o{ accounting_periods : "company_id"
  companies ||--o{ accounts : "company_id"
  organizations ||--o{ audit_logs : "org_id"
  companies ||--o{ bank_matches : "company_id"
  journal_lines ||--o{ bank_matches : "journal_line_id"
  companies ||--o{ branches : "company_id"
  organizations ||--o{ branches : "org_id"
  organizations ||--o{ companies : "org_id"
  accounts ||--o{ expenses : "account_id"
  companies ||--o{ expenses : "company_id"
  products ||--o{ inventory_balances : "product_id"
  warehouses ||--o{ inventory_balances : "warehouse_id"
  products ||--o{ inventory_movements : "product_id"
  warehouses ||--o{ inventory_movements : "warehouse_id"
  companies ||--o{ journal_entries : "company_id"
  journal_entries ||--o{ journal_entries : "reverses_id"
  accounts ||--o{ journal_lines : "account_id"
  journal_entries ||--o{ journal_lines : "entry_id"
  companies ||--o{ partners : "company_id"
  payments ||--o{ payment_allocations : "payment_id"
  trade_docs ||--o{ payment_allocations : "doc_id"
  accounts ||--o{ payments : "account_id"
  companies ||--o{ payments : "company_id"
  partners ||--o{ payments : "partner_id"
  companies ||--o{ products : "company_id"
  organizations ||--o{ roles : "org_id"
  companies ||--o{ sequences : "company_id"
  users ||--o{ sessions : "user_id"
  companies ||--o{ stock_requests : "company_id"
  products ||--o{ stock_requests : "product_id"
  warehouses ||--o{ stock_requests : "to_warehouse_id"
  warehouses ||--o{ stock_requests : "warehouse_id"
  companies ||--o{ trade_docs : "company_id"
  partners ||--o{ trade_docs : "partner_id"
  trade_docs ||--o{ trade_docs : "source_id"
  warehouses ||--o{ trade_docs : "warehouse_id"
  products ||--o{ trade_lines : "product_id"
  trade_docs ||--o{ trade_lines : "doc_id"
  trade_lines ||--o{ trade_lines : "source_line_id"
  roles ||--o{ user_roles : "role_id"
  users ||--o{ user_roles : "user_id"
  organizations ||--o{ users : "org_id"
  branches ||--o{ warehouses : "branch_id"
  companies ||--o{ warehouses : "company_id"
  accounting_periods {
    uuid org_id
    uuid company_id
    date month
    bool closed
  }
  accounts {
    uuid id
    uuid org_id
    uuid company_id
    text code
    text name
    text type
    text system_key
    bool is_cash
  }
  audit_logs {
    int8 id
    uuid org_id
    uuid company_id
    uuid user_id
    text action
    text entity
    text entity_id
    jsonb details
    timestamptz at
  }
  bank_matches {
    uuid org_id
    uuid company_id
    uuid journal_line_id
    text statement_ref
    uuid matched_by
    timestamptz matched_at
  }
  branches {
    uuid id
    uuid org_id
    uuid company_id
    text name
  }
  companies {
    uuid id
    uuid org_id
    text name
    bpchar currency
    numeric discount_limit
    timestamptz created_at
  }
  expenses {
    uuid id
    uuid org_id
    uuid company_id
    text number
    uuid account_id
    text description
    numeric amount
    date expense_date
    text status
    text reject_reason
    uuid created_by
    uuid approved_by
  }
  idempotency_keys {
    uuid org_id
    uuid user_id
    text key
    text request_hash
    jsonb response
    timestamptz created_at
  }
  inventory_balances {
    uuid org_id
    uuid company_id
    uuid product_id
    uuid warehouse_id
    numeric on_hand
    numeric reserved
  }
  inventory_movements {
    int8 id
    uuid org_id
    uuid company_id
    uuid product_id
    uuid warehouse_id
    numeric qty
    numeric value
    text reason
    uuid source_id
    uuid created_by
    timestamptz at
  }
  journal_entries {
    uuid id
    uuid org_id
    uuid company_id
    text number
    date entry_date
    text memo
    text status
    text source_type
    uuid source_id
    uuid reverses_id
    uuid created_by
    uuid posted_by
    timestamptz created_at
  }
  journal_lines {
    uuid id
    uuid org_id
    uuid company_id
    uuid entry_id
    uuid account_id
    numeric debit
    numeric credit
  }
  organizations {
    uuid id
    text name
    timestamptz created_at
  }
  partners {
    uuid id
    uuid org_id
    uuid company_id
    text kind
    text name
    text email
    text phone
    text address
    numeric credit_limit
    int4 payment_days
    bool active
  }
  payment_allocations {
    uuid org_id
    uuid company_id
    uuid payment_id
    uuid doc_id
    numeric amount
  }
  payments {
    uuid id
    uuid org_id
    uuid company_id
    text number
    text direction
    uuid partner_id
    uuid account_id
    numeric amount
    date pay_date
    text reference
    uuid created_by
    timestamptz created_at
  }
  products {
    uuid id
    uuid org_id
    uuid company_id
    text sku
    text name
    text barcode
    text unit
    bool is_stock
    numeric sale_price
    numeric purchase_price
    numeric tax_rate
    numeric reorder_point
    numeric stock_qty
    numeric stock_value
    bool active
  }
  roles {
    uuid id
    uuid org_id
    text name
    text_array permissions
  }
  sequences {
    uuid org_id
    uuid company_id
    text prefix
    int4 last_value
  }
  sessions {
    text token_hash
    uuid user_id
    text csrf
    timestamptz expires_at
    timestamptz created_at
  }
  stock_requests {
    uuid id
    uuid org_id
    uuid company_id
    text number
    text kind
    uuid product_id
    uuid warehouse_id
    uuid to_warehouse_id
    numeric qty
    numeric unit_cost
    numeric value
    text reason
    text status
    uuid created_by
    uuid approved_by
    timestamptz created_at
  }
  trade_docs {
    uuid id
    uuid org_id
    uuid company_id
    text kind
    text number
    text status
    uuid partner_id
    uuid warehouse_id
    uuid source_id
    date doc_date
    date due_date
    text notes
    numeric subtotal
    numeric tax
    numeric total
    numeric settled
    uuid created_by
    uuid approved_by
    timestamptz created_at
  }
  trade_lines {
    uuid id
    uuid org_id
    uuid company_id
    uuid doc_id
    uuid product_id
    uuid source_line_id
    numeric qty
    numeric price
    numeric discount
    numeric tax_rate
    numeric net
    numeric tax
    numeric fulfilled
    numeric billed
    numeric returned
    numeric cost
  }
  user_roles {
    uuid org_id
    uuid user_id
    uuid role_id
  }
  users {
    uuid id
    uuid org_id
    text email
    text name
    text password_hash
    bool active
    int4 failed_logins
    timestamptz locked_until
    timestamptz created_at
  }
  warehouses {
    uuid id
    uuid org_id
    uuid company_id
    uuid branch_id
    text name
  }
```
