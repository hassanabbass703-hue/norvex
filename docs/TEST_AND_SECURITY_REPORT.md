# Test, security and performance report

## Verdict
Suitable for evaluation, learning, demonstration and continued development. **Not ready to run a real company's books**
without an accountant's review of the posting rules, an independent security review, and the items below.

## Results (Node 22, PostgreSQL 16, Chromium)
| Suite | Total | Passed | Failed | Skipped |
|---|---|---|---|---|
| API, accounting, security, concurrency (Vitest) | 33 | 33 | 0 | 0 |
| Browser (Playwright) | 3 | 3 | 0 | 0 |

ESLint: clean. Strict TypeScript: clean. `npm audit`: 0 known vulnerabilities at build time.
Code coverage was not measured. There are few isolated unit tests; most rules are tested through the API.

## What the tests prove
- Purchasing and sales journeys, partial quantities, returns, expenses, journals, period close, transfers, adjustments.
- After the journeys, the ledger balances and receivables, payables, accruals, inventory and GRNI equal their source records.
- Parallel requests cannot oversell, double-deliver, overpay or create duplicates.
- Another organization cannot read or change records; the database role cannot see rows without a tenant.
- Role limits, privilege escalation, CSRF, lockout, stored XSS text, SQL text, invalid input, raw-SQL tampering with posted journals.

## Defects found during testing
| Defect | Cause | Fix | Retest |
|---|---|---|---|
| Sign-in returned 500 | one SQL parameter used as two types | separate parameter | pass |
| Dashboard overflowed on phones | grid columns could not shrink | `minmax(0,1fr)` | pass |
| Mobile check failed intermittently | measured before the chart redrew | test waits for layout | 3 clean runs |
| Search palette stayed open after navigating | dialogs not closed on route change | close on route change | pass |
| Palette could run a stale command on Enter | commands waited for the server search | filter commands at once | 3 clean runs |
| Search button label did not match its visible text | hand-written aria-label | label includes the visible text | pass |

## Endpoint coverage (2026-12-27)
All 107 operations in `openapi.json` returned a success response at least once in the API tests (33 tests); no 5xx was seen.
This shows each one works on its main path, not that every invalid input or edge case was tried.

## Load test (re-run 2026-12-27; 10,000 customers, 5,000 products, 10 connections, 8 s each, same machine)
| Request | p50 | p97.5 | req/s | errors |
|---|---|---|---|---|
| customer list | 62 ms | 128 ms | 148 | 0 |
| product search | 63 ms | 131 ms | 141 | 0 |
| dashboard | 46 ms | 85 ms | 207 | 0 |

The dashboard figure is with an **empty ledger**, so it says nothing about a busy company. Write throughput was not load tested.

## Backup and restore (re-run 2026-12-27)
`backup.sh` then `restore.sh` into an empty database: counts of documents, journal lines, audit entries and security policies matched,
restored debits minus credits = 0.00, and the server started on the restored copy, accepted a login and passed its integrity checks.

## Known security and functional limits
- No MFA, no self-service password reset.
- Every user of an organization can switch to any of its companies; no branch-level restriction.
- `users`, `sessions` and `organizations` are read before a tenant is known, so row-level security does not fully cover them.
- Organization self-registration is open unless `ALLOW_REGISTRATION=false`.
- Login rate limit is held in memory (single server).
- Idempotency keys and audit logs are never pruned.
- One currency per company. Stock adjustment journals are dated with the server's UTC date.
- Bank reconciliation shows the latest 500 lines.
- Docker, Nginx and CI files have not been executed.
