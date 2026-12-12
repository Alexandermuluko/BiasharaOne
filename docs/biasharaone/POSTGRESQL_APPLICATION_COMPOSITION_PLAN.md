# PostgreSQL Application Composition Plan

## Status and scope

This is the next-stage implementation plan, not a startup change. `apps/api/src/server.ts` continues to select MongoDB, and this work did not add a database switch, dual writes, data migration, or deployment.

The workflow repositories and APIs are opt-in. The desktop bridge now calls the relevant endpoints, but normal MongoDB startup does not implement these PostgreSQL-only settlement, transfer lifecycle, supplier-history, or over-receipt routes. Those endpoints must continue to report unavailable rather than falling back.

## Current composition observed in source

1. `server.ts` constructs `MongoClient` from `config.MONGODB_URI`, connects to `config.MONGODB_DATABASE`, constructs `MongoAuthService`, `MongoProductRepository`, `MongoPartyRepository`, `MongoInventoryRepository` and `MongoSalesRepository`, creates indexes, injects these singleton objects into `createApp`, then listens.
2. `config.ts` validates MongoDB URI/database, host/port and CORS only. It does not declare PostgreSQL runtime configuration.
3. `createPostgresRuntimePool()` reads `POSTGRES_RUNTIME_URL`, but no normal server code calls it. The migration CLI separately reads `POSTGRES_MIGRATION_URL`; startup does not apply migrations.
4. `PostgresAuthService` can use a PostgreSQL `Pool`. `createRequireAuthentication()` calls the injected `AuthService`, then `authenticateTrustedUser()` brands and freezes the authenticated identity. When the optional PostgreSQL factory is configured, the middleware resolves `X-Branch-Id` only after authentication and constructs request-local repositories.
5. `createApp()` retains its Mongo-compatible repository dependencies and accepts an optional `postgresRepositoriesForRequest` factory. Authenticated business routes resolve `res.locals.repositories` when present; otherwise the existing Mongo dependencies remain in use.
6. `createPostgresRequestRepositoryFactory()` builds product, party, inventory, sales and administration repositories from one process-owned pool and the middleware-verified user/branch. There is no global identity state and no per-request pool creation.
7. All PostgreSQL repositories can reuse a transaction client from `withPostgresRepositoryUnitOfWork()`. Clients are bound to exact business/user/branch/schema identity, checked for active lifetime, and rejected when used after release. Repository methods without a unit of work still establish their own authenticated transaction.
8. Therefore, constructing one PostgreSQL repository set at server startup remains unsafe. Request-scoped construction now exists for opt-in wiring, but normal startup still constructs Mongo repositories and does not inject the PostgreSQL factory.
8. Desktop stores the API token in the Electron main process and sends a selected branch header. The renderer does not receive database credentials. Current main-process branch selection initializes to the user's first assigned branch.

## Required implementation sequence for a later approved switch

### 1. Define explicit edition/runtime configuration

- Add a validated, server-only PostgreSQL configuration contract for Local and Cloud. Read secrets only in the API process; never expose URLs or credentials through preload, renderer state, health output, or logs.
- Use a restricted `POSTGRES_RUNTIME_URL` for normal requests. Keep `POSTGRES_MIGRATION_URL` and `POSTGRES_BACKUP_URL` separate, least-privileged, and unavailable to the runtime process.
- Local edition must provision/verify a local PostgreSQL service, create the database and roles through an explicit installer/maintenance path, and apply migrations before API readiness.
- Cloud edition must retrieve its runtime credential from the deployment secret manager, provision tenant/schema state through an administrative path, and apply migrations through a separately controlled migration job.
- Select PostgreSQL explicitly for the approved release. Do not retain an automatic Mongo fallback or dual-write path.

### 2. Establish migration and role prerequisites

- Run the forward-only migration runner through `0018` using the migration role before starting the API. Verify migration checksums and fail startup readiness if the required schema is missing or behind.
- Provision the runtime role using the restricted grants in `scripts/postgres/provision-roles.sql`; verify that it cannot access migration metadata, identity tables directly, or update/delete immutable ledger rows.
- Never execute DDL, role creation, or migration repair using the runtime connection.

### 3. Make repository construction request-context-aware

- **Implemented foundation:** optional `postgresRepositoriesForRequest` factory is called only after authentication and branch selection; request routes use its `res.locals` bundle. The default Mongo runtime remains unchanged.
- **Implemented transaction sharing:** `withPostgresRepositoryUnitOfWork()` passes one verified transaction client to all repositories and prevents nested transaction opening. The callback must not retain repositories after completion.
- When approving startup cutover, inject this factory using the process-owned PostgreSQL pool and a validated schema; inject `PostgresAuthService` as the active `AuthService`.
- Before the cutover, add pool and request lifecycle shutdown handling in `server.ts`, readiness checks, schema migration verification, Local/Cloud configuration, and branch selection UI.
- Do not accept `businessId`, `userId`, actor ID, source branch or destination branch as trusted values from the renderer. The route derives actor/business/source context from the verified principal and selected branch; destination is separately checked against assigned, active branches.
- Preserve the shared repository contracts where their signatures permit. The routes derive actor/business context from the verified principal; PostgreSQL transactions validate it against database membership functions.
- Treat stock transfer as an explicit multi-branch operation: validate both branch assignments and same-business membership, then bind both authorized branch scopes for one transaction. Do not emulate this with two independent transactions or trust a client-supplied branch.
- Add regression tests for two simultaneous users and two authorized branches using the same API instance. No repository may retain another request's identity or branch.

### 4. Replace authentication and session composition

- Inject `PostgresAuthService` into `createApp`; do not authenticate with Mongo and then fabricate a PostgreSQL business context. PostgreSQL sessions and assignments must be the source of the trusted API principal.
- Wire setup, registration, login, `/auth/me`, logout and branch assignment to PostgreSQL auth operations. Owner-only branch/member list, create and update APIs are implemented through migration `0018`; complete invitation/email verification, password reset, custom permission policy, and any required multi-business membership before cutover.
- Keep generic registration responses and current rate limiting. Decide and implement email verification/recovery separately; do not claim verified email when no delivery provider exists.
- Ensure session revocation and branch reassignment affect the next authenticated request and cannot be bypassed by a cached repository instance.
- PostgreSQL user records have a single `business_id`; current member administration creates/updates users only inside the owner's authenticated business. It does not create cross-business memberships.

### 5. Add Local/Cloud startup, readiness and shutdown

- Construct one bounded PostgreSQL runtime pool during API startup, register pool error handling, and verify connectivity/schema/role before listening.
- Update `/health` readiness to use the PostgreSQL pool and migration state, not only an in-memory boolean. Expose status only; never disclose connection strings, database names, tenant IDs or SQL errors.
- Keep API route availability fail-closed when database startup or a required repository is unavailable. Do not open the HTTP listener before authentication, pool and required repository composition are ready.
- On `SIGINT`/`SIGTERM`, stop accepting requests, drain/close the HTTP server, then call `pool.end()` and finish only after active transactions release their clients. Report shutdown failures explicitly.
- Define startup failure, transient connection loss and recovery behavior. Do not silently reconnect to MongoDB, keep serving success-shaped responses, or perform writes to both systems.

### 6. Desktop and branch context

- Keep all PostgreSQL credentials server-side. The desktop continues to call the loopback/cloud API through the Electron main-process bridge with the bearer token and selected branch header.
- Add explicit branch selection for users assigned to multiple branches; persist only the chosen branch identifier in the main process and validate it server-side on every request.
- Gate PostgreSQL workflow controls based on server capability/edition status, or provide clear API-unavailable messaging while the active Mongo runtime remains in use. Do not display a successful save when the API did not persist the transaction.

### 7. Required acceptance gates

- Run PostgreSQL migrations through the current version with checksums and restricted-role grants.
- Test clean Local startup, Cloud secret retrieval, authenticated setup/login/session/logout, branch changes, pool context isolation, graceful shutdown, and startup/recovery failure.
- Run all API, PostgreSQL and MongoDB suites serially; retain the PostgreSQL 18.7 restricted-role tests and RLS assertions.
- Verify transfer and settlement UI against a PostgreSQL-backed API, including retries, duplicate actions, unauthorized branch changes and explicit unavailable states.
- Complete encrypted independent-instance backup/restore and source-to-target reconciliation before any production data movement.
- Only a separately approved follow-up may change the normal startup provider, remove Mongo dependencies, migrate production data, or deploy.

## Current branch/member administration foundation

Migration `0018_postgres_branch_member_administration.sql` adds owner-checked, fixed-search-path security-definer functions for listing and changing branches and members. The runtime role receives only explicit function execution grants; identity and assignment tables remain directly inaccessible. `createApp()` exposes owner-only `GET/POST/PUT` endpoints under `/api/v1/admin/branches` and `/api/v1/admin/members`. Passwords for newly provisioned members use the existing scrypt hash format. Administrative writes add `audit_logs` entries. The role-to-permission map remains static in `authorization.ts`, so custom permission administration is not complete.

The restricted PostgreSQL 18.7 suite verifies concurrent tenant and branch requests through one request-factory pool, transaction rollback, transaction-client expiry, reset of pooled transaction-local identity, branch activation/deactivation, member creation/login/role assignment, owner checks, cross-business assignment rejection, and audit entries. The factory is not injected in normal server startup, so these tests do not establish production runtime cutover.
