# BiasharaOne PostgreSQL Completion Roadmap

## Current verified position

PostgreSQL 18.7 is an opt-in implementation. Normal API startup remains MongoDB-backed. No production data was migrated, PostgreSQL 9.5 was not accessed, and no deployment was performed.

Migrations `0001`–`0017` and the PostgreSQL 18.7 restricted-role test setup cover the current database foundation. Opt-in repositories now include catalogue, parties, purchasing, linked receiving, supplier returns, unit conversions, inventory controls, counts, POS/financial workflows, branch transfers, supplier settlement/reversals and controlled over-receipt approvals. The latest run passed 20 PostgreSQL tests and 64 combined serial API/MongoDB/PostgreSQL tests; workspace typecheck and production build passed.

This is not a PostgreSQL cutover-readiness declaration. MongoDB remains the only normal runtime. Desktop workflows now call the relevant PostgreSQL contracts, but browser acceptance and UI-to-PostgreSQL exercising await a separate runtime-composition stage. The request-scoped repository construction, identity lifecycle, Local/Cloud bootstrap, production role provisioning and recovery/cutover gates remain.

## Completed in the current purchasing/inventory stage

- Supplier/party create, retrieve, update, list, status, contact fields, audit, and branch payable-balance reads.
- Purchase-order creation, draft updates, approval, cancellation before receiving, state checks, and line/item quantity and cost snapshots.
- Standalone and purchase-order-linked receiving with partial/multiple deliveries, accepted and rejected quantities, delivery references and notes, idempotency, stock movements, and transactional payable/audit updates.
- Supplier returns linked to original receiving, with remaining returnable quantity checks, stock deduction, movement history, and append-only payable entries.
- Supplier-return approval, partial/full credit or refund settlement, settlement history, and compensating reversals; returned stock is not automatically considered financially settled.
- Supplier payable partial/full settlement, account statements, balance limits, idempotency, concurrent serialization and append-only reversal history.
- Supplier list pagination/search, purchase history, supplier-product relationships, and branch-scoped account/settlement history APIs.
- Branch transfer request draft, submission, approval, dispatch, in-transit tracking, partial receipt/rejection, cancellation before dispatch and auditable stock reconciliation.
- Purchase-order expected delivery, discount/tax snapshots, and reasoned per-product over-receipt approvals guarded by repository validation and a database trigger.
- Desktop transfer, supplier settlement/return, supplier history/product-link and over-receipt controls are wired through the isolated main-process API bridge. They report unavailable workflows explicitly when the normal MongoDB repository does not implement a PostgreSQL-only route.
- Per-product purchase-unit conversion factors, conversion snapshots on documents, and validation at the existing maximum of three fractional quantity places.
- Inventory counts with `open → submitted → approved → reconciled`, pre-post cancellation, and traceable posted reversal.
- Weighted-average inventory unit cost in PostgreSQL `NUMERIC(20,6)` minor units per base unit. Unknown prior stock valuation remains unknown rather than being fabricated.
- Cash POS checkout, sale numbering, shift reconciliation, sale/payment/receipt snapshots, stock deduction and movement, duplicate-safe submissions, and transaction rollback are implemented in `PostgresSalesRepository`.
- Held bills transition `held → cancelled` or `held → completed`; they do not reserve stock. Cash refunds lock original sales, enforce cumulative return quantities, restore stock, update register cash, and append audit/refund records.
- Migrations `0011`–`0012` backfill sale numbers and immutable receipt snapshots and add held-sale request fingerprints. Runtime grants deny delete of sales and held bills and deny payment/refund mutation/deletion.
- Migration `0013` provides split and partial allocations, fixed/percentage line and sale discounts, tax classes, simulated HMAC-verified provider callbacks, duplicate callback protection, payment reversals, customer credit limits and repayments, cash variance records, and financial summary foundations. Provider callbacks are simulated rather than live.
- Migrations `0014`–`0017` add transfer lifecycle/in-transit stock, supplier settlement structures, workflow integrity constraints, append-only reversal records and approved over-receipt allowances.
- POS money remains integer minor units with BigInt intermediate arithmetic. No live KRA eTIMS or M-Pesa/card credentials are claimed or configured.

## Remaining work, in recommended order

1. **Live provider completion:** verify official M-Pesa/card providers and callback signatures, configure server-side secrets, reconcile unmatched/delayed transactions, and add provider-specific timeout/cancellation policies. Keep provider submissions pending until confirmed.
2. **UI acceptance:** exercise desktop lifecycle/financial flows against a request-scoped PostgreSQL application composition; verify errors, status visibility, branch selection and retries in the rendered application.
3. **Reporting and reconciliation:** build daily/branch/cashier/payment/discount/tax reports only from immutable transaction snapshots and verified payment events; include customer balances, cash reconciliation, and provider reconciliation.
4. **Identity and runtime:** complete trusted PostgreSQL identity/runtime assembly, then implement the explicitly approved server-only startup composition from [POSTGRESQL_APPLICATION_COMPOSITION_PLAN.md](./POSTGRESQL_APPLICATION_COMPOSITION_PLAN.md). Keep MongoDB as default until the separate switch is approved; do not dual-write or silently fall back.
5. **Migration readiness:** produce a lossless MongoDB mapping and reconciliation process, validate production role provisioning through an approved non-production path, complete independent encrypted backup/restore drills, and document operational recovery evidence.
6. **Cutover gate:** only after coverage, security, data reconciliation, restore, and Local/Cloud acceptance gates are approved should a separate task address production migration or runtime cutover.

## Explicit non-goals for this stage

- Switching normal server startup to PostgreSQL.
- Removing MongoDB or performing uncontrolled dual writes.
- Migrating production data, modifying PostgreSQL 9.5, or deploying.
- Claiming all purchasing, inventory, or platform workflows are complete.

## Verification commands and actual results

- PowerShell `$env:POSTGRES_INTEGRATION_TESTS='1'; npm run test:postgres -w @biasharaone/api -- --maxWorkers=1` — **20 passed** against PostgreSQL 18.7 using the restricted application role.
- PowerShell `$env:POSTGRES_INTEGRATION_TESTS='1'; $env:MONGODB_INTEGRATION_TESTS='1'; npm run test -w @biasharaone/api -- --no-file-parallelism --maxWorkers=1` — **64 passed across 6 files**.
- `npm run typecheck` — **passed** for API and desktop.
- `npm run build` — **passed** for API and desktop.
> **2026-12-18 reconciliation:** PostgreSQL 18.7 is the active runtime in `apps/api/src/server.ts`. The sections below retain historical migration-era MongoDB references and are not a description of the current normal runtime. Reconcile implementation claims against source, tests and PostgreSQL cutover evidence.
