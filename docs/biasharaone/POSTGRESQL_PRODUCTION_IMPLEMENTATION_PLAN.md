# PostgreSQL 18 Production Implementation Plan

## Goal

Establish PostgreSQL 18 as the canonical relational foundation for BiasharaOne Local and Cloud without changing MongoDB runtime behavior or migrating production data.

## Constraints

- MongoDB repositories and normal MongoDB startup remain unchanged.
- PostgreSQL 9.5 and all production databases remain untouched.
- PostgreSQL test database: `biashara_test` on loopback port `55432`.
- Restricted runtime assertion role: `biashara_test_app`, `NOSUPERUSER`, `NOBYPASSRLS`.
- Setup-only test role: `biashara_test_admin`, `NOSUPERUSER`, `NOBYPASSRLS`.
- No credentials or passwords enter source, chat output, logs, or Electron.
- Forward-only migrations only.
- No normal application startup migration.

## Phase A - Security and test foundation

1. Add migration `0002_security_context_and_scope.sql`.
2. Replace tenant-only RLS behavior with a tenant-plus-user-plus-branch security context.
3. Add a trusted `set_biasharaone_context` database function that verifies the business membership and branch assignment for the supplied authenticated user.
4. Preserve tenant-only visibility for business-wide tables and require branch context for branch-owned tables.
5. Prevent missing or unknown tenant, branch, and user context.
6. Add non-transaction-boundary pool helpers and verify context and transaction state before commit.
7. Split integration setup and assertions into `POSTGRES_TEST_ADMIN_URL` and `POSTGRES_TEST_URL`.
8. Add positive and negative tenant/branch read and write tests and pooled-client reuse tests.
9. Verify PostgreSQL 18 identity, migrations, checksum, repeat execution, advisory locking, rollback, RLS, and restricted-role privileges.

## Phase B - Canonical domain coverage

1. Add normalized category, role/permission, membership, expense/cash, credit/payables, audit, outbox/inbox, and licensing records in forward migrations.
2. Preserve existing text/stable UUID identifiers and integer minor currency units.
3. Add cross-business and cross-branch foreign-key composition.
4. Add required RLS policies and branch predicates to every new tenant-owned table.
5. Document canonical ownership and write invariants.

## Phase C - MongoDB to PostgreSQL migration

1. Implement a dry-run/replayable importer after domain parity is complete.
2. Preserve Mongo record IDs, timestamps, document snapshots and idempotency keys.
3. Validate counts, relationships, stock balances, sales totals, refunds and outstanding returns.
4. Export a reconciliation report and require explicit operator approval.
5. Do not execute against production data during this implementation.

## Phase D - Authentication and runtime

1. Add PostgreSQL-backed identity repositories only after foundation tests pass.
2. Use server-controlled `set_biasharaone_context` calls after login/session verification.
3. Add password-reset, session-lifecycle, rate-limit and audit implementations.
4. Keep MongoDB repositories available until a controlled cutover.

**Current progress:** The existing MongoDB authentication middleware now establishes an opaque trusted principal for future PostgreSQL transactions, and active business/branch records are checked during Mongo authentication. The PostgreSQL wrapper is exercised through the middleware and restricted database role in integration tests. PostgreSQL-backed identity, repository wiring, and runtime cutover remain unimplemented; this is preparation only.

## Acceptance gate

Do not report the foundation complete until PostgreSQL 18 migrations and restricted-role tenant/branch tests pass, pooled connections demonstrate context isolation, MongoDB tests remain intact, typecheck/build pass, and the current PostgreSQL 9.5 installation remains unchanged.
