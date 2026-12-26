# NOVEX ERP: Architecture, design and plan (Phase 0)

## 1. Audit of the starting point
No existing NOVEX code. Available: Node 22, PostgreSQL 16, Redis 7, Chromium. Docker CLI exists but no daemon.
Prisma engine downloads are blocked by the build environment's network policy.

## 2. Contradictions and how they are resolved
| Conflict | Resolution |
|---|---|
| "Do not start coding yet" vs "build the product" | This document first, then implementation in the same pass. |
| "Single HTML file" vs "never put the app in one HTML file" | Source is modular. A build step bundles it into `novex.html`. The API server serves it. |
| Single HTML file vs real backend and database | `novex.html` is only the UI. It needs the server and PostgreSQL. Opened from disk it says so and does nothing else. |
| Prisma required vs engines unreachable | `pg` with hand-written SQL migrations. Gives constraints, triggers and row-level security directly. |
| 14 modules plus the phase prompts | Order of the five requested prompts: Foundation, Operations, Accounting, Audit. Everything else is listed as NOT BUILT in REQUIREMENTS.md. |
| Spec lists a table per document type | One `trade_docs` + `trade_lines` pair with a `kind` column: one locking and fulfilment model for eight document types. |
| "Secure refresh tokens" vs browser app | Opaque server-side session in an HttpOnly cookie, sliding expiry, instantly revocable. No JWT. |

## 3. System
```mermaid
flowchart LR
  B[Browser: novex.html<br/>Vanilla JS + Chart.js] -->|REST /api/v1, cookie + CSRF| E[Express + TypeScript]
  E --> R[Route helper: auth, permission, Zod, one transaction]
  R --> S[Domain services: trade, stock, ledger]
  S --> P[(PostgreSQL 16<br/>RLS, triggers, constraints)]
```
Modular monolith. Every API request runs in exactly one database transaction, so a business operation,
its stock movements, its journal and its audit record commit or roll back together.

Frontend: shell, hash router, API client, shared table/form/modal components, config-driven pages, CSS design tokens.
Backend: `routes/` (validation and orchestration), `ledger.ts` and `stock.ts` (domain rules), `db.ts`, `http.ts`.

## 4. Module dependencies
```mermaid
flowchart TD
  Admin[Identity, companies, RBAC, audit] --> Master[Customers, suppliers, products, warehouses]
  Admin --> Ledger[Chart of accounts, periods, journals]
  Master --> Sales
  Master --> Purchasing
  Master --> Stock[Inventory]
  Sales --> Stock
  Purchasing --> Stock
  Sales --> Ledger
  Purchasing --> Ledger
  Stock --> Ledger
  Ledger --> Reports[Statements, ageing, dashboard]
```

## 5. Authentication and authorization
```mermaid
sequenceDiagram
  participant U as Browser
  participant A as API
  participant D as DB
  U->>A: POST /auth/login
  A->>D: verify Argon2id, lockout counter
  A->>D: store SHA-256(session token)
  A-->>U: HttpOnly SameSite=Strict cookie + CSRF token
  U->>A: request + X-CSRF-Token + X-Company-Id
  A->>D: session, permissions, company membership
  A->>D: BEGIN; set app.org; work; COMMIT
```
Permissions are `area.action` strings. Roles group them. A user cannot grant a permission they do not hold.
Segregation of duties: the creator of a purchase request, purchase order, expense, manual journal,
stock adjustment or over-limit discount cannot approve it.

## 6. Security design
- Tenant isolation: row-level security on every business table (the app role cannot bypass it), company filter in every query, composite foreign keys so a document cannot reference another company's record.
- CSRF token on every write, strict cookie, CSP with script hash, no `innerHTML` with unescaped data, parameterised SQL only.
- Login rate limit and account lockout. Audit log is append-only (trigger).
- Idempotency keys on every write so a repeated click cannot post twice.

## 7. Workflows
```mermaid
flowchart LR
  Q[Quotation] --> SO[Sales order, reserves stock] --> DN[Delivery: Dr COGS / Cr Inventory] --> IV[Invoice: Dr AR / Cr Revenue, Cr Tax] --> RC[Receipt: Dr Bank / Cr AR]
```
```mermaid
flowchart LR
  PR[Request] -->|second user approves| PO[Purchase order] -->|second user approves| GR[Goods receipt: Dr Inventory / Cr GRNI] --> BL[Bill: Dr GRNI, Dr Input tax / Cr AP] --> PM[Payment: Dr AP / Cr Bank]
```

## 8. Accounting and inventory invariants
1. Every journal balances (deferred database trigger).
2. Posted journals cannot be edited or deleted; correct by reversal.
3. One source document posts once (unique constraint).
4. Closed periods reject postings.
5. GL receivables = open invoices. GL payables = open bills plus approved unpaid expenses (separate account). GL inventory = sum of product stock values.
6. Stock cannot go negative; reserved cannot exceed on hand.
7. Costing: company-wide weighted average, stored as quantity and value so the ledger matches to the cent.

## 9. Database ERD
Generated from the live schema: see `ERD.md`.

## 10. API
`/api/v1/`, success `{success,data,meta:{requestId}}`, error `{success:false,error:{code,message,details}}`.
OpenAPI is generated from the route registry: `openapi.json`.

## 11. Deployment
```mermaid
flowchart LR
  Internet -->|HTTPS| N[Nginx] --> App[Node container] --> PG[(PostgreSQL)]
```
Redis, BullMQ and S3 storage belong to phases that are not built yet, so they are not deployed.

## 12. Plan and test strategy
| Stage | Gate |
|---|---|
| Foundation | login, RBAC, tenant isolation tests pass |
| Operations | sales and purchasing journeys pass |
| Accounting | invariants checked after every journey |
| Audit | browser, API, security, concurrency, load, accessibility, backup/restore |

## 13. Technical risks
| Risk | Mitigation |
|---|---|
| Concurrent stock issue | `SELECT ... FOR UPDATE` on product, database check constraints |
| Duplicate posting | idempotency keys, status guards, unique source constraint |
| Rounding drift on partial receipt/bill | cumulative rounding per order line |
| Tenant leak | RLS plus explicit cross-tenant tests |
| Tax and payroll law differs by country | rates are configuration; no compliance claim |
| Single currency per company | documented limitation; multi-currency needs FX gain/loss design |
| Scale of full specification | explicit requirement checklist with honest status |
