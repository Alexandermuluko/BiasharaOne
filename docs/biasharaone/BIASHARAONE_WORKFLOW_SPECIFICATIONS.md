# BiasharaOne Workflow Specifications

## Checkout

1. Cashier opens an authorized branch register.
2. Items are added by scan, search or manual entry.
3. Price, quantity, discount and tax are validated.
4. Optional customer and tender details are selected.
5. The system validates stock and credit rules.
6. The client sends a unique sale submission key.
7. The server commits one sale and the stock/payment effects using the supported database transaction capability.
8. Receipt and audit data are acknowledged.

**Offline behavior:** the local sale remains valid if the internet is unavailable. Cloud-only services are excluded from the core commit path.

**Failure behavior:** no sale total or stock state shall be applied partially. A retry with the same submission key shall return the original committed result.

## Held bill

1. Cashier saves the current cart as a held bill, optionally adding a label or customer.
2. The hold is branch-scoped and idempotent; creating it does not reserve stock or change register cash.
3. An authorized cashier lists active holds and recalls one into the POS cart. If its product is no longer active, the UI directs the cashier to restore the product or cancel the bill.
4. The cashier may adjust the recalled cart and complete a cash checkout, or cancel the hold. A cashier may cancel only their own holds; owners and branch managers may cancel any hold in their branch.
5. Checkout marks the hold complete in the same transaction as the sale, payment, stock movements and register total. If checkout fails, the hold remains available; cancellation never changes stock or cash.

## Sale return

1. Owner or branch manager finds the original cash sale.
2. Remaining line quantities and a reason are selected.
3. An open branch register with enough cash for the payout is required.
4. Refund amount is allocated cumulatively against original line totals; quantities cannot exceed the remaining sold quantities.
5. Refund document, stock-restoring movements, sale status and register cash-refund total commit atomically.
6. A retry with the same idempotency key returns the original refund. The original sale remains visible with refund history.

The current Local UI restores all returned units to branch stock and issues refunds in cash only. Cashier-initiated approval flows and non-cash tender reversals are not included.

## Stock receiving

1. Inventory officer selects a supplier and branch.
2. They optionally link an approved purchase order.
3. Lines, quantities, costs and documents are entered.
4. Quantity and cost validation complete.
5. The receiving document is committed once.
6. Stock and supplier/purchase balances are updated.

## Stock transfer

1. An owner or branch manager dispatches unique product lines from an assigned source branch to another branch assigned to that user.
2. Dispatch deducts source stock and records the transfer and outbound stock movements atomically. The transfer is idempotent.
3. The destination branch records one or more partial receipts, specifying accepted and rejected quantities against the remaining shipped quantities.
4. Accepted quantities increase destination stock; rejected goods return to the source stock. A rejection requires a reason. Receipt records, movements, and cumulative transfer state commit atomically.
5. The transfer stays in transit until all units are accepted or rejected. Every dispatch and receipt remains visible in both branches' transfer history.

## Customer credit sale

1. Authorized cashier selects a customer.
2. Credit limit and account status are checked.
3. Sale is committed to customer ledger.
4. Outstanding balance and statement update.
5. Over-limit or overdue policies apply according to settings.

## Register open and close

1. Cashier selects an authorized register.
2. Opening float is recorded.
3. Tender, sale and approved cash movements are aggregated.
4. Cashier declares closing amounts.
5. Variance is identified and approval/reason rules apply.
6. Shift close writes final register state.

## Purchase and supplier return

1. Manager creates or approves purchase order.
2. Goods are received and costed.
3. Supplier return is linked to original receiving.
4. Stock reverses once; supplier balance is updated when payable accounting is enabled.
5. Both documents remain auditable.

The current Local supplier-return slice records the return value at original cost and reverses stock atomically, but does not yet create a supplier credit or payable-balance entry.

## Local backup and restore

1. User initiates a backup or scheduled backup.
2. System writes an integrity manifest and encrypted package.
3. Verification reports readable records and integrity status.
4. Restore requires separate explicit confirmation.
5. Restore preview identifies database version and migration requirements.
6. Restore completes only after integrity and compatibility checks.
7. Users verify key reports and a post-restore sale in a controlled check.

## Cloud tenant provisioning

1. Owner registration is validated.
2. Platform creates tenant control record and provisioning job.
3. A unique business database is provisioned.
4. Owner membership and initial branch/user are created.
5. Entitlements and initial settings are attached.
6. Provisioning emits one success or recoverable failure outcome.
7. Retry uses stable provisioning identifiers and never creates duplicate records/databases.

## Tenant sign-in

1. Resolve tenant through authenticated custom domain/subdomain or device mapping.
2. Load tenant status and database mapping from control plane.
3. Reject unknown, suspended or unprovisioned tenants.
4. Establish tenant context before session/authentication/data access.
5. Authenticate business user.
6. Check membership, branches and permissions.
7. Create a tenant-scoped session and audit event.

## Offline-to-cloud sync

1. Offline sale receives a stable business event ID.
2. Local outbox records the event durably.
3. Sync service authenticates and obtains tenant scope.
4. Events are validated and applied exactly once.
5. Server checkpoint is acknowledged.
6. Reconciliation response reaches the originating till.
7. Retries preserve the original event ID and checkpoint.

Payment commands, print jobs and credential grants are execution records, not generic replayable business state.

## KRA eTIMS submission

1. Tax configuration is reviewed and the fiscal adapter is enabled explicitly.
2. Sale is completed according to ordinary POS rules.
3. A fiscal payload is prepared only from verified official fields and rules.
4. Submission is retried according to official operational guidance.
5. Control number/status is stored against the original sale.
6. Failure stays visible and does not rewrite sale totals.

No eTIMS compliance claim is made until official sandbox and legal verification.

## Universal search

The navigation catalog shall include primary lists, detail/create flows and exact setting sections. It shall use translated labels and operator aliases. Add actions shall open existing forms and shall never submit them.

## Deletion and retention

Business records shall be archived or tombstoned according to policy. Permanent deletion shall require role approval, tenant confirmation and a data-retention decision. Audit events shall retain references without unnecessary personal data.
