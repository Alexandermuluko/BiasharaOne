# BiasharaOne Database Integrity Review

## Current invariants to preserve

| Area | Required invariant |
| --- | --- |
| Identity | Email is normalized to lowercase; password hashes use scrypt; only SHA-256 session-token hashes are persisted; sessions expire; inactive or invalidly scoped users cannot authenticate. |
| Tenant scope | Each business record belongs to a business. Branch operations must use a branch belonging to that business and authorized for the actor. |
| Catalogue | Product IDs are stable; SKU uniqueness is business-scoped; product images are separate and unique per business/product. |
| Stock | On-hand never becomes negative. Every stock mutation and corresponding movement/source document commit atomically. Balance is reconcilable to movement history. |
| Idempotency | A retry with the same tenant/branch key and identical fingerprint replays the original result. Reusing the key for a different request conflicts. |
| Receiving | Supplier document identity is unique per branch/supplier; purchase-order receipt quantities and totals remain bounded by the approved order. |
| Supplier returns | A return links to its original receiving; cumulative returns do not exceed received quantity; returned units cannot exceed branch stock. |
| Transfers | Source stock is deducted at dispatch. Accepted quantities increase destination stock; rejected quantities return to source. Cumulative receipts cannot exceed dispatched quantities. |
| Sales | Cash checkout requires an open register; sale, payment, stock movements/balances, register totals, and held-sale completion commit together. |
| Refunds | Cash refund requires the original completed cash payment and an open register with sufficient cash; cumulative returned quantity/amount cannot exceed the sale. |
| Tax | Tax setup is optional. When unset, current prices are final and the sale tax snapshot is null; configured policy is snapshotted for each sale. |
| History | Product/customer/supplier names and document details already recorded on historical events remain snapshots and are not rewritten when master data changes. |

## Source-backed integrity risks

1. **MongoDB has no foreign keys.** Business, branch, user, product, party, and source-document links depend on application checks and tenant-scoped queries. A migration must add composite business-scoped foreign keys without accidentally making valid historical records unimportable.
2. **Balances can drift from movements.** `inventory_balances` is a mutable projection. Import validation must compare it to source movements and report discrepancies before accepting a migrated state.
3. **Nested line arrays require careful decomposition.** Purchase orders, receivings, returns, transfers/receipts, sales, refunds, and held sales contain line snapshots. Preserve line order, snapshots, source IDs, and returned/received quantities.
4. **Read-then-write checks can race without locking.** Supplier-return cumulative quantity and transfer receipt limits require row locks or atomic conditional updates in PostgreSQL.
5. **Uniqueness is behavioral, not just cosmetic.** Idempotency keys, fingerprints, supplier document numbers, SKU, sale submission keys, and one-open-shift-per-branch constraints prevent duplicates and double stock/cash effects.
6. **Branch access is embedded in Mongo user documents.** PostgreSQL should normalize branch assignments and verify that authorization remains equivalent for every role. RLS business scope does not replace API role/branch checks.
7. **No verified backup/restore path exists in this checkout.** Do not perform a production migration or destructively transform Mongo data until an encrypted backup has been restored in an isolated environment and reconciled.
8. **Current evidence has environment gaps.** All 12 Mongo integration tests are opt-in and were skipped in the baseline. No supported PostgreSQL server was used for initial validation; the available end-of-life PostgreSQL 9.5 service was left untouched.

## Required migration rehearsal checks

- Confirm source/target row and document counts by business and branch, including nested line counts.
- Preserve every source ID and verify all foreign-key references resolve within the same business.
- Compare stock balance projections with movements and separately reconcile purchase receiving, supplier returns, transfers, sales, and refunds.
- Compare sale, payment, refund, register cash, tax snapshots, and held-sale lifecycle totals without rounding away minor-unit differences.
- Verify SKU, document, sale-submission, and idempotency uniqueness before importing and after import.
- Exercise interruption/restart and repeated import in a disposable target; repeat must not duplicate financial or inventory effects.
- Run auth, tenant-isolation, branch authorization, role permission, checkout, receiving, returns, transfer partial/rejection, and refund tests on PostgreSQL.
- Perform a backup and restore to a separate database, then repeat the same reconciliation checks. A backup is not accepted until restore has succeeded.

No production data has been read or changed as part of this review.
> **2026-12-18 reconciliation:** This historical review must not be read as evidence that MongoDB is the active runtime. PostgreSQL-only status is recorded in `POSTGRESQL_ONLY_MIGRATION_STATUS.md`; current runtime, migration and security claims require the latest source and test evidence.
