# BiasharaOne Database Implementation Audit

> **Historical note:** This file is retained as an implementation-era MongoDB source inventory, not as a description of the current application. The current PostgreSQL-only runtime status is recorded in [POSTGRESQL_ONLY_MIGRATION_STATUS.md](../../POSTGRESQL_ONLY_MIGRATION_STATUS.md).

## Scope and evidence

This audit covers the current BiasharaOne API under `apps/api/src`, its Mongo integration tests, and the BiasharaOne database-design and product-requirement documents. It describes the checked-out implementation, not the separate Posnic repository or a deployed production database.

The API currently connects directly to MongoDB in `apps/api/src/server.ts`, wires Mongo repositories, and ensures indexes before listening. `apps/api/src/config.ts` defaults to `mongodb://127.0.0.1:27017/?replicaSet=rs0` and database `biasharaone_local`. There is no PostgreSQL runtime/repository in the current API.

## Collection inventory

| MongoDB collection | Current use | Tenant / branch scope |
| --- | --- | --- |
| `users` | Business user profile, role, branch IDs, password hash, active status | Business ID; email is globally unique |
| `businesses` | Business name, KES currency, Nairobi timezone, status | Primary business record |
| `branches` | Branch name/code, business, Nairobi timezone, status | Business ID |
| `sessions` | SHA-256 token hash, user/business IDs, creation and expiration | User and business |
| `local_setup` | Singleton initial owner/business marker | Local installation |
| `products` | Product name, optional SKU, price in minor units, currency, active state | Business ID |
| `product_images` | Base64 image and content type, one image per product | Business ID and product ID |
| `parties` | Customer/supplier contact data, kind, active status | Business ID |
| `inventory_balances` | Current on-hand projection | Business, branch, product |
| `stock_movements` | Signed quantity, type/reason, actor, idempotency key, source, balance-after | Business and branch |
| `receivings` | Supplier/document snapshots, optional purchase order, currency, line snapshots, idempotency fingerprint | Business and branch |
| `purchase_orders` | Supplier and product snapshots, ordered/received quantities, costs, status, optimistic version | Business and branch |
| `supplier_returns` | Original receiving, supplier/document snapshots, reason, lines, costs, actor, idempotency fingerprint | Business and branch |
| `stock_transfers` | Source/destination, line quantities, status, actor, idempotency fingerprint, version | Business and branches |
| `stock_transfer_receipts` | Transfer, destination/source, accepted/rejected lines, reason, actor, idempotency fingerprint | Business and destination branch |
| `tax_policies` | Optional business tax rate and inclusive/exclusive setting | Business |
| `register_shifts` | Opening float, cash sales/refunds, close totals, status | Business and branch |
| `sales` | Sale snapshots, cash totals, tax snapshot, state, submission key/fingerprint | Business and branch |
| `sale_payments` | One completed cash payment per sale, tendered/change values | Business and branch |
| `sale_refunds` | Original sale, reason, lines, cash refund, actor, idempotency fingerprint | Business and branch |
| `held_sales` | Held product/customer snapshots, status, cashier, idempotency key | Business and branch |

The count is 21 collection names. Products, parties, inventory balances, and stock movements are shared across multiple repositories; the relational design must retain shared ownership and consistent foreign keys rather than creating duplicate data stores.

## Relationships and indexing

- Business records carry `businessId`; branch workflows additionally carry `branchId`. Repositories generally include those identifiers in query filters.
- Users embed `branchIds`; branch membership is not normalized in MongoDB.
- Product and party references are application-validated; MongoDB does not provide relational foreign keys.
- Unique indexes protect global user email, entity IDs, business SKU, business/product image, inventory business/branch/product, business/branch idempotency keys, supplier receiving document identity, one open shift per branch, sale submission keys, payment-per-sale, refund/hold idempotency, and other entity identifiers.
- Query indexes support business/branch/time listing for movements, receivings, orders, returns, transfers, sales, refunds, and active held sales. Exact definitions are in `ensureIndexes()` methods in the Mongo repository classes.
- Product and party listings are currently limited to 200 rows; inventory/product scans and movement/history endpoints also apply finite limits. These are application pagination limits, not database migration limits.

## Transaction boundaries

There are eight source `withTransaction` call sites:

1. Owner setup inserts the business, main branch, user, optional local-setup marker, and session atomically.
2. Inventory adjustment changes the balance and appends its movement atomically.
3. Receiving records, line snapshots, stock balances/movements, and optional purchase-order received quantities/status are committed together.
4. Supplier return creation validates the original receipt and prior returns, then commits the return, stock decrease, and movements together.
5. Transfer dispatch records the transfer and deducts source stock with movements.
6. Transfer receipt validates remaining quantities, accepts stock at destination, returns rejected stock to source, records movements, and updates transfer/receipt state atomically.
7. POS checkout creates the sale and cash payment, decrements stock and writes movements, updates register cash, and completes a linked held sale in one transaction.
8. Cash refund records the refund, restores returned stock and movements, updates sale return totals/state, and reduces register cash atomically.

The current Mongo transaction configuration depends on a replica set. The local example URI includes `replicaSet=rs0`.

## Query and data-shape concerns

- Several domain documents embed line arrays and immutable name/contact snapshots. Migration must normalize line records without losing the source snapshots or original identifiers.
- Inventory balance is a projection as well as a stock read model. It must remain consistent with the append-only movement ledger.
- Supplier returns aggregate previous return lines to validate cumulative returned quantities. The relational equivalent must guard concurrent returns transactionally.
- Transfer receipt validation reads previous receipts and uses transfer version checks. A relational port needs locking or compare-and-update behavior, not just a transaction around unguarded reads.
- Sale/refund/hold retries use idempotency keys and request fingerprints. Persist both, and make uniqueness tenant/branch-scoped as in the current indexes.
- Password hashes are scrypt encodings; sessions store hashed tokens rather than raw bearer tokens. Preserve this security behavior and expiration on the PostgreSQL port.

## Backup, restore, and operational evidence

No Mongo dump/restore or PostgreSQL backup/restore implementation was found in the current API source. Product and security documents require backups, integrity checks, restore preview/confirmation, encryption, authorization, and restore drills. Those requirements remain unimplemented/unverified in this checkout. Do not treat copying database files, creating a schema migration, or a successful export as a verified backup.

## Test baseline and limitations

- `npm test`: 29 passed, 12 skipped, 5 test files total.
- Three Mongo integration suites are gated behind `MONGODB_INTEGRATION_TESTS=1`: auth, inventory, and sales. The 12 skipped tests require a reachable replica-set MongoDB and must be run during each relevant repository-port phase.
- `npm run typecheck`: API and desktop checks passed.
- No PostgreSQL driver or PostgreSQL integration test existed before this work. A PostgreSQL 9.5 Windows service is present on the machine. It is end-of-life and was not used or modified. A disposable supported PostgreSQL integration database is still required for real migration validation.
- This workspace is not a Git repository, so branch/worktree status could not be established.
