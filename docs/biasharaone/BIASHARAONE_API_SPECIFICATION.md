# BiasharaOne API Specification

## 1. Scope

This document defines independent API requirements, not a list of existing routes or implementation signatures.

The API uses versioned JSON, stable resource IDs, UTC timestamps, typed decimal/monetary values or integer minor units, structured errors and request IDs.

The MongoDB transaction references in the current Local implementation describe source behavior to preserve, not the approved target database. PostgreSQL is the target for both editions; see [DATABASE_MIGRATION_WORKFLOW.md](./DATABASE_MIGRATION_WORKFLOW.md) for the staged migration and cutover gates.

## 2. API boundaries

### Business API

Handles authentication and operations for one selected business:

- Auth/session
- POS/sales
- Products/catalogue
- Inventory
- Purchasing/receiving
- Customers/suppliers
- Expenses/registers
- Branches/users/roles
- Reports/exports
- Business settings
- Sync event acknowledgements

### Control-plane API

Handles platform records and is separate from business user authentication:

- Business registration
- Tenant provisioning
- Plan/subscription
- Licence entitlement
- Device activation
- Deployment/release records
- Backup and support operations
- Platform audit

### Integration API

Handles explicitly authorized providers and webhooks:

- M-Pesa
- Banks
- Fiscal/KRA adapters
- Messaging
- Sync Gateway

Provider secrets and customer-business mappings shall never be accepted from public client request fields.

## 3. Required cross-cutting behavior

All mutations accept a request ID and state-changing financial operations accept an idempotency key.

Errors use:

```json
{
  "code": "RESOURCE_CONFLICT",
  "message": "Safe user-facing explanation",
  "request_id": "server-generated-id",
  "field_errors": []
}
```

Sensitive values and stack traces shall not appear in client responses.

## 4. Authentication

- Cloud tenant resolution occurs before authentication.
- Business authentication uses tenant-scoped session or token state.
- Local first-run setup creates the initial local business and owner; Local may register additional independent business accounts. Local business APIs derive business scope from the authenticated session and never accept a client-selected business or database identifier.
- Cloud business registration remains a control-plane operation and must follow the tenant provisioning workflow.
- Platform authentication is isolated from business credentials.
- Device-key routes receive explicit scopes and are not public fallbacks.
- Session rotation, logout, deactivation and device revocation shall invalidate access.
- Password recovery and privileged actions require authorization and audit.

## 5. Endpoint groups

| Group | Representative operations | Mandatory checks |
|---|---|---|
| Auth | login, logout, refresh, recovery, MFA | tenant scope, rate limit, secure session |
| Sales | create, hold, recall, list, detail, return, refund | branch, role, idempotency, stock/credit |
| Catalogue | items, variants, categories, units, barcodes | tenant/branch scope, uniqueness |
| Inventory | list, adjust, transfer, receiving, movement | branch, approval, movement invariant |
| Purchasing | supplier, PO, receiving, return | tenant/branch, approval, exactly-once effect |
| Parties | customer/supplier create/list/detail/payment | privacy, branch/role |
| Registers | open, cash movement, close | register/shift authorization |
| Expenses | create, approve, list, export | branch/role/document policy |
| Reports | sales, tax, inventory, purchase, expense, audit | authorized scope, bounded export |
| Settings | branch, tax, tender, receipt, feature settings | module permission, explicit opt-in |
| Users | invite, update, deactivate, branch/role | privilege escalation protection |
| Tenants | register, provision, suspend, reactivate | platform auth |
| Licences | issue, renew, revoke, transfer | platform auth/audit |
| Subscriptions | create, change, grace, suspend | billing provider reconciliation |
| Devices | pair, inspect, revoke | signed/verified device mapping |
| Backups | create, monitor, restore approval | encryption, tenant scope |
| Sync | acknowledgement, checkpoint, event status | tenant/device scope, idempotency |
| Webhooks | payment/fiscal/provider events | signature, replay protection, stable event ID |

### Current Local inventory endpoints

The current Local implementation provides a deliberately bounded first inventory slice:

- `GET /api/v1/inventory` returns active catalogue items with their on-hand balance in the selected branch. A product without a recorded movement has a zero balance.
- `GET /api/v1/inventory/movements` returns at most the latest 100 movements for the selected branch; `productId` may narrow the result.
- `POST /api/v1/inventory/adjustments` accepts `{ "productId": "...", "quantityDelta": 4, "reason": "Opening count", "idempotencyKey": "..." }`. Positive whole-unit deltas add stock; negative deltas remove it.
- `GET /api/v1/inventory/transfers` returns the latest 100 transfers where the selected branch is the source or destination.
- `POST /api/v1/inventory/transfers` accepts `{ "destinationBranchId": "...", "idempotencyKey": "...", "lines": [{ "productId": "...", "quantity": 4 }] }`. The selected branch is the source; only owners and branch managers may dispatch, and the destination must also be assigned to the caller.
- `POST /api/v1/inventory/transfers/{transferId}/receive` accepts an idempotency key and unique lines with `acceptedQuantity` and `rejectedQuantity`; a rejection reason is mandatory when any quantity is rejected. The selected branch must be the transfer destination.
- `GET /api/v1/inventory/receivings` returns at most the latest 100 supplier receiving documents for the selected branch.
- `POST /api/v1/inventory/receivings` accepts a supplier ID, optional approved `purchaseOrderId`, supplier document number, currency (defaults to `KES`), idempotency key and 1–100 unique product lines with positive whole-unit quantities and unit cost in minor units.
- `GET /api/v1/purchase-orders` returns at most the latest 100 orders for the selected branch.
- `POST /api/v1/purchase-orders` creates a draft from an active supplier and 1–100 unique active product lines with whole-unit quantities and unit costs in minor units. It requires a branch-scoped `idempotencyKey`; retries with the same key and payload return the original order, while the same key with a different payload is rejected.
- `POST /api/v1/purchase-orders/{purchaseOrderId}/approve` approves a draft order. Only owners and branch managers may create or approve orders; inventory officers may read orders and receive against approved orders.
- `GET /api/v1/supplier-returns` returns at most the latest 100 return documents for the selected branch.
- `POST /api/v1/supplier-returns` accepts an original receiving ID, reason, idempotency key, and 1–100 unique product quantities. Only owners and branch managers may create returns.

These routes require an authenticated, assigned branch and enforce role permissions. Adjustments, receiving, supplier returns, dispatch, and receipts commit the branch balance and append-only movement(s) with their source document in one MongoDB transaction. A transfer deducts all dispatched quantities from source stock immediately. The destination may record multiple partial receipts; accepted quantities are added to its stock, while rejected quantities are returned to source stock and require a reason. The transfer becomes complete only after every dispatched unit is accepted or rejected. Receipt records capture the actor, quantities, reason, and idempotency key. A transfer request cannot send stock to the same branch or exceed source stock. Transfer and receipt retries with the same branch-scoped idempotency key and payload return the original result; a changed payload conflicts. When receiving is linked to an approved order, supplier, product, remaining quantity and approved unit cost are validated, and the receiving, stock changes, movements and received-quantity/status update commit atomically. A supplier return must reference an original receiving, cannot exceed its remaining received quantity, and cannot reduce branch stock below zero. A supplier document number is unique per supplier and branch (case-insensitive). Purchase orders snapshot supplier/product names and costs; their supported states are draft, approved, partially received and received. Supplier return value is recorded at original cost, but this slice does not create supplier credits/payables or transmit orders to suppliers. Fractional units and stock reservations remain unimplemented.

### Current Local catalogue media

- `GET /api/v1/products` returns the authenticated business catalogue; `POST /api/v1/products` creates a product.
- `PUT /api/v1/products/{productId}` updates one or more of `name`, `sku`, `priceMinor`, `currency` and `active`. Send `"sku": null` to remove the optional SKU. Only catalogue writers may create or update products.
- `GET /api/v1/products/{productId}/image` returns the authorized business product image or `null`.
- `PUT /api/v1/products/{productId}/image` saves a JPEG, PNG or WebP image up to 1.5 MB. Only catalogue writers may upload.
- `DELETE /api/v1/products/{productId}/image` removes the image without changing the product.

Images are stored separately from product records and are scoped by business and product. Product-list import is a desktop workflow, not an API endpoint: CSV, XLSX, TXT and PDF files are parsed locally; supported images use local English OCR. Suggestions must be reviewed and explicitly confirmed. The import creates catalogue entries only, does not create stock, and processes every recognized row one at a time without a 100-row cap; row errors are reported and do not roll back previously created rows. Input files remain subject to local file-size and memory constraints.

### Current Local POS and register endpoints

- `GET /api/v1/tax/policy` returns the business-wide KES tax policy or `null` when the owner has not explicitly configured one.
- `PUT /api/v1/tax/policy` accepts `{ "name": "Standard rate", "rateBps": 1600, "priceIncludesTax": false }`. Only the owner can save a policy. Rates are integer basis points from 0 to 10,000; an explicit 0% policy is distinct from a missing policy.
- `DELETE /api/v1/tax/policy` removes the business tax policy; only the owner can do this. It affects future sales and does not change completed sales.
- `GET /api/v1/registers/current` returns the open shift for the selected branch or `null`.
- `POST /api/v1/registers/open` accepts `openingFloatMinor`; `POST /api/v1/registers/close` accepts `countedCashMinor`. Owners, branch managers and cashiers may manage a branch shift. Only one shift may be open for a branch at a time. Close records expected cash (opening float plus completed cash sales minus cash refunds) and the counted-cash variance.
- `GET /api/v1/sales` returns at most the latest 100 completed, partially refunded, or fully refunded sales in the selected branch.
- `GET /api/v1/sales/holds` returns up to 100 active held bills for the selected branch.
- `POST /api/v1/sales/holds` accepts an idempotency key, optional label/customer ID and 1–100 unique product/quantity lines. Holding a bill does not reserve stock or change register cash.
- `POST /api/v1/sales/holds/{heldSaleId}/cancel` cancels a held bill. Cashiers may cancel their own holds; owners and branch managers may cancel any hold in their branch.
- `POST /api/v1/sales` accepts a unique `submissionKey`, optional `holdId`, 1–100 unique product/quantity lines, optional customer ID and cash tender in KES minor units. Prices and active products are resolved by the server.
- `GET /api/v1/sale-refunds` returns at most the latest 100 cash refund records for the selected branch.
- `POST /api/v1/sales/{saleId}/refunds` accepts a reason, idempotency key and 1–100 unique product quantities from the original sale. Only owners and branch managers may issue refunds.

Checkout requires an open branch register, but not a tax policy. Without a policy, prices are treated as final, tax is zero, and the sale records a null tax-policy snapshot. With a policy, the API snapshots it and computes inclusive or exclusive tax per line with half-up minor-unit rounding. Checkout checks available stock and cash tender, then commits the sale, cash payment, branch stock decrements, immutable sale movements and register cash-sales total in one MongoDB transaction. When `holdId` is supplied, completing the sale and transitioning that held bill to completed are part of the same transaction. Repeating the same submission key and payload returns the original committed result; changing the payload conflicts. A failed checkout leaves the hold, stock, payment, sale and shift totals unchanged. Owners, branch managers and cashiers can check out; sales and register reads are branch-scoped and role-checked. The desktop offers a formatted print view after a successful cash sale; print does not replay checkout.

Sale refunds require an open branch register with enough cash for the payout. They must reference a branch sale with a completed cash payment, cannot exceed each original line's unsold returnable quantity, and restore the returned quantities to branch stock. Partial refund values are allocated cumulatively against each original line total, so a complete return refunds exactly the original amount despite minor-unit rounding. The refund document, stock movements, sale return state and register cash-refund total commit atomically. Matching idempotency retries replay the original refund; a changed payload conflicts. Refund history is retained separately and the original sale remains visible with its refunded quantities and amount. Only owners and branch managers can issue a refund.

The PostgreSQL opt-in POS now supports cash and split allocations, server-calculated fixed/percentage line and sale discounts, configurable tax classes, pending/confirmed/cancelled/failed/reversed payment states, callbacks, reversals, customer credit and repayments, and immutable sale snapshots. Held bills do not reserve stock. Live M-Pesa/card callbacks remain simulated through the provider boundary and require separate official provider verification. Expenses and fiscal/eTIMS submission remain outside this implementation. Do not treat tax calculations or the simulated provider state as official tax or compliance determinations.

PostgreSQL opt-in transfer routes support draft creation, submit, approval, dispatch, receipt, cancellation and branch scoping. Dispatch and receipt operations use append-only stock movements and explicit stock-in-transit tracking. Supplier payable settlement routes support posting, idempotency, listing and owner/manager reversal. Supplier-return approval and settlement routes support approval, posting, partial settlement and reversal. Restricted-role integration tests cover these workflows; the routes remain outside normal MongoDB startup.

### PostgreSQL opt-in purchasing and supplier workflow routes

These routes are implemented in `createApp` and use the authenticated user and selected branch from trusted middleware; clients must not provide business, actor or source-branch identity fields.

- `GET /api/v1/parties?kind=supplier&page=1&pageSize=25&search=...&active=true|false` returns a branch-authorized supplier page with a total count.
- `GET /api/v1/suppliers/{supplierId}/purchases?page=1&pageSize=50` returns purchase-order and receiving history for that supplier and branch.
- `GET /api/v1/suppliers/{supplierId}/statement?page=1&pageSize=50` returns the outstanding balance and payable-ledger transaction page.
- `GET /api/v1/suppliers/{supplierId}/payable-settlements` returns settlement and reversal history.
- `POST /api/v1/suppliers/payable-settlements` accepts `{ "supplierId": "...", "sourceDocumentId": "...", "method": "bank", "amountMinor": 2500, "reference": "...", "idempotencyKey": "..." }`. Method may be cash, bank, M-Pesa, card or supplier credit. The payable is balance-limited and concurrent writes are serialized.
- `POST /api/v1/suppliers/payable-settlements/{settlementId}/reverse` accepts a reason and idempotency key and writes an append-only compensating record.
- `GET /api/v1/suppliers/{supplierId}/products` reads authorized supplier-product relationships; `PUT /api/v1/suppliers/{supplierId}/products/{productId}` creates/updates a relationship using `supplierSku` and `active`.
- `POST /api/v1/supplier-returns/{supplierReturnId}/approve` records authorized approval. `GET /api/v1/supplier-returns/{supplierReturnId}/settlements` lists immutable settlement history. `POST` to the same `/settlements` path accepts method, minor-unit amount and idempotency key for partial or full credit/refund settlement. `POST /api/v1/supplier-returns/settlements/{settlementId}/reverse` records a compensating reversal.
- `POST /api/v1/purchase-orders/{purchaseOrderId}/over-receipt-approval` accepts `{ "reason": "...", "idempotencyKey": "...", "lines": [{ "productId": "...", "additionalQuantity": 2 }] }`. Only authorized approvers can grant a bounded, per-product allowance; the receiving repository and database trigger reject unapproved excess.
- PostgreSQL stock-transfer lifecycle actions use `POST /api/v1/inventory/transfers/{transferId}/submit`, `/approve`, `/dispatch` and `/cancel`. Cancellation includes a reason. The existing `/receive` route accepts partial accepted/rejected quantities; rejection requires a reason. The lifecycle is `draft → submitted → approved → dispatched → partially_received → completed`, with permitted cancellation before dispatch.

The desktop main-process bridge now calls these routes and the purchasing/inventory views provide corresponding controls. They are PostgreSQL-only while `apps/api/src/server.ts` continues to select MongoDB; unsupported Mongo repository methods return an explicit unavailable response. No route silently falls back or dual-writes.

### Current Local sale refund contract

- `GET /api/v1/sales` includes completed and refunded sales, their current status, per-line returned quantities and the total refunded amount.
- `GET /api/v1/sale-refunds` returns the latest 100 branch-scoped refund documents.
- `POST /api/v1/sales/{saleId}/refunds` records a cash refund with `{ "reason": "Item returned", "idempotencyKey": "...", "lines": [{ "productId": "...", "quantity": 1 }] }`. Refund quantities must be positive whole units; each product may appear once per request.
- Refunds require an open register. A cash shortage, unknown sale/product, over-return, or reused idempotency key with a different payload is rejected without partial stock or cash changes.

### Current Local customer and supplier maintenance

- `GET /api/v1/parties` lists the contact kinds permitted for the signed-in role; `kind=customer` or `kind=supplier` requests one kind.
- `POST /api/v1/parties` creates an active customer or supplier.
- `PUT /api/v1/parties/{partyId}` accepts one or more of `name`, `phone`, `email`, `address`, `notes`, and `active`. It cannot change the party kind or business ID. Inactive records are archived, retained in history, and excluded from new POS customer selection or supplier receiving.

Party reads and writes are business-scoped and require an assigned branch. Customer and supplier write permissions are checked against the existing record kind for updates, preventing a caller from changing or spoofing the kind in the request. Cashiers may maintain customers; inventory officers may maintain suppliers.

## 6. Sale create contract

Required fields:

- stable sale/submission ID
- branch
- register/shift when applicable
- lines
- customer when applicable
- tender/payment details
- idempotency key
- optional fiscal request data

The API returns:

- committed sale ID
- status
- totals
- stock state
- payment status
- receipt/fiscal status
- server timestamp

The same idempotency key shall not apply a second stock or payment effect.

## 7. Pagination and filtering

List endpoints support:

- cursor or stable page token
- bounded size
- explicit sort
- authorized date/branch/entity filters
- match counts only with scoped aggregate queries

## 8. Files and exports

Uploads use MIME, size and malware-safety validation where applicable. File access is authorized from the business record and tenant context. Exports use a bounded asynchronous job if full export may exceed request limits.

## 9. Webhooks

Webhook verification shall use provider signatures and replay protection. A provider event ID shall map to one business outcome. A payment command shall not be replayed merely because sync retries a business record.

## 10. Offline contract

The business API in Local must serve loopback-only or explicitly authorized network clients according to configuration. Core operations shall not call external licence or sync services before committing a permitted sale.

## 11. OpenAPI and contract tests

The implementation shall publish a reviewed OpenAPI contract, generated contracts for clients and integration tests for:

- tenant isolation
- branch and role denial
- idempotency
- money rounding
- stock invariants
- refund/return
- sync acknowledgements
- webhook replay
- provider timeout
