# BiasharaOne Local PostgreSQL Recovery Drill

## Preparation status

The repository now contains an authorized-execution provisioning plan in
[BACKUP_RESTORE_PREREQUISITES.sql](BACKUP_RESTORE_PREREQUISITES.sql) and an
expanded [DATABASE_BACKUP_AND_RECOVERY.md](DATABASE_BACKUP_AND_RECOVERY.md).
This is preparation documentation only. It does not provision roles/databases,
apply migrations or execute backup/restore.

**Run:** 2026-12-16 22:31 (+03:00)
**Branch/commit:** `feature/encrypted-local-postgres-backups` / `a456331bebe43b6a38c7937f0fb8d41bb43958b2`
**Verdict:** **NOT OPERATIONALLY ACCEPTED — independent database restore not performed**

## Summary

The encrypted archive unit tests and the existing isolated-schema backup/restore integration test pass. The test database is PostgreSQL 18.7 and the installed `pg_dump`/`pg_restore` tools are also 18.7.

The requested operational drill could not safely proceed. `POSTGRES_BACKUP_URL` and `POSTGRES_RESTORE_URL` are absent from both the project `.env` and the current process environment. The configured test administrator connects to `biashara_test` as a non-superuser with `CREATEDB=false`, `CREATEROLE=false`, and `BYPASSRLS=false`. The dedicated BiasharaOne backup/migration/runtime role names were not present on that server. No approved role-administration or restore-only administrator credential was available. No database or role was created, no backup/restore passphrase was entered, and no existing database was dropped or overwritten.

The current result is partial test evidence only. It is not evidence that the CLI can produce a complete backup or recover a separate database.

## Environment and credentials

| Check | Result | Evidence |
|---|---|---|
| Node.js | **PASS** | `node --version`: `v24.13.1`. |
| Docker | **Unavailable** | `docker` command was not available. PostgreSQL was already running locally, so the existing server was used for the explicitly isolated integration test. |
| PostgreSQL server | **PASS, read-only** | Test administrator connected to database `biashara_test`; server version `18.7`. |
| `pg_dump` / `pg_restore` | **PASS** | Both installed tools report PostgreSQL `18.7`, matching the server. |
| `POSTGRES_TEST_ADMIN_URL` / `POSTGRES_TEST_URL` | **Configured** | Used only by the project's disposable-schema integration suite. No URL values were printed. |
| `POSTGRES_BACKUP_URL` / `POSTGRES_RESTORE_URL` | **BLOCKED** | Absent from `.env` and process environment. |
| Test administrator privileges | **Insufficient for provisioning** | Connected role is not superuser, cannot create databases or roles, and does not bypass RLS. |
| Required dedicated roles | **Not provisioned** | The exact role names in the role-provisioning script were absent on this PostgreSQL server. The test administrator cannot create them. |

### Role requirements reviewed

- **Backup role:** dedicated `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `BYPASSRLS`; read-only `SELECT` on the application and identity tables, migration ledger, and sequences. It must remain separate from runtime and migration credentials and must never be used by the API.
- **Runtime role:** dedicated restricted role, `NOBYPASSRLS`, no database/role creation or DDL rights, and only the documented application grants.
- **Migration role:** separate from runtime and backup, with only the schema privileges required for reviewed migrations.
- **Restore role:** routine restore should use a dedicated non-superuser role
  that is the target database and required-schema owner. The CLI uses
  `pg_restore --no-owner --no-acl` and reconfigures runtime/migration access.
  Privileged extensions or cluster objects remain an exceptional DBA procedure.
- The provisioning SQL creates/normalizes global PostgreSQL roles and intentionally does not set passwords. It must only be run with an approved database/role-administration account after confirming that its fixed role names will not alter roles used by another database.

No credential was configured or changed during this run. Passwords and passphrases were not requested, entered, logged, or exposed.

## Checks actually run

| Check | Result | Evidence / limits |
|---|---|---|
| Canonical `npm test` | **PASS**, exit `0` | 49 passed, 24 skipped; 7 test files. PostgreSQL integration tests are opt-in. |
| Full opt-in PostgreSQL foundation suite | **PASS**, exit `0` | 29 passed after credit-limit conflict and credit-refund accounting fixes; no backup/restore credential was used in this suite. |
| Focused isolated-schema backup/restore test | **PASS**, exit `0` | 1 passed, 28 skipped; command duration 21.25 seconds, Vitest duration 17.76 seconds. It restored into the same disposable schema, not a separate database. |
| Wrong passphrase / modified archive / existing archive destination / short passphrase unit cases | **PASS** | Included in the passing canonical test suite. These test archive-library behavior, not an interactive CLI restore. |
| Windows temporary-file permission probe | **PARTIAL PASS** | A synthetic temporary directory and file were created with the same `mkdtemp` and `mode: 0o600` pattern as the restore implementation. The file had three ACL entries; no read-allow ACE was found for Everyone, Authenticated Users, or BUILTIN Users. The synthetic probe file/directory were removed. The actual CLI restore temporary dump was not created. |
| Integration test schema cleanup | **UNVERIFIED** | After the runs, 11 schemas matching the integration suite's exact random-schema naming pattern existed in `biashara_test`. No pre-run count was taken, so their origin cannot be attributed. None were removed; no database or schema with uncertain provenance was altered. |

The focused test exercises a single synthetic business and branch, an encrypted archive, a same-schema restore, selected index/constraint/policy/RLS/migration counts, and restricted test-role access to the restored business. Its `pg_dump` uses `--enable-row-security` with one test context. It does **not** prove that the CLI's dedicated `BYPASSRLS` role exports every tenant.

## Requested checks not completed

| Requested verification | Status | Why |
|---|---|---|
| Provision and authenticate dedicated backup/restore credentials | **BLOCKED** | No backup/restore URLs; available test administrator lacks `CREATEROLE`, `CREATEDB`, and restore-level privilege. |
| Create separate disposable source and empty target databases | **NOT RUN** | No safe database-creation credential. The current test database was not repurposed as a source/target pair. |
| Seed multiple businesses and branches in the source database | **NOT RUN** | Requires the separate source database and approved writer/admin setup. |
| Create a complete CLI encrypted backup | **NOT RUN** | No `POSTGRES_BACKUP_URL`; therefore the dedicated `BYPASSRLS` backup role could not be exercised. |
| Restore into a separate pre-created empty database | **NOT RUN** | No restore-only administrator URL or separate target database. |
| Verify restored records, indexes, constraints, functions, RLS policies and migration readiness | **PARTIAL** | Selected schema-level metadata and readiness-related checks passed in the existing same-schema test; no independent database restore occurred. Functions were not separately counted by that test. |
| Verify restored access with the production-style restricted runtime role | **PARTIAL** | Existing test used `biashara_test_app` against the same restored schema, verified business/inventory read and migration-ledger denial. It did not use the Local runtime role against a separate restored database. |
| Verify cross-business isolation in restored data | **NOT RUN** | The backup-specific restore fixture contained one business and one branch. |
| Reject wrong passphrase and corrupted archive | **PASS, unit level** | Archive unit tests cover both; no CLI-level restore was attempted. |
| Reject populated target and protect source database | **NOT exercised** | Source contains checks for source-name equality and target objects, but there was no safe target/admin credential to test those guards live. |
| Verify actual Windows plaintext-dump ACL and cleanup | **PARTIAL** | Synthetic ACL/cleanup probe passed; the restore CLI's own decrypted `verified.dump` was not created or cleaned up in a real restore. |
| Measure backup and restore duration | **NOT MEASURED** | No CLI backup or separate restore ran. The 21.25-second focused test duration includes test setup, migrations, backup, same-schema restore, and teardown; it is not an RTO measurement. |

## Source-level observations

- The backup CLI requires distinct backup, runtime, and migration roles on the same local server and database. It verifies the backup role is not superuser and does have `BYPASSRLS`, verifies PostgreSQL 18, verifies migrations, and invokes `pg_dump --format=custom` without row filtering. With the documented read-only grants and actual `BYPASSRLS` attribute, this is designed to include RLS-hidden tenant data; that behavior remains unverified against the required role.
- The restore CLI checks the manifest source database name and explicit authorization,
  refuses a non-empty target based on non-system relation objects, verifies the
  archive before restore, uses `pg_restore --no-owner --no-acl --exit-on-error
  --single-transaction`, reconfigures runtime/migration access, then checks
  migrations/readiness and inventory reconciliation.
- The restore target emptiness check and source-protection checks were inspected but not exercised against separate databases. The target check is code-level evidence, not a successful negative test.
- Restore creates a unique temporary directory and a `verified.dump` file with `wx` and mode `0o600`; cleanup is in a `finally` block. Windows ACL inheritance and cleanup of the actual CLI-created plaintext file remain unverified.

## Outstanding steps to complete the drill

1. Through an approved local PostgreSQL role administrator, provision the dedicated backup role and required application roles on a **new disposable test PostgreSQL server or explicitly approved test instance**, after checking for global role-name conflicts. Do not use the current business database for this.
2. Provision a restore-only administrator credential separately; do not use it as an API or normal application credential.
3. Configure `POSTGRES_BACKUP_URL` and `POSTGRES_RESTORE_URL` locally without placing secret values in chat, source control, or command arguments. Keep runtime and migration URLs separate.
4. Create two uniquely named empty databases only after confirming neither exists. Apply migrations to the source with the migration role; seed at least two businesses and multiple branches, including rows hidden from ordinary RLS contexts.
5. Run the actual encrypted backup CLI and record elapsed backup time. Restore to the separately pre-created empty target using the actual CLI and record elapsed restore time.
6. Compare source/target row counts and schema metadata, including routines/functions; verify migration checksums, indexes, constraints, all RLS flags/policies, and runtime-role grants.
7. With the restricted runtime role, verify positive reads within each business and negative cross-business/branch reads and writes. Confirm the backup contains all seeded businesses despite forced RLS.
8. Exercise CLI rejection for wrong passphrase, corrupted archive, a populated target, and the source database. Verify rejection occurs before existing data can be changed.
9. Inspect the actual restore temp directory/file ACLs during the restore and confirm plaintext removal after both successful and failed restore attempts.
10. Investigate any random-test-named schemas with an operator who can establish provenance; they were deliberately left untouched. The POS 400/409 credit-limit and credit-refund accounting regressions are now covered and pass in the 29-test PostgreSQL suite.

**Acceptance gate:** keep backup/restore marked **NOT ACCEPTED** until a full encrypted CLI backup has been restored into a separate empty database and all data, security, cleanup, and recovery checks above pass.
