# BiasharaOne

BiasharaOne is a PostgreSQL-only TypeScript business management platform with an Express API and Electron desktop client.

## Requirements

- Node.js 20.19+
- npm 10+
- PostgreSQL 18
- A restricted runtime role and a separate migration role

## Local setup

1. Copy `.env.example` to `.env`.
2. Configure `POSTGRES_RUNTIME_URL`, `POSTGRES_MIGRATION_URL`, `POSTGRES_EXPECTED_DATABASE` and `POSTGRES_SCHEMA`.
3. Apply migrations with:

```powershell
npm run db:migrate:postgres -w @biasharaone/api
```

4. Start the API and desktop:

```powershell
npm run dev
```

PostgreSQL is mandatory. The API refuses to start when the runtime role, schema, migration ledger or required migration checksums are not valid.

## Supplier orders and customer accounts

Create a supplier order from **Purchase orders**, approve it, then record the delivery through **Receive**. Stock is increased only for quantities that are received and committed.

Customers can be given a credit limit in **Customers & suppliers**. At POS, select the customer and choose **Charge to customer account** to record the sale as debt. The customer directory shows the branch balance and limit; record repayments there as cash or bank transfers. Payment reminders open a prefilled WhatsApp or email draft for review—the app does not send messages automatically.

## Registration cannot reach the API

If desktop registration reports that it cannot reach the API, check the API terminal: the API must finish its PostgreSQL startup checks before Electron can register an account. Configure non-empty `POSTGRES_MIGRATION_URL` and `POSTGRES_RUNTIME_URL` values in the project-root `.env` for the intended local BiasharaOne database and its restricted roles. Then run:

```powershell
npm run db:init-local -w @biasharaone/api
npm run dev
```

The initializer applies migrations and verifies runtime-role readiness; it does not create or reset a database. Keep database credentials in `.env` and do not put them in the desktop renderer.

## Database startup

Normal startup uses only `POSTGRES_RUNTIME_URL`. It verifies connectivity, role attributes, RLS, required schema objects and migration ledger checksums before opening the HTTP listener. Migration DDL is performed separately with `POSTGRES_MIGRATION_URL`.

Local runtime URLs must use loopback addresses. Cloud runtime URLs require `POSTGRES_SSL_MODE=require`.

## Local encrypted backup and restore

Backups use the dedicated `POSTGRES_BACKUP_URL` role and PostgreSQL 18 `pg_dump` tools. The backup archive is encrypted with AES-256-GCM; its passphrase is entered interactively and is never saved in `.env`, the archive manifest, or command-line arguments.

```powershell
npm run db:backup-local -w @biasharaone/api -- "D:\BiasharaBackups\biashara-local.b1pg"
npm run db:restore-local -w @biasharaone/api -- "D:\BiasharaBackups\biashara-local.b1pg"
```

Restore requires a separately configured `POSTGRES_RESTORE_URL` for an explicitly pre-created, empty database on the same local PostgreSQL server. It refuses to overwrite a populated database or restore to the source database name. The restore credential is used only by the explicit command and must not be used by the API. After restoring, the command verifies migrations, runtime readiness and inventory-to-movement reconciliation. Review the restore evidence before changing the API URLs to use the restored target. See [backup and recovery limits](docs/biasharaone/DATABASE_BACKUP_AND_RECOVERY.md).

## Commands

```powershell
npm test -w @biasharaone/api
npm run test:postgres -w @biasharaone/api
npm run test:postgres -w @biasharaone/api -- --testNamePattern="recovery tokens"
npm run typecheck
npm run build
```

Password recovery uses `POST /api/v1/auth/password-recovery/request` and `POST /api/v1/auth/password-recovery/confirm`. See [the authentication and recovery contract](docs/biasharaone/POSTGRESQL_TRUSTED_AUTH_AND_ROLES.md). The PostgreSQL integration suite uses the disposable test database and restricted role configured by `POSTGRES_TEST_ADMIN_URL` and `POSTGRES_TEST_URL`; do not point those variables at production.

## Security

- Runtime credentials stay in the API process.
- The desktop receives bearer sessions and branch headers only.
- PostgreSQL RLS and server-side authorization remain mandatory.
- Migration credentials are not used by normal application startup.
- No MongoDB runtime, driver or configuration is retained.

## Documentation

- [PostgreSQL cutover checklist](docs/biasharaone/POSTGRESQL_ONLY_CUTOVER_CHECKLIST.md)
- [Migration status](POSTGRESQL_ONLY_MIGRATION_STATUS.md)
- [Local PostgreSQL deployment](docs/biasharaone/LOCAL_DATABASE_DEPLOYMENT.md)
- [Cloud PostgreSQL deployment](docs/biasharaone/CLOUD_DATABASE_DEPLOYMENT.md)
- [Security and RLS audit](docs/biasharaone/POSTGRESQL_SECURITY_RLS_AUDIT.md)
