# BiasharaOne Database Design

## 1. Design ownership

PostgreSQL is the standard business database for both editions. This is a target design, not a claim that the current MongoDB API has already been migrated.

- Local uses a locally managed PostgreSQL instance and remains available offline. The local API is the trusted business layer for all terminals.
- Cloud uses Supabase-managed PostgreSQL, initially with a shared tenant-aware business schema. Every business row carries `business_id`; composite constraints, row-level security (RLS), and server-side authorization enforce tenant scope. Branch authorization remains an API responsibility as well.
- Platform control-plane data belongs to a separately secured control-plane service/database; it is not mixed into tenant business records.
- Sync, where enabled, uses deliberate outbox/inbox processing. It must not replay committed stock or financial operations.
- Stable UUID identifiers are preferred for entities and business events. Existing Mongo IDs should be preserved during migration.

Database credentials and privileged Supabase keys stay on the API/server side and must never be embedded in Electron. The current Mongo repositories remain the migration source until data-access parity, migration rehearsal, backups, reconciliation, and rollback gates pass. See [DATABASE_MIGRATION_WORKFLOW.md](./DATABASE_MIGRATION_WORKFLOW.md).

## 2. Control database entities

### Business

- id
- registration name
- slug/domain
- status
- owner member
- data region
- provision state
- database reference
- created/updated timestamps

### Owner and membership

- id
- business id
- platform identity id
- role
- status
- invited/accepted timestamps

### Plan and subscription

- id
- business id
- plan id
- status
- period
- grace deadline
- provider customer/subscription references
- audit timestamps

Subscription records are not customer tender or sale payment records.

### Licence entitlement

- id
- business or account owner
- edition
- signed entitlement reference
- devices allowed
- maintenance expiry
- issue/revoke timestamps
- reason

### Device

- id
- business id
- stable device identifier
- public key or attestation reference
- status
- last seen
- branch assignment

### Provisioning job

- id
- business id
- target
- state
- idempotency key
- attempts
- error state
- timestamps

### Platform support grant

- id
- business id
- grantor
- grantee
- scope
- expires at
- reason
- revoked at

### Backup job

- id
- business id
- type
- status
- encrypted storage reference
- checksum
- started/completed timestamps
- restore eligibility

### Platform audit

- id
- actor
- action
- business scope
- target
- outcome
- timestamp
- trace ID

## 3. Business database entities

### Branch

id, tenant scope, name, code, address, timezone, settings, status.

### Employee

id, identity, name, status, role memberships, branch memberships.

### Role and permission

Role and permission IDs, action keys, branch scope rules. No platform role belongs in this table.

### Category

id, branch scope, name, parent, status.

### Item

id, name, SKU, primary barcode, category, unit, tax, cost/price policy, status, media references.

### Variant

id, item id, option values, SKU, barcode, price/cost policy, status.

### Inventory item

id, item/variant id, branch id, on-hand, available/reserved state, as-of checkpoint.

### Stock movement

id, branch, item/variant, quantity delta, type, reason, source document, actor, idempotency key, timestamp.

Stock balances may be projections of movements, never the only payment/stock authority.

### Current Local inventory collections

The current Local implementation uses `inventory_balances` keyed by `businessId`, `branchId`, and `productId`, append-only `stock_movements`, `receivings`, branch-scoped `purchase_orders`, `supplier_returns`, `stock_transfers`, and `stock_transfer_receipts`. Adjustments, receiving, supplier returns, transfer dispatch, and transfer receipts update the on-hand projection and write their movements and source document in one MongoDB transaction. A linked receiving also updates the purchase order's received quantities and state in that transaction, guarded by a version check. A supplier return is linked to an original receiving; cumulative returned quantities cannot exceed its lines, and the balance update prevents stock from going negative. A transfer deducts source stock at dispatch; destination receipts can be partial, add accepted quantities to destination stock, and return rejected quantities to source stock. Per-receipt reason, actor, quantities and idempotency key remain auditable; transfer version checks prevent conflicting receipts from over-accounting quantities. Movements include their delta, reason, actor, idempotency key, source document when applicable, resulting balance, and timestamp. Receiving stores the supplier/document snapshot, optional purchase-order ID, currency, product names, quantities and unit costs. Supplier document numbers are unique per supplier and branch. Supplier payable/credit balances, fractional units, variants and reservations remain future work.

The initial POS uses an optional business-wide `tax_policies` record, branch-scoped `register_shifts`, `sales`, `sale_payments`, `sale_refunds` and `held_sales`. Without a policy, product prices are final and sale tax is zero; the sale's policy snapshot is null. A configured policy is snapshotted on each sale and can be removed by the owner for future checkouts. A completed cash sale, its payment, per-line stock decrements and sale movement(s), and the open shift's cash-sales total are committed together in one MongoDB transaction. A cash refund is linked to its original sale and the active branch shift; its refund record, stock-restoring movements, sale return state and cash-refund total commit atomically. Cumulative line-level allocations ensure that full returns refund exactly the original line totals. Held-sale records are branch-scoped and idempotent; they snapshot customer and product names, lines and hold metadata without reserving inventory. Checkout links the resulting sale and atomically marks the hold complete; cancellation changes only the hold state. Submission keys and refund/hold idempotency keys are unique per business and branch; request fingerprints make matching retries replay the original result and changed requests conflict. This Local slice is cash-only; expenses/cash movements, fiscal records and configurable tax classes are not included.

### Held sale

The current Local `held_sales` collection stores the business and branch, cashier, optional label and customer snapshot, product/quantity lines, status, idempotency key, and lifecycle timestamps. Only active holds are returned by the branch list endpoint. Cashiers may cancel their own holds; owners and branch managers may cancel any hold in their branch. A held bill has no stock or register effect until checkout. Checkout, payment, stock movements, register totals, and the hold's completed state commit together; a failed checkout leaves the hold available to retry or cancel.

Product images are kept in a separate `product_images` collection keyed by business and product, rather than embedded in catalogue listings. Product-list file parsing and image OCR are local desktop operations; only reviewed, explicitly confirmed catalogue rows are sent to the product API. This import flow does not create inventory balances or stock movements.

### Sale

id, submission key, branch, cashier, customer, status (completed/partially_refunded/refunded), subtotal, discount, tax, total, refunded total, timestamps, fiscal reference.

### Sale item

id, sale id, item/variant, quantity, returned quantity, refunded amount, unit price, discount, tax, totals.

### Payment

id, sale or customer-account reference, tender, amount, provider reference, status, reversal relationship.

### Sale refund

The current Local `sale_refunds` collection stores the original sale, active register shift, reason, returned product quantities, cash amount allocated from original sale line totals, actor, idempotency key and timestamp. Only owners and branch managers may issue refunds. The operation restores returned goods to branch stock and reduces the active shift's expected cash; it requires enough cash in that open register. A partial return cannot exceed previously unreturned quantities.

### Customer

id, identity details, credit policy, consent, status.

The current Local `parties` collection stores customer and supplier contact records with a business ID, immutable ID/kind/creation time, active state and update timestamp. Contact details can be edited; deactivation archives a record rather than deleting it. Archived suppliers and customers remain available in history but are excluded from new receiving and POS customer selection.

### Customer account movement

id, customer, sale/payment/adjustment reference, debit/credit amount, balance impact, timestamp.

### Supplier

id, identity details, terms, status.

### Purchase order

id, business, branch, generated order number, supplier and product name snapshots, currency, draft/approved/partially-received/received state, ordered and received quantities, unit costs, line and document totals, creator, approver, timestamps, optimistic version.

### Receiving

id, supplier, purchase order, branch, document number, costs, status, submission key.

The current Local `receivings` collection supports direct goods receipt and optional links to an approved purchase order. Linked receipt quantities and costs must match the order, and stock, movements, receiving record and order status change commit together. It includes document currency, line snapshots and an idempotency fingerprint. It does not create supplier payable entries.

### Receiving line

id, receiving id, item/variant, quantity, returned quantity (derived), cost, tax.

### Supplier return

The current Local `supplier_returns` collection stores the original receiving link, supplier/document snapshots, reason, quantities, original unit costs, actor, status, idempotency key and timestamp. Each return document and its negative stock movement(s) commit atomically. Returned quantities are derived from return documents; insufficient branch stock and returns beyond the original received quantities are rejected. Recorded return value is for reconciliation only; supplier credit/payable balances are not yet maintained.

### Expense

id, branch, category, amount, tax, supplier, status, approval, attachments.

### Register and shift

Register, opening float, cash sales, cash refunds, close declaration, cash movements, variance and audit. Expected cash is opening float plus cash sales minus cash refunds.

### Setting

tenant/branch/module scoped key, typed value, version, updated by, secret reference when applicable.

### Audit event

id, actor, action, entity, entity id, branch, before/after hash or summary, trace ID, timestamp.

### Sync event, checkpoint and tombstone

Only if the deployment enables sync. Include stable ID, event type, tenant/branch, revision, body/hash, status, checkpoint, conflict and acknowledgement.

### Sync outbox

id, event id, priority, state, attempts, next attempt, acknowledgement. Never repeat an already committed payment/stock operation.

## 4. Constraints

- Every business row carries tenant scope enforced by its database connection and application context.
- Branch fields shall reject access outside an actor's allowed branches.
- Unique SKU/barcode rules shall be defined per business and branch policy.
- Stock movement quantity, sale monetary values and credit values use consistent decimal/major-minor units.
- Every external submission uses an idempotency key.
- Audit events are append-only from the application's business perspective.
- Soft deletion shall use status/tombstone fields and not erase referenced history.

## 5. Indexes

At minimum:

- branch + business time for sales
- sale submission key unique
- sale status and branch
- item SKU/barcode
- item/category/variant
- unique inventory item/variant/branch
- stock movement item/variant/branch/time/source
- Local inventory balance unique business/branch/product
- Local stock movement unique business/branch/idempotency key and business/branch/time
- Local receiving unique business/branch/idempotency key and business/branch/supplier/document
- customer identity and account reference
- supplier identity
- purchase/receiving supplier, branch and document number
- register/shift branch and open/close time
- audit actor/action/entity/time
- sync event ID and checkpoint
- outbox state/next attempt

Final indexes require real query and cardinality analysis.

## 6. Migration and ownership rules

Before migration, inventory every direct collection access and every native model. Preserve old backups and old identifiers during backfills. Provision new databases only through control-plane state machines. Remove or invalidate secrets during deprovisioning and export.
> **2026-12-18 reconciliation:** PostgreSQL is now the active Local and Cloud target/runtime architecture. MongoDB references below describe historical source behavior or migration planning, not a current dual-database runtime.
