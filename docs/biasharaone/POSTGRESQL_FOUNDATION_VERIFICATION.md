# PostgreSQL 18 Foundation and Workflow Verification

The verified migration set now runs through `0019_postgres_auth_progressive_delay_hardening.sql`. Migrations are forward-only; applied files were not edited.

## Test target

- Host: `localhost`
- Port: `55432`
- Database: `biashara_test`
- PostgreSQL: 18.7
- PostgreSQL 9.5: untouched
- Security assertions: restricted integration roles only

## Role configuration

An authorized DBA may remove unnecessary test-admin privileges with:

```sql
ALTER ROLE biashara_test_admin
  LOGIN
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOBYPASSRLS;

ALTER ROLE biashara_test_app
  LOGIN
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOBYPASSRLS;

REVOKE ALL ON DATABASE biashara_test FROM biashara_test_app;
GRANT CONNECT ON DATABASE biashara_test TO biashara_test_app;
GRANT CONNECT ON DATABASE biashara_test TO biashara_test_admin;
```

The test administrator receives schema creation and migration ownership at run time. The test application role receives schema usage and table-specific grants in each random test schema. Stock movements and audit logs are append-only for the runtime role; the migration ledger and identity tables are excluded.

Do not execute these commands against PostgreSQL 9.5 or a production database.

## Environment variables

Set credentials locally only. URL-encode password characters.

```powershell
$env:POSTGRES_TEST_ADMIN_URL = 'postgresql://biashara_test_admin:<encoded-password>@localhost:55432/biashara_test'
$env:POSTGRES_TEST_URL = 'postgresql://biashara_test_app:<encoded-password>@localhost:55432/biashara_test'
$env:POSTGRES_INTEGRATION_TESTS = '1'
```

Never place real passwords in `.env.example`, source or chat.

## Test command

From `BiasharaOne`:

```powershell
npm run test:postgres -w @biasharaone/api
```

The root package also has `npm test`; by default it runs existing unit tests and keeps opt-in integration suites skipped.

## Implemented verification coverage

- migration repeat execution;
- migration checksum tampering detection;
- failed migration rollback and safe retry;
- concurrent migration execution and advisory-lock serialization;
- per-table RLS enable/force/policy catalog assertion across all 58 application tables after migrations 0001–0019;
- request-scoped PostgreSQL repository creation and transaction-client reuse, rollback, pooled identity reset and concurrent cross-tenant/branch isolation;
- owner-authorized branch creation/update/activation/deactivation and member role/activity/branch assignment through restricted-role security-definer functions;
- restricted test/admin URL separation;
- isolated random test schema and cleanup;
- missing tenant and branch context;
- invalid tenant identity;
- cross-business reads, inserts, updates and deletes;
- cross-branch reads, inserts, updates and deletes;
- branch-scoped categories, audit logs and sync rows, including NULL-branch records;
- pooled connection reuse across businesses;
- no application-table views or set-returning security-definer functions;
- app-role denial for DDL and migration-ledger access;
- isolated schema backup and restore, including RLS policies, indexes, constraints and application grants.

## Tenant-context function resolution

The original function-resolution failure was caused by the security-definer functions being pinned to a `pg_catalog`-only `search_path`, while the migration-created functions and their relation references live in the per-run schema. Function lookup from that restricted path could not resolve the schema-local security functions.

Migration `0002` now creates the functions in `current_schema()` and pins each function to that generated schema followed by `pg_catalog`. The application transaction helper calls the context function explicitly as `"schema".set_biasharaone_context(...)`; it validates the schema identifier before quoting it. Migration `0004` replaces direct identity-table reads in RLS policies with schema-local security-definer checks, so the application role can have no direct user or branch-assignment table access. The restricted role receives `EXECUTE` on the four required functions and no schema `CREATE`.

Migration `0003` explicitly enables and forces RLS on the ten domain tables created by `0002`, and removes overlapping permissive business policies from branch-bearing nullable-branch tables. The `categories`, `audit_logs`, `sync_outbox`, and `sync_inbox` policies now allow branch-specific rows only in the selected branch; business-wide rows with `branch_id IS NULL` are available only to an active user assigned to the selected branch.

The authentication middleware now converts the current `AuthService` result into an opaque, process-local verified principal. The PostgreSQL transaction helper rejects plain user-shaped objects, derives business/user IDs only from this principal, and rejects an unassigned branch. The MongoDB auth service also checks that the business and all assigned branches still exist and are active. Opt-in PostgreSQL catalogue and inventory routes exercise the real Express middleware and restricted PostgreSQL role in integration tests; normal server startup remains MongoDB-backed.

The live integration test checks the context function’s fully qualified signature `(text, text, text)`, `void` return type, pinned function `search_path`, owner in the test environment, absence of PUBLIC execute, and app-role `EXECUTE` privilege. It also checks the effective schema and `search_path` for both migration-admin and restricted-app connections.

## Actual verification results

Results from the latest run against PostgreSQL 18.7 on `localhost:55432`, database `biashara_test`:

- `npm run test:postgres -w @biasharaone/api`: passed, 22 tests using the restricted application role.
- `npm test -w @biasharaone/api -- --no-file-parallelism --maxWorkers=1` with `POSTGRES_INTEGRATION_TESTS=1` and `MONGODB_INTEGRATION_TESTS=1`: passed, 66 tests across 6 files.
- After runtime-composition changes: default suite passed 60 tests with 13 opt-in skips; combined opt-in suite passed 73 tests across 8 files.
- `npm run typecheck`: passed for API and desktop.
- `npm run build`: passed for API and desktop.
- Admin and application roles: verified `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, and `NOCREATEROLE`.
- Migration repeat: passed; rerunning the migration runner returned no migrations to apply.
- Failed migration recovery: passed; failed DDL and its ledger entry rolled back, then the repaired migration applied.
- Concurrent migration runners: passed; the migration was applied once under the advisory lock.
- Historical checksum modification: passed; changed migration content was rejected.
- Table audit: all 58 application tables were verified RLS-enabled and FORCEd with one ALL-command policy; the migration ledger remains outside tenant RLS and is not granted to the app role.
- Tenant checks with the restricted app role: missing context denied, invalid identity rejected, cross-business reads hidden, cross-business inserts denied, and cross-business updates/deletes affected zero rows.
- Branch checks with the restricted app role: unauthorized branch reads hidden, inserts denied, and updates/deletes affected zero rows.
- Pool isolation: passed using a single-connection app pool; sequential transactions for two businesses see only their own rows, and a subsequent query without transaction context sees no business rows.
- Application DDL restriction: app role was denied `CREATE TABLE` in the generated schema.
- Ledger restriction: app role was denied reading `_biasharaone_schema_migrations`.
- Identity-table restriction: app role has no direct access to users or branch assignments and cannot self-assign a branch.
- Security-definer audit: all fourteen functions have fixed schema-plus-`pg_catalog` search paths, no PUBLIC EXECUTE, the expected migration owner, and explicit test-app execution grants. Four migration `0018` functions enforce owner identity, tenant/branch assignment and administrative audit history.
- Request-scoped repositories: passed concurrent cross-business/cross-branch request probes, unit-of-work rollback, transaction-client reuse, inactive-client rejection and connection identity reset.
- Branch/member administration: passed owner-only API authorization, branch activation/deactivation, member creation/login/role assignment, cross-business branch rejection, self-membership escalation rejection and audit history.
- Mongo auth integration: the actual auth middleware and Mongo-backed session service passed 2 tests against a loopback disposable test database, including invalid/expired sessions and inactive/revoked access.
- Inventory: restricted-role tests passed for concurrent/idempotent adjustments, fractional quantities and units, receiving replay/rollback, count reconciliation, low-stock thresholds, branch/tenant isolation, audit writes, and append-only privilege denial.
- Purchasing/transfer/settlement: restricted-role tests passed for transfer lifecycle and stock reconciliation, duplicate/concurrent receipt and dispatch, cancellation, rollback, supplier partial/full settlement and reversal, supplier-return approval/settlement/reversal, account statement balances, supplier history/product links, and approved over-receipt enforcement.
- Authentication: PostgreSQL setup and business registration return generic acceptance responses without issuing sessions; duplicate-email registration returns the same result and valid new users sign in afterward. Email ownership verification remains unconfigured.
- Backup/restore: an isolated per-run schema archive was restored into the same disposable schema; test data, index/constraint counts, RLS/policy counts, and app grants matched.
- Generated test schema: isolated per run and dropped by the test cleanup.
- PostgreSQL 9.5: untouched. MongoDB runtime: unchanged.

## PostgreSQL application composition preparation

- The API still starts MongoDB and has no PostgreSQL runtime pool call site. `POSTGRES_MIGRATION_URL` is used only by the explicit migration CLI; `POSTGRES_RUNTIME_URL` is read only by a factory that has no server caller. `POSTGRES_BACKUP_URL` is reserved for a separately operated backup job.
- `apps/api/scripts/postgres/provision-roles.sql` defines separate migration-admin, runtime, and backup roles. The backup role is read-only but has `BYPASSRLS` for complete logical exports; it must never be used by the API. Passwords are deliberately not set by the script. Production grants have not been applied or verified.
- The PostgreSQL runtime-composition path is implemented behind `DATABASE_PROVIDER=postgresql`; MongoDB remains the default. Remaining Cloud/Local packaging, provider-cutover approval and migration/reconciliation work are in [POSTGRESQL_APPLICATION_COMPOSITION_PLAN.md](./POSTGRESQL_APPLICATION_COMPOSITION_PLAN.md).
- Expired sessions and inactive business/branch access are covered by opt-in MongoDB integration tests; the 2-test auth suite passed with `MONGODB_INTEGRATION_TESTS=1` against an isolated loopback test database.

## Live PostgreSQL 18.7 acceptance

On 2026-12-03, PostgreSQL 18.7 was running locally on Windows with the existing restricted test roles. A disposable `biashara_live_acceptance` schema was created, migrations `0001`–`0019` were applied through the migration role, and restricted runtime grants were applied.

Observed live results:

- API startup with `DATABASE_PROVIDER=postgresql` listened only after migration/readiness verification.
- `/health` returned database `connected`.
- Setup, login, `/auth/me`, logout, product creation, inventory adjustment, register opening, POS checkout, branch creation and member creation succeeded over real HTTP requests.
- Migration `0019` was applied through the migration URL and the API relaunched against the current ledger successfully.
- Electron started with `BIASHARAONE_API_URL=http://127.0.0.1:4312`; the renderer returned HTTP 200 and an authenticated desktop window was observed.

Not observed:

- Full desktop workflow interaction, desktop relaunch session recovery or controlled desktop startup-failure presentation.
- Split/partial external payment callbacks or live provider integrations.
- Independent-instance encrypted backup/restore and Cloud managed-PostgreSQL operation.

## Remaining verification gaps

The current tests do **not** establish production readiness. The restore drill was a schema-level same-database test using one synthetic tenant, not a full cluster/database recovery. A global roles backup/restore, encrypted backup storage, an independent database/instance restore, Supabase Cloud restore, and formal RPO/RTO evidence remain unverified. The actual API remains MongoDB-backed; PostgreSQL repositories are only opt-in through `createApp` and have no normal server composition. Production role provisioning is documented but unexecuted. No production data was migrated and no PostgreSQL 9.5 database was accessed.
