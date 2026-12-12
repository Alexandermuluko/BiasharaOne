# Database Role and Permission Matrix

| Operation | Migration admin | Runtime role | Backup role | PostgreSQL test app |
| --- | --- | --- | --- | --- |
| Create/drop database objects | Yes, in the migration schema | No | No | No |
| Apply migrations | Yes, explicit CLI only | No | No | No |
| Read business rows | Migration maintenance | RLS-scoped table allowlist | SELECT across all tables for complete backups | RLS-scoped in random schema |
| Write business rows | Migration only | SELECT/INSERT/UPDATE on explicit domain-table allowlist; DELETE only product images | No | DML in random schema |
| Read users, branch assignments, sessions, setup | Migration maintenance | No direct access; policy helpers only | SELECT for backup | No direct access; policy helpers only |
| Read migration ledger | Migration maintenance | No | SELECT for backup | No |
| Set tenant/branch context | No normal runtime use | Execute context/access functions only | No | Execute functions in test schema |
| RLS bypass | No | No (`NOBYPASSRLS`) | Yes, dedicated backup-only role | No (`NOBYPASSRLS`) |
| Create database / roles | No global `CREATEDB`/`CREATEROLE` | No | No | No |
| Create schema objects | Public schema migration privileges | No | No | No |

The migration administrator, runtime app and backup operator are separate credentials. The migration and runtime roles are `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, and `NOCREATEROLE`. The backup role is `NOSUPERUSER` and read-only but must have `BYPASSRLS` for complete logical exports because RLS is forced on business tables. It is not an API credential and must be restricted to the backup process/operator. Do not grant the runtime role table ownership or membership in privileged roles.

The role setup script is [provision-roles.sql](../../apps/api/scripts/postgres/provision-roles.sql); its procedure and limitations are in [POSTGRESQL_TRUSTED_AUTH_AND_ROLES.md](./POSTGRESQL_TRUSTED_AUTH_AND_ROLES.md). It is not yet executed or production-verified.

Application business roles remain authoritative for API actions:

- owner
- branch_manager
- cashier
- inventory_officer
- accountant
- auditor

Database RLS provides tenant and branch boundaries; API permissions provide action and UI authorization.
