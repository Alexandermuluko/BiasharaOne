# Local PostgreSQL Deployment

## Requirements

- PostgreSQL 18 native Windows service.
- Loopback or LAN-restricted API connection.
- Dedicated migration, runtime and backup roles provisioned from [POSTGRESQL_TRUSTED_AUTH_AND_ROLES.md](./POSTGRESQL_TRUSTED_AUTH_AND_ROLES.md).
- Local backup job and encrypted storage.
- Firewall rules preventing database access from browser or arbitrary LAN clients.

## Environment variables

```text
DATABASE_PROVIDER=postgresql
BIASHARAONE_EDITION=local
POSTGRES_MIGRATION_URL=postgresql://biasharaone_migration_admin:<secret>@127.0.0.1:5432/biashara_local
POSTGRES_RUNTIME_URL=postgresql://biasharaone_runtime:<secret>@127.0.0.1:5432/biashara_local
POSTGRES_BACKUP_URL=postgresql://biasharaone_backup:<secret>@127.0.0.1:5432/biashara_local
POSTGRES_EXPECTED_DATABASE=biashara_local
POSTGRES_SCHEMA=public
POSTGRES_SSL_MODE=disable
NODE_ENV=production
API_HOST=127.0.0.1
API_PORT=4310
```

These are separate secrets; `POSTGRES_BACKUP_URL` is consumed only by a separately operated backup job. Database credentials stay in an approved protected server-side environment and are never placed in Electron renderer configuration or source.

`POSTGRES_SCHEMA` selects the one application schema for both migrations and runtime. It defaults to `public`; set the same value for every command and process using this database. Never point the normal runtime at generated `biasharaone_test_*`, `biasharaone_backup_*`, `biasharaone_concurrent_*` or `biasharaone_migrations_*` schemas. Those names are reserved for isolated integration-test artifacts.

## Operation

- Run `npm run db:init-local -w @biasharaone/api` for repeatable migration application and runtime-role verification. The initializer applies migrations through `POSTGRES_MIGRATION_URL`, grants the configured runtime role only the application table and security-definer function access it needs (excluding identity tables and migration metadata), then verifies the grants and schema using the restricted `POSTGRES_RUNTIME_URL`.
- The explicit initializer never drops or overwrites a database and will refuse mismatched migration/runtime database names.
- Normal API startup never applies migrations automatically. It uses only `POSTGRES_RUNTIME_URL` and verifies the configured schema's migration ledger, checksums and runtime-role readiness before listening.
- If startup reports that the migration verification function is missing, do not copy it from another schema or change the runtime schema to an integration-test schema. Confirm the intended database and `POSTGRES_SCHEMA`, then run the reviewed initializer with the authorized migration role.
- LAN terminals connect only through the local business API.
- Preserve PostgreSQL 9.5 on separate installations without migration or service changes.
