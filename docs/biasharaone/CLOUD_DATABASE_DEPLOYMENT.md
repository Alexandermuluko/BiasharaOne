# Cloud PostgreSQL Deployment

## Environment variables

```text
DATABASE_PROVIDER=postgresql
BIASHARAONE_EDITION=cloud
POSTGRES_MIGRATION_URL=
POSTGRES_RUNTIME_URL=
POSTGRES_BACKUP_URL=
POSTGRES_EXPECTED_DATABASE=
POSTGRES_SSL_MODE=require
POSTGRES_CA_CERT=
```

Use separate credentials and secret values for development, testing, staging and production. Never reuse test credentials.
Cloud startup refuses to start unless runtime and migration URLs are configured and TLS is required. Runtime credentials must be restricted and migration credentials must not be available to the runtime repository pool.

## Supabase baseline

- Managed PostgreSQL 18-compatible service.
- TLS-required server connections.
- Shared tenant-aware business schema initially.
- RLS plus API role/branch authorization.
- Privileged keys remain server-only.
- Separate control-plane database/store for platform records.
- Managed backups/PITR plus restore drills.

## Cutover

1. Complete PostgreSQL repository parity.
2. Restore an encrypted pre-cutover backup.
3. Run the restartable import in dry-run mode.
4. Reconcile counts, stock, sales and reversals.
5. Obtain explicit operator approval.
6. Switch only the production API provider.
7. Retain MongoDB and rollback evidence for the observation period.
