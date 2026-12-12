# BiasharaOne PostgreSQL Security and RLS Audit

**Audit date:** 2026-12-04  
**Scope:** PostgreSQL migrations through `0028`, RLS policy construction, security-definer functions, authentication and recovery boundaries, restricted-role tests, migration reliability, and backup/restore test.  
**Target used for current verification:** disposable local PostgreSQL 18 integration schemas through the restricted application role. No production database or PostgreSQL 9.5 was accessed.

## Executive decision

PostgreSQL is the only BiasharaOne runtime database. Migrations run through `0028`; historical migrations remain unchanged. The restricted-role suite verifies RLS is enabled and forced with one `ALL` policy on all 67 application tables and verifies direct access to protected identity and recovery tables is denied. Migration `0028` closes the recovery-request account-lookup timing gap by using a rate-limited generic email path for eligible unknown addresses without issuing or persisting a token.

The authentication and recovery lifecycle is implemented and tested locally using the restricted role. Production remains unverified: provider delivery, deployed role grants, Cloud behavior, independent encrypted recovery, and complete desktop end-to-end coverage have not been tested or deployed. No production data was changed.

## RLS scope matrix

After migrations through `0028`, the integration test checks all 67 application tables for RLS enabled, FORCE RLS enabled, and exactly one `ALL` policy. Migrations `0027` and `0028` add identity workflow state and function logic; all current tables remain RLS-protected. The table below describes the primary identity, inventory, purchasing and transaction families; the test queries every application table directly. The migration ledger is operational and deliberately excluded from tenant RLS; the application role has no privileges on it.

| Table | RLS / FORCE | Policy and effective scope | Relation / access notes |
|---|---|---|---|
| `businesses` | Enabled / forced | `business_scope` (`ALL`); only a business with the active current user membership is visible/writable. | Business root; related records use business-qualified keys. |
| `branches` | Enabled / forced | `branch_scope` (`ALL`); active branch assignment for current user. | `(business_id,id)` and `(business_id,code)` uniqueness. |
| `users` | Enabled / forced | `business_scope` (`ALL`); current business and current user row only. | Referenced through composite business/user keys. |
| `user_branch_assignments` | Enabled / forced | `business_scope` (`ALL`); current business and current user only. | Composite relationships to users and branches; used by context validation. |
| `sessions` | Enabled / forced | `business_scope` (`ALL`); current business and current user only. | Composite user/business relationship; stores token hash. |
| `local_setup` | Enabled / forced | `business_scope` (`ALL`); current business and active membership. | Setup singleton associated with business/owner. |
| `products` | Enabled / forced | `business_scope` (`ALL`); current business. | Business-qualified identity and SKU uniqueness. |
| `product_images` | Enabled / forced | `business_scope` (`ALL`); current business. | Composite product/business foreign key. |
| `product_unit_conversions` | Enabled / forced by `0010` | `business_scope` (`ALL`); current business and active membership. | Product-specific base-unit conversion factors; composite product/updater references; updates are audited. |
| `parties` | Enabled / forced | `business_scope` (`ALL`); current business. | Suppliers/customers share business-qualified party records. |
| `inventory_balances` | Enabled / forced | `branch_scope` (`ALL`); current business and branch, plus active branch assignment. | Composite branch/product foreign keys; restricted-role cross-tenant and branch tests. |
| `stock_movements` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite branch/product/actor references; runtime role is granted SELECT/INSERT only and cannot UPDATE/DELETE. |
| `purchase_orders` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite supplier/branch/user relationships. |
| `purchase_order_lines` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite purchase-order/product relationships. |
| `receivings` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite supplier/order/branch/actor relationships. |
| `receiving_lines` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite receiving/product relationships. |
| `supplier_returns` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite receiving/supplier/branch/actor relationships. |
| `supplier_return_lines` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite return/product relationships. |
| `stock_transfers` | Enabled / forced | `branch_scope` (`ALL`); same business and current branch equals source or destination, with active assignment. | Both transfer branches are intentionally in scope for the transfer record. |
| `stock_transfer_lines` | Enabled / forced | `branch_scope` (`ALL`); current business and source branch. | Branch is backfilled from transfer and constrained by a composite FK. |
| `stock_transfer_receipts` | Enabled / forced | `branch_scope` (`ALL`); same business and current branch equals source or destination, with active assignment. | Both sides can access the shared transfer receipt record. |
| `stock_transfer_receipt_lines` | Enabled / forced | `branch_scope` (`ALL`); current business and destination branch. | Branch is backfilled from receipt and constrained by a composite FK. |
| `tax_policies` | Enabled / forced | `business_scope` (`ALL`); current business and active membership. | Business-wide table; updater has a composite business/user relationship. |
| `register_shifts` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite branch/user relationships; partial unique index for open shift. |
| `held_sales` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite branch/user/customer relationships. |
| `held_sale_lines` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite held-sale/product relationships; runtime cannot UPDATE/DELETE held lines. |
| `sales` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite shift/cashier/customer relationships; receipt and commercial snapshots are trigger-immutable; runtime cannot DELETE. |
| `sale_lines` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite sale/product relationships; product/price/quantity/tax snapshots are trigger-immutable; runtime cannot DELETE. |
| `sale_payments` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite sale relationship; runtime can SELECT/INSERT only, with UPDATE/DELETE revoked. |
| `sale_refunds` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite sale/shift/actor relationships; runtime can SELECT/INSERT only. |
| `sale_refund_lines` | Enabled / forced | `branch_scope` (`ALL`); current business and branch. | Composite refund/product relationships; runtime can SELECT/INSERT only. |
| `categories` | Enabled / forced by `0003` | `branch_scope` (`ALL`); same business, active current-branch assignment, and either current branch or `branch_id IS NULL`. | `NULL` means business-wide category visible only to a user assigned to the selected branch. No overlapping business policy remains. |
| `expenses` | Enabled / forced by `0003` | `branch_scope` (`ALL`); current business and branch. | Composite branch/category/supplier/actor relationships. |
| `cash_movements` | Enabled / forced by `0003` | `branch_scope` (`ALL`); current business and branch. | Composite branch/shift/actor relationships. |
| `customer_account_movements` | Enabled / forced by `0003` | `branch_scope` (`ALL`); current business and branch. | Composite branch/customer/actor relationships. |
| `supplier_payables` | Enabled / forced by `0003` | `branch_scope` (`ALL`); current business and branch. | Composite branch/supplier relationships. |
| `audit_logs` | Enabled / forced by `0003` | `branch_scope` (`ALL`); same business, active current-branch assignment, and either current branch or `branch_id IS NULL`. | `NULL` is business-wide; table has no foreign keys, so actor/entity reference integrity is not database-enforced. Runtime role has SELECT/INSERT only. |
| `sync_outbox` | Enabled / forced by `0003` | `branch_scope` (`ALL`); same business, active current-branch assignment, and either current branch or `branch_id IS NULL`. | `NULL` is business-wide; JSONB payload contents are opaque to relational constraints. |
| `sync_inbox` | Enabled / forced by `0003` | `branch_scope` (`ALL`); same business, active current-branch assignment, and either current branch or `branch_id IS NULL`. | `NULL` is business-wide; JSONB payload contents are opaque to relational constraints. |
| `subscriptions` | Enabled / forced by `0003` | `business_scope` (`ALL`); current business and active membership. | Subscription is unique per business; platform administration role is not provisioned in these migrations. |
| `licences` | Enabled / forced by `0003` | `business_scope` (`ALL`); current business and active membership. | Business FK; no unique constraint limiting one licence per business. |
| `stock_in_transit` | Enabled / forced by `0014` | `branch_scope` (`ALL`); current business and assigned branch. | Explicit in-transit balance is distinct from available inventory. |
| `supplier_payable_settlements` | Enabled / forced by `0014` | `branch_scope` (`ALL`); current business and branch. | Restricted runtime role cannot rewrite settlement history; idempotency is branch-scoped. |
| `supplier_return_settlements` | Enabled / forced by `0014` | `branch_scope` (`ALL`); current business and branch. | Return, supplier, actor and branch relationships are composite-key constrained. |
| `supplier_products` | Enabled / forced by `0014` | `business_scope` (`ALL`); current business. | Supplier/product links are business-scoped and unique per supplier/product. |
| `supplier_payable_settlement_reversals` | Enabled / forced by `0017` | `branch_scope` (`ALL`); current business and branch. | Reversal is a separate append-only record with a unique original settlement. |
| `supplier_return_settlement_reversals` | Enabled / forced by `0017` | `branch_scope` (`ALL`); current business and branch. | Reversal is a separate append-only record with a unique original settlement. |
| `purchase_order_over_receipt_approvals` | Enabled / forced by `0017` | `branch_scope` (`ALL`); current business and branch. | Approval captures product, additional quantity, reason, actor and idempotency key. |
| `auth_login_attempts` | Enabled / forced by `0005` | `auth_owner_only` (`ALL`); access is limited to the migration/function owner. | Stores progressive account cooldown state; runtime has no direct table grants. |
| `auth_login_ip_attempts` | Enabled / forced by `0006` | `auth_owner_only` (`ALL`); access is limited to the migration/function owner. | Stores IP throttle windows; functions update it; runtime has no direct table grants. |
| `inventory_thresholds` | Enabled / forced by `0007` | `branch_scope` (`ALL`); current business, selected branch, and active branch assignment. | Composite branch/product/updater foreign keys; threshold changes are audited. |
| `inventory_counts` | Enabled / forced by `0007`/`0010` | `branch_scope` (`ALL`); current business, selected branch, and active branch assignment. | Composite branch/starter/submission/approval/reconciliation/cancellation/reversal actor references; idempotency key is unique per branch. |
| `inventory_count_lines` | Enabled / forced by `0007` | `branch_scope` (`ALL`); current business, selected branch, and active branch assignment. | Composite count/product relationships and numeric expected/counted/applied values. |
| `_biasharaone_schema_migrations` | No RLS; operational, not tenant data. | No policy. | Test app has no SELECT/DML privilege; runtime provisioning remains unverified. |

### Corrections made

- Migration `0002` applied `FORCE ROW LEVEL SECURITY` to ten new domain tables without enabling RLS. `0003_enable_and_scope_domain_rls.sql` now explicitly enables and forces RLS for all ten.
- `categories`, `sync_outbox` and `sync_inbox` had both `business_scope` and `branch_scope`. Since PostgreSQL ORs permissive policies, the business policy defeated branch scoping. Migration `0003` drops the overlapping policy and creates one branch-aware policy. The same rule is applied to `audit_logs`, whose rows include branch identifiers.
- Business-wide rows with nullable `branch_id` remain visible only to a user assigned to the selected active branch in the same business.
- Test grants now enumerate application tables and explicitly exclude `_biasharaone_schema_migrations`.
- Migration `0004` replaces RLS policy subqueries that directly read identity tables with fixed-search-path security-definer checks. This allows runtime access policies to validate membership without granting direct access to password hashes or branch-assignment writes.
- Migrations `0005` and `0006` add owner-only RLS to account/IP throttling state; security-definer auth functions are the only runtime access path.
- Migration `0007` adds three forced-RLS inventory-control tables. Migration `0008` adds a validated product base-unit label; it does not add tables or change RLS.
- Migration `0009` changes the existing business-owner function so PostgreSQL setup and registration return generic acceptance results and create no session; the user signs in afterward.
- Migration `0010` adds `product_unit_conversions` with forced RLS scoped to the current authenticated business. It extends purchasing/count fields but does not weaken existing policies. The count lifecycle actor foreign keys ensure audit fields cannot name users from another tenant.
- Migration `0011` backfills unique sale numbers and JSON receipt snapshots, then protects immutable sale and line snapshot columns with triggers.
- Migration `0012` adds held-sale request fingerprints; existing rows receive a sentinel value, so retries against pre-migration holds are rejected rather than being accepted without a verified request fingerprint.
- Migration `0013` adds forced-RLS tax classes, payment events, payment reversals, customer account balances, and cash variance records. Payment allocation fields are immutable in triggers; status/provider reconciliation remains server-controlled. Callback events use a callback hash for replay protection. Simulated-provider HMAC verification is local and does not claim a live M-Pesa/card integration.
- Migration `0014` adds forced-RLS in-transit stock, supplier payable/return settlement tables and supplier-product relationships. Transfer receipts retain source/destination branch scope.
- Migration `0015` strengthens authentication progressive delay without changing existing migration checksums. Payment allocation fields are immutable in triggers; status/provider reconciliation remains server-controlled. Callback events use a callback hash for replay protection. Simulated-provider HMAC verification is local and does not claim a live M-Pesa/card integration.
- The runtime provisioning script excludes UPDATE/DELETE on stock movements, supplier payables, sale payments/refunds/refund lines, held lines, and audit logs, and excludes DELETE on sales/lines/holds. Restricted-role integration tests verify the financial append-only grants.

The current test suite confirms all 67 application tables have RLS enabled and forced with one `ALL` policy. It executes cross-business/cross-branch assertions against the restricted application role for representative inventory, party, purchasing, receiving, returns, identity, and recovery operations. It does not seed and exercise every table individually; all tables are catalog-checked and their policy predicates were inspected in migrations.

## Authentication trust boundary

The API authenticates bearer sessions through `PostgresAuthService`; PostgreSQL stores only session-token hashes and resolves the user, business, membership, role, permissions, and branches server-side. Express converts the verified result into an opaque principal. Request-scoped PostgreSQL transactions re-check active identity, business, membership, and branch scope. Client-supplied account identity or permission claims are not trusted.

The restricted application role accesses protected identity and recovery state only through explicitly granted, fixed-search-path security-definer functions. It has no direct privileges on users, branch assignments, sessions, invitation or recovery records, rate-limit rows, or the migration ledger. Tests verify the role is not superuser and does not bypass RLS. PostgreSQL is the only application database; MongoDB is not a runtime dependency.

Password recovery accepts only an email for requests and a one-time token plus new password for confirmation. The strict request schema rejects client-supplied user/business identifiers. Eligible unknown/inactive email addresses receive a non-actionable generic email through the same provider path as an eligible account, without token issuance; requests over the HMAC-keyed email/IP limits send no message. The API response remains generic. Reset consumption, password update, sibling-token revocation, session deletion, and audit insertion are transactional. A password-change notice occurs after reset and does not affect its transaction.

The PostgreSQL role is intended to be server-only. Custom PostgreSQL GUCs can be set by a database role; RLS is not a defense against a party holding the application database credential and issuing arbitrary SQL. Therefore the application credential must never reach Electron, the renderer, or clients. The remaining trust boundary relies on the API being the only normal database access path.

PostgreSQL login uses IP-window throttling shared in PostgreSQL and progressive per-account cooldowns. Responses remain generic for unknown users, wrong passwords, and throttled attempts. Throttle state is accessed through fixed-search-path functions rather than direct runtime table grants; failure logs omit passwords and bearer tokens. Setup and registration return generic `202` responses without creating sessions; users sign in afterward.

The generic registration response prevents direct response-based email enumeration, but PostgreSQL does not verify ownership of the submitted email. No email delivery provider is configured; do not activate public PostgreSQL registration until a verified ownership flow is selected and implemented.

## SECURITY DEFINER functions

Migrations `0001`–`0009` create ten authentication/context `SECURITY DEFINER` functions; migration `0018` adds four owner-checked administration functions. Migrations `0021`–`0028` extend identity and recovery lifecycle operations, with `0028` replacing the recovery-request function without adding a new function signature. All functions use the generated schema followed by `pg_catalog` as a fixed search path. PUBLIC execute is revoked.

| Function | Fixed search path | Purpose | Grants / ownership |
|---|---|---|---|
| `set_biasharaone_context(text,text,text)` | Generated schema, then `pg_catalog` | Sets transaction-local context and confirms active user/business/branch assignment. | PUBLIC execute revoked; explicit test-app execute. Test owner is `biashara_test_admin`; production owner is not provisioned/verified. |
| `has_biasharaone_business_access(text,text)` | Generated schema, then `pg_catalog` | Checks active user/business association for policy use. | PUBLIC execute revoked; explicit test-app execute. |
| `has_biasharaone_user_assignment(text,text,text)` | Generated schema, then `pg_catalog` | Checks only the active transaction's user/business and branch assignment; used by the branch-table RLS policy without direct runtime access to identity tables. | PUBLIC execute revoked; explicit test-app execute. |
| `has_biasharaone_branch_access(text,text,text)` | Generated schema, then `pg_catalog` | Checks active branch assignment for policy use. | PUBLIC execute revoked; explicit test-app execute. |
| `is_biasharaone_setup_required()` | Generated schema, then `pg_catalog` | Checks whether the local owner setup exists. | PUBLIC execute revoked; explicit runtime grant in provisioning. |
| `create_biasharaone_business_owner(text,text,text,text,text,text,text,text,boolean)` | Generated schema, then `pg_catalog` | Atomically creates business, branch, owner, assignment, and initial session. | PUBLIC execute revoked; explicit runtime grant; input/password format validated. |
| `get_biasharaone_login_salt(text,inet)` | Generated schema, then `pg_catalog` | Applies IP/account throttles and returns a generic salt challenge. | PUBLIC execute revoked; explicit runtime grant; new IP-bound signature replaces historical overload. |
| `authenticate_biasharaone_login(text,text,text,inet)` | Generated schema, then `pg_catalog` | Verifies password key, membership, branches, and creates a session while enforcing throttles. | PUBLIC execute revoked; explicit runtime grant; constant-time byte comparison loop. |
| `resolve_biasharaone_session(text)` | Generated schema, then `pg_catalog` | Resolves a token hash and rechecks active user/business/branch membership. | PUBLIC execute revoked; explicit runtime grant. |
| `revoke_biasharaone_session(text)` | Generated schema, then `pg_catalog` | Revokes a token-hash session. | PUBLIC execute revoked; explicit runtime grant. |
| `list_biasharaone_branches(text)` | Generated schema, then `pg_catalog` | Lists all business branches for a transaction-authenticated active owner, including inactive branches. | PUBLIC execute revoked; explicit runtime/test grant; actor must equal `app.user_id`. |
| `manage_biasharaone_branch(text,text,text,text,text,text,boolean)` | Generated schema, then `pg_catalog` | Creates or updates branch data/status, assigns the owner to newly created branches, retains an active branch, and appends an audit record. | PUBLIC execute revoked; explicit runtime/test grant; owner identity rechecked in the function. |
| `list_biasharaone_members(text)` | Generated schema, then `pg_catalog` | Returns member identity, role, activity and branch assignments without password hashes. | PUBLIC execute revoked; explicit runtime/test grant; actor must equal `app.user_id`. |
| `manage_biasharaone_member(text,text,text,text,text,text,boolean,text[],boolean)` | Generated schema, then `pg_catalog` | Creates a same-business user or updates role/activity/branch assignments; blocks self-change, cross-business/inactive branches and removing the last active owner; appends an audit record. | PUBLIC execute revoked; explicit runtime/test grant; function rechecks persisted owner role and actor identity. |

Migration `0004` rebinds business and branch access helpers to the current transaction's business and user context, preventing arbitrary cross-tenant membership probes. Migration setup uses `format()` only for schema-qualified object creation and fixed function/table names. Live restricted-role assertions verify all 36 current security-definer function owners, fixed `search_path`, no PUBLIC EXECUTE, and explicit app execution grants. No migration-created views or set-returning security-definer functions exist.

The role provisioning script documents production function ownership and narrow `EXECUTE` grants, but it has not been run against any production or Cloud database. Production ownership and grants remain unverified.

## Migration reliability report

The migration runner uses a session advisory lock, SHA-256 checksums, an explicit applied-migration ledger, and a transaction containing both each migration and its ledger insert. Migrations are applied by the explicit initializer/migration command, not normal API startup.

The live PostgreSQL 18.7 integration suite passed these reliability cases:

- Migration failure after DDL: transaction rolled back; failed ledger row and created table were absent.
- Retry after fixing the failed migration: succeeded; a subsequent repeat applied nothing.
- Modified historical migration: rejected by checksum comparison; no historical migration file was changed.
- Concurrent migration runners: serialized; the migration was applied once and the second runner observed it as complete.

No process-kill/network-interruption fault injection or production lock contention test was performed.

## Backup and restore report

The integration suite used PostgreSQL 18 `pg_dump` and `pg_restore` against an isolated per-run test schema and a synthetic single-tenant dataset. The schema was restored in place only after archiving it. The suite compared index, constraint, RLS and policy counts; verified restored migration history; read the restored business/branch/product/inventory record as the restricted app role; and verified app ACLs remained while ledger access remained denied.

**Result:** isolated schema restore test passed as part of the PostgreSQL 18.7 integration suite. No production data was used.

This was not a full database/cluster restore. The archive was not encrypted, global role definitions were not backed up, and restore into a separate PostgreSQL instance was not possible with the restricted test setup. No Supabase Cloud project was accessed; Cloud backup/restore is unverified. Production backup scheduling, encryption/key management, dedicated backup-role provisioning, separate-instance recovery, financial reconciliation, and RPO/RTO evidence remain outstanding.

## Prioritized unresolved risks

1. **HIGH — Production backup/restore is not ready.** The test proves only a disposable same-database schema restore; no encrypted, separate-instance or Cloud restore has been demonstrated.
2. **HIGH — Production database roles and grants are not applied or verified.** Role ownership and permissions are proven only in local disposable integration schemas; production migration/runtime/backup role ownership and grants need an approved deployment process.
3. **MEDIUM — Production email provider is not configured or tested.** Development/test captures messages in memory and does not deliver email. The HTTPS adapter's acceptance behavior is not recipient-delivery proof.
4. **MEDIUM — Multi-business membership and active-business selection remain incomplete.** Existing users remain single-business; invitation scope is limited to the intended current business.
5. **MEDIUM — Desktop workflow end-to-end automation is absent.** The desktop auth/recovery screens typecheck and build, but are not exercised by browser/renderer automation.
6. **MEDIUM — Live RLS assertions are representative, not exhaustive.** All 67 application tables pass catalog/policy checks; row-level isolation assertions focus on representative tenant/branch workflows.
7. **MEDIUM — Cloud restore, encrypted archive/key recovery, role-global recovery, and process-interruption migration tests remain unverified.**

## Test evidence

Latest commands:

- `npm run test:postgres -w @biasharaone/api` — **24 passed** against local PostgreSQL 18 using the restricted application role, including migration checksum, RLS/ACL, token rotation, reset transaction rollback and session invalidation checks.
- `npm test -w @biasharaone/api` — **62 passed** across the API suite.
- `npm run typecheck` — passed for API and desktop.
- `npm run build` — passed for API and desktop.
- A read-only local connection as `biashara_test_app` confirmed PostgreSQL 18.7, `rolsuper=false`, and `rolbypassrls=false`. The public test schema has no recovery table; protected-table denials were verified in the disposable migrated schemas used by the integration suite.

The normal API health endpoint was not probed in this run because `POSTGRES_RUNTIME_URL` is unset. No production data was changed or deployed, and PostgreSQL 9.5 was not accessed. Historical MongoDB runtime statements elsewhere in this older audit were superseded by the PostgreSQL-only migration status.
