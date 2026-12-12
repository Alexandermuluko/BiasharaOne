# PostgreSQL Canonical Schema

## Schema source

- `0001_core_business_schema.sql`: initial identity, branch, catalogue, party, inventory, purchasing, transfer, POS and refund model.
- `0002_security_context_and_domain.sql`: trusted context function, RLS replacement, category, expense, cash, credit/payable, audit, sync and subscription/licence entities.
- Migrations `0003`–`0015`: additive RLS corrections, PostgreSQL auth, inventory controls, unit-aware purchasing/counts, immutable POS snapshots, POS financial workflows, transfer lifecycle and supplier settlements.
- `0016_postgres_workflow_integrity.sql`: transfer, supplier ledger, purchase-order and audit integrity constraints.
- `0017_postgres_append_only_settlements_and_over_receipt.sql`: immutable payable/return settlement reversals and approved per-product over-receipt allowances.
- `0018_postgres_branch_member_administration.sql`: owner-checked branch/member administration security-definer functions.
- `0019_postgres_auth_progressive_delay_hardening.sql`: forward-only progressive login-delay trigger hardening.
- `0020`–`0026`: PostgreSQL identity, persistent role assignment, effective authorization, and authentication-delay hardening.
- `0027_postgres_identity_workflows.sql`: invitation and password-recovery lifecycle, token hashes, rate limits, delivery state, branch scope, and restricted functions.
- `0028_password_recovery_enumeration_protection.sql`: replaces the recovery request function so eligible unknown-account requests take the same provider path without receiving a usable token.
 
 
**Current migration status:** restricted-role integration setup applies migrations through `0028` on local PostgreSQL 18.7. Migration `0028` changes no table or RLS policy; it retains existing table ACLs and the function-specific runtime grant. Migrations are forward-only. An already-applied migration is never edited. Schema changes require a new numbered migration and checksum. PostgreSQL is the only application database for Local and Cloud.

## Identity and scope

- `businesses`
- `branches`
- `users`
- `user_branch_assignments`
- `sessions`
- `local_setup`

## Catalogue and parties

- `categories`
- `products`
- `product_images`
- `parties`

## Inventory and purchasing

- `inventory_balances`
- `stock_movements`
- `purchase_orders` and `purchase_order_lines`
- `receivings` and `receiving_lines`
- `supplier_returns` and `supplier_return_lines`
- `purchase_order_over_receipt_approvals`
- `stock_transfers`, `stock_transfer_lines`, `stock_transfer_receipts`, `stock_transfer_receipt_lines`
- `stock_in_transit`
- `supplier_payables`, `supplier_payable_settlements`, `supplier_return_settlements`
- `supplier_payable_settlement_reversals`, `supplier_return_settlement_reversals`
- `supplier_products`

## POS and financial operations

- `tax_policies`
- `register_shifts`
- `held_sales` and `held_sale_lines`
- `sales`, `sale_lines` and `sale_payments`
- `sale_refunds` and `sale_refund_lines`
- `expenses`
- `cash_movements`
- `customer_account_movements`

## Platform and sync

- `audit_logs`
- `sync_outbox`
- `sync_inbox`
- `subscriptions`
- `licences`

## Integrity rules

- Stable text/UUID identifiers are preserved from source documents.
- Composite foreign keys preserve business and branch ownership.
- Stock balances are projections of append-only movements.
- Money and stock quantities use integer/consistent numeric units.
- Idempotency keys are unique within their business/branch scope.
- Reversals and returns remain separate source events.
