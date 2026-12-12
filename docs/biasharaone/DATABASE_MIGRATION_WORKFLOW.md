# BiasharaOne Database Operations and Completion Workflow

## Current database decision

PostgreSQL is the only supported application database for Local and Cloud editions. The API requires `POSTGRES_RUNTIME_URL`; migrations use the separate `POSTGRES_MIGRATION_URL`. Runtime credentials remain in the API process, and tenant/branch authorization is enforced by the API and PostgreSQL row-level security (RLS).

No MongoDB runtime, driver, provider switch, or importer is part of the application. Historical design and audit documents may mention MongoDB to explain earlier project decisions; they are not current setup instructions.

## Completion gates

| Area | Current status | Remaining gate |
| --- | --- | --- |
| PostgreSQL schema and migrations | Implemented through migration `0028`; migrations are versioned, checksummed, and applied explicitly. | Continue running the restricted PostgreSQL integration suite for schema changes. |
| Runtime identity and authorization | PostgreSQL authentication, sessions, RLS, branch context, invitations, recovery, and custom-role checks are implemented. | Multi-business membership and active-business selection are not implemented; users currently belong to one business. |
| Business workflows | PostgreSQL repositories cover catalogue, parties, inventory, purchasing, receiving, returns, transfers, POS, register shifts, refunds, and held sales. | Review product requirements for remaining variants, reports, exports, provider-backed payments, and other features before claiming full product parity. |
| Local operations | Local PostgreSQL initialization and restricted-role verification are implemented. | Windows PostgreSQL service installation/packaging, independent encrypted backups, restore drills, retention, and measured RPO/RTO remain. |
| Cloud operations | Server-side PostgreSQL TLS configuration and tenant-aware schema foundations exist. | Managed-Cloud provisioning, production secret integration, monitoring/retention, and live acceptance remain. |
| External delivery and payments | Email and payment provider interfaces exist; development email captures messages and payment callbacks are simulated. | Configure and verify real providers, credentials, callback signatures, retries, and reconciliation before enabling production delivery or payments. |
| Synchronization and release | Database outbox/inbox foundations exist. | No completed synchronization transport, conflict/replay recovery, or controlled release pilot is claimed. |
| Runtime lifecycle and desktop acceptance | API, Electron desktop, build, and PostgreSQL integration checks are available. | Add process-level startup/shutdown failure tests and automated desktop end-to-end coverage. |

These are separate gates. Passing a build or a database integration suite does not establish production readiness, data migration, backup recovery, or Cloud acceptance.

## Verification commands

Run from the project root:

```powershell
npm run typecheck
npm run build
npm test
$env:POSTGRES_INTEGRATION_TESTS = '1'
npm run test:postgres -w @biasharaone/api
```

PostgreSQL integration tests require the configured disposable test database and restricted test role. They create uniquely named schemas and must not be pointed at production. Use `npm run db:init-local -w @biasharaone/api` only with the intended local database and the authorized migration credentials.

## Data safety and operational rules

1. Keep schema changes forward-only. Never edit an applied migration; add a new numbered migration.
2. Never apply DDL or repair grants through the runtime role.
3. Keep secrets in protected server-side environment configuration; commit only blank example variables.
4. Do not migrate, overwrite, or restore production data without an independently verified backup and explicit operator approval.
5. Preserve stable identifiers, timestamps, document snapshots, idempotency behavior, audit records, and tenant/branch ownership in any future import or restore workflow.
6. Require isolated restore and reconciliation evidence before declaring backup recovery complete.
7. Do not claim production readiness until Local offline operation, Cloud isolation, provider behavior, and recovery procedures have been independently verified.

## Related status documents

- [PostgreSQL-only migration status](../../POSTGRESQL_ONLY_MIGRATION_STATUS.md)
- [PostgreSQL cutover checklist](./POSTGRESQL_ONLY_CUTOVER_CHECKLIST.md)
- [Local PostgreSQL deployment](./LOCAL_DATABASE_DEPLOYMENT.md)
- [Cloud PostgreSQL deployment](./CLOUD_DATABASE_DEPLOYMENT.md)
- [Database backup and recovery](./DATABASE_BACKUP_AND_RECOVERY.md)
