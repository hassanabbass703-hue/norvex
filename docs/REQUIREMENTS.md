# Requirement status
**Done** = built, persisted, permission-checked and exercised by tests. **Partial** = some items missing. **Not built** = nothing exists.

| Area | Status | Built | Missing |
|---|---|---|---|
| 01 Dashboard | Partial | revenue, expenses, gross/net profit, cash, AR, AP, open invoices, low stock, approvals, activity, trend, breakdown, date range, previous period, top customers and products, suggestions, saved layout (reorder, width, hide) | branch filter and performance, user-built widgets, export |
| 02 Finance | Partial | chart of accounts, journals, posting, manual reversal, invoices, bills, credit/debit notes, receipts, payments, expenses, cash/bank, manual reconciliation, month close, TB, P&L, balance sheet, cash flow, GL, ageing, statements | budgets, multi-currency and exchange rates, fiscal years, year-end close, tax master, refunds, advance payments, bank statement import |
| 03 Sales | Partial | quotation, discount approval, order, reservation, partial delivery, invoice, returns/credit, payments, credit limit | price lists, commissions, sales analytics |
| 04 CRM | Partial | customer directory, credit limit, balance, statement | leads, opportunities, pipeline, contacts, multiple addresses, activities, follow-ups, segments, tickets |
| 05 Inventory | Partial | products, SKU, barcode field, warehouses, receipts, issues, transfers, adjustments, reservations, reorder point, weighted-average costing, history | categories, variants, unit conversion, QR, bin locations, batch, serial, expiry, stock counts, optional negative stock |
| 06 Procurement | Partial | suppliers, requests, approvals, orders, partial receipts, bills, price variance, payments, returns, statements | supplier quotations, comparisons, analytics |
| 07 HR | Not built | | all |
| 08 Payroll | Not built | | all |
| 09 Projects | Not built | | all |
| 10 Documents | Not built | | all (no file uploads anywhere) |
| 11 Reporting | Partial | financial, ageing, statements, inventory valuation, CSV, print to PDF | sales/purchase/branch reports, saved views, custom columns, native PDF/Excel, scheduling |
| 12 Workflow engine | Not built | only fixed second-person approval on quotations, requests, orders, expenses, journals, adjustments | configurable levels, conditions, escalation, delegation |
| 13 Notifications | Not built | | all (only on-screen messages) |
| 14 Administration | Partial | organizations, companies, branches, users, custom roles, audit log, discount setting | per-company and per-branch user access, fiscal/currency/tax/numbering settings, integrations, API keys, backup status |

## Technology and quality
| Requirement | Status |
|---|---|
| Vanilla JS, HTML, CSS frontend | Done |
| Node, TypeScript, Express, PostgreSQL, Zod | Done |
| Prisma | **Replaced** by `pg` + SQL migrations (engine download blocked while building) |
| Redis, BullMQ, Socket.IO, S3 | Not used (belong to unbuilt features) |
| Lucide icons | Done |
| ESLint | Done. Prettier: not set up |
| OpenAPI | Done, generated from routes (request schemas; response schemas are generic) |
| Docker, Nginx, CI | Written, **not run** |
| Monitoring | structured logs and `/health` only |
| Dark/light, sidebar, Ctrl+K, search, quick create | Done |
| Tables | server pagination, sort, search, CSV, saved column choice. No advanced/saved filters or bulk actions |
| Breadcrumbs, loading skeletons, appearance studio | Done |
| Branch selector, notification centre | Not built |
| Urdu, RTL, locale settings | Not built |
| WCAG 2.2 AA | Partial: automated axe scan has no serious/critical findings; no manual or screen-reader audit |
| MFA, emailed password reset | Not built (an administrator can reset passwords) |
| Country tax/payroll compliance | Not claimed |

## Master prompt phases
0 Plan: done. 1 Foundation: done. 2 Core operations: done for the flows above. 3 Accounting: done for the flows above.
4 People and projects: not started. 5 Intelligence: partial. 6 Automation: not started. 7 Release engineering: partial.
