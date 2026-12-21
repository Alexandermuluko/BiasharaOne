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

## Automatic draft saving

The desktop shows draft recovery status and the last successful save time. POS carts, product forms, catalogue-import reviews, purchase-order forms, receiving forms, stock-count inputs, supplier-return and settlement forms, customer/supplier forms, repayment/refund/payment forms and tax settings are saved to PostgreSQL after a short debounce and restored for the same signed-in user and branch. A POS draft is never a completed sale.

Checkout, held-bill creation, purchase-order creation, goods receiving, inventory adjustments/count starts, refunds, customer repayments and supplier settlements remain explicit actions. Before submitting these idempotent operations, the app persists the pending key; if that save fails, the operation is not sent. Purchase-order creation retries reuse the persisted logical operation key and PostgreSQL returns the same committed order for the same payload, while a reused key with a different payload is rejected. Completed forms are reset where appropriate, while committed transaction records remain authoritative.

## Reports and product analytics

Open **Reports** and choose a date preset or custom range, branch, chart grouping, and optional product/category filters. Report date boundaries use the `Africa/Nairobi` time zone. Product tables can be sorted by refund-adjusted quantity, net sales revenue, average selling price, or gross margin, and the reports can be exported as CSV or printed to PDF.

- **Gross sales** are the recorded sale total before discounts. These totals include tax; tax is also shown separately.
- **Sales after discounts** are the completed sale totals after discounts. **Net sales after refunds** subtract refunds recorded in the selected period. Both remain tax-inclusive, and neither is net profit.
- Cash and M-Pesa collections include confirmed payments only and are reduced by confirmed payment reversals. Pending M-Pesa requests are not collections. Customer credit, repayments, and outstanding balances are reported separately.
- Product ranking groups use refund-adjusted quantities: high is the top 25% percentile, moderate is the middle 50%, and low is the bottom 25% among products with sales. Products with no sales are a separate group; the selected branch and period determine the ranking.
- Gross margin is unavailable when valid sale-time cost data is missing or a sale-wide discount prevents reliable allocation. The app does not estimate or fabricate costs, inventory performance, or profit.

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

Restore requires a separately configured `POSTGRES_RESTORE_URL` for an explicitly pre-created, empty database on the same local PostgreSQL server, plus `POSTGRES_RESTORE_AUTHORIZED_DATABASE` matching that target exactly. The routine restore credential should be a dedicated non-superuser target/schema owner; the current workflow uses `pg_restore --no-owner --no-acl` and reconfigures runtime/migration access afterward. It refuses to overwrite a populated database or restore to the source database name. The restore credential is used only by the explicit command and must not be used by the API. After restoring, the command verifies migrations, runtime readiness and inventory-to-movement reconciliation. Review the restore evidence before changing the API URLs to use the restored target. See [backup and recovery limits](docs/biasharaone/DATABASE_BACKUP_AND_RECOVERY.md).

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
