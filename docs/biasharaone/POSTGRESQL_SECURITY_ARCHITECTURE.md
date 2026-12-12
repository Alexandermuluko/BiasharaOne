# PostgreSQL Security Architecture

## Database roles

| Role | Purpose | Required attributes |
| --- | --- | --- |
| Database owner | Own database objects and delegate schema ownership | No application login, `NOSUPERUSER`, `NOBYPASSRLS` |
| Migration role | Create/alter forward-only objects and record migrations | `NOSUPERUSER`, `NOBYPASSRLS`, schema create on approved migration schema |
| Restricted runtime application role | Execute business operations | `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, no DDL |
| Backup role | Run approved backup/export operations | `NOSUPERUSER`, least-privilege read/export capability |
| Restricted integration role | Run isolated tenant/branch assertions | `NOSUPERUSER`, `NOBYPASSRLS`, random test schema only |

The test administrator and test application roles already exist locally. The test administrator must not retain `CREATEDB` or `CREATEROLE` after test setup unless a separately documented provisioning process requires those attributes.

## Tenant and branch context

The API must derive context from authenticated server state, not request-selected tenant or branch fields. `set_biasharaone_context(business_id, branch_id, user_id)` verifies:

- the user exists, is active and belongs to the business;
- the branch exists and is active;
- the user has an explicit assignment to the branch.

Context uses transaction-local PostgreSQL custom settings. The pool helper verifies business, branch and user context before commit and rejects callback attempts to issue `COMMIT`, `ROLLBACK` or `END`.

## RLS

All tenant-owned tables are `FORCE ROW LEVEL SECURITY`.

- Business-wide tables require a matching business and active membership.
- Branch-owned tables require matching business and branch plus membership.
- The restricted application role cannot grant itself privileges or bypass RLS.
- Missing or invalid context produces no tenant rows or denied writes.

RLS is a defense in depth. It does not replace API role, permission and branch authorization.
