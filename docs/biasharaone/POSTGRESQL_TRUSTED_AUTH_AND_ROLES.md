# PostgreSQL Trusted Authentication and Roles

## Current authentication trust boundary

PostgreSQL is the only BiasharaOne application database. The API starts with `POSTGRES_RUNTIME_URL`, verifies the migration ledger and checksums, and uses `PostgresAuthService`. Bearer sessions are generated randomly, stored as SHA-256 hashes, and expire after 12 hours. Authentication resolves user, business, membership, role, permissions, and branches from PostgreSQL; client-supplied identity and permission claims are not trusted.

The Express authentication middleware converts only verified authentication results into a process-local opaque principal. PostgreSQL request transactions accept that principal, use parameterized identity context, and re-check active user, business, membership, and branch access. Permission checks are uncached and branch-scoped. The restricted runtime role does not receive direct access to protected identity tables.

## Identity workflow status

Migration `0027_postgres_identity_workflows` adds restricted security-definer functions for invitation creation, listing, resend/token rotation, revocation, acceptance, recovery requests, delivery-state updates, and single-use password recovery. Migration `0028_password_recovery_enumeration_protection` replaces only the recovery request function; it is additive and does not change the recovery table schema. Invitations are bound to the active business context, role, and optional branches. New invited accounts receive the invitation-bound role and branch assignments atomically. Existing-user acceptance is limited by the current single-business user schema; multi-business membership is not implemented.

Invitation and recovery tokens are 256-bit random values. PostgreSQL stores only SHA-256 hashes. Recovery requests use HMAC-fingerprinted email and IP limits (5 per email and 20 per IP per hour), revoke older pending tokens when issuing a replacement, expire after the configured short TTL, consume once, invalidate all account sessions, and audit the reset without recording the token. Passwords reuse the established scrypt policy. Raw tokens and passwords are not logged.

### Password-recovery API contract

- `POST /api/v1/auth/password-recovery/request` accepts `{ "email": "user@example.com" }` and returns HTTP 202 with the same generic message whether an account is eligible, absent, inactive, or rate-limited.
- Eligible requests receive a message containing the one-time token. Eligible unknown/inactive addresses take the same provider path but receive a non-actionable message with no token; this removes the prior account-lookup timing difference. Both paths use the same HMAC-keyed email/IP limits. Requests beyond either limit send no additional email.
- `POST /api/v1/auth/password-recovery/confirm` accepts only `{ "token": "...", "password": "..." }`. Its strict schema rejects caller-supplied user/business identifiers. Invalid, expired, revoked, replayed, and consumed tokens receive the same recovery error.
- Password update, token consumption, revocation of sibling recovery requests, session invalidation, and audit insertion occur in one PostgreSQL function transaction. A failure at any step rolls the full transaction back. Success does not create a session; the user signs in normally with the new password.
- A password-change notice is sent after the transactional reset. Its delivery status is reported separately and cannot undo a completed reset. The provider's `sent` result means accepted by the configured provider, not confirmed recipient delivery.
- Development/test uses an in-memory capture adapter only. It is not email delivery. Production requires all three provider settings below and an independently configured/tested provider; no production provider is currently configured.

Email delivery uses a provider-independent service. Development and test use an in-memory capture adapter; it does not send email. Production requires `EMAIL_PROVIDER_URL`, `EMAIL_PROVIDER_API_KEY`, and `EMAIL_FROM` configured as secrets. The HTTP adapter requires HTTPS and reports provider acceptance, not delivery to the recipient. No production provider is currently configured or verified. `IDENTITY_RECOVERY_TTL_MINUTES` sets the recovery token lifetime (default 60 minutes; valid range 5–1440); configure it only in the server-side API environment.

The desktop calls the API only through Electron's main process. It exposes invitation management in Settings and password recovery/invitation acceptance on the auth screen; the renderer never receives database credentials.

## PostgreSQL authentication adapter

Fixed-search-path `SECURITY DEFINER` functions provide setup, login, session resolution/revocation, and workflow transitions without granting the runtime role direct access to users, branch assignments, sessions, invitation rows, recovery rows, rate-limit rows, or migration metadata. Public execution is revoked; the role provisioning and restricted integration-test helpers grant only required function signatures.

Failed logins use progressive database-backed delay controls. Request-level invitation limits and recovery IP/account limits are separate controls; production still needs provider-specific abuse monitoring and operational alerting.

## Role provisioning

`apps/api/scripts/postgres/provision-roles.sql` is an interactive `psql` provisioning script for one explicitly selected BiasharaOne database. It prompts for the exact current database name and aborts before role changes if it does not match. Run it with an approved database-owner/role-administration account over an appropriately protected connection. It creates or normalizes three separate login roles:

| Role | Purpose | Privileges |
|---|---|---|
| `biasharaone_migration_admin` | Apply reviewed schema migrations. | `CREATE` and `USAGE` on `public`; no global `CREATEDB`, `CREATEROLE`, `SUPERUSER`, or `BYPASSRLS`. Owns objects created by its migrations. |
| `biasharaone_runtime` | Server-only API data access. | `USAGE`, RLS-scoped business-table DML, and execution of specifically granted context/access, authentication, and identity-workflow functions. No direct access to protected identity tables or migration ledger; no DDL or RLS bypass. |
| `biasharaone_backup` | Dedicated logical backup/export. | `SELECT` on application and identity tables, migration ledger and sequences. `BYPASSRLS` is required for a complete logical export because all application tables force RLS. It has no DDL or write grants and must never be used by the API. |

The runtime table grant list is explicit. Protected user, assignment, session, setup, login-attempt, custom-role, membership, invitation, recovery, and migration tables are excluded. Security-definer functions perform the reviewed identity operations without giving the runtime direct table access; the runtime cannot add its own branch assignment to widen RLS scope or read password hashes/token hashes. The runtime role receives `DELETE` only for product images, matching the current remove-image operation. A new table or operation requires an explicitly reviewed grant change; do not add blanket default privileges.

The script revokes `CREATE` on the target database's `public` schema from `PUBLIC`, then grants it only to the migration administrator. Backup reads do not grant restore rights; restore execution is an approved migration-administrator operation.

The script deliberately creates roles without passwords. After verifying the target and role attributes, set each password through an interactive `psql` prompt (`\password biasharaone_migration_admin`, then the runtime and backup roles), or configure an equivalent deployment secret manager. Do not pass passwords on command lines, store them in SQL files, environment examples, logs, Electron configuration, or source. Restrict the backup credential to the backup job/operator, enable transport encryption for remote/cloud connections, and rotate it independently. The privileged role used to bootstrap roles is not an application credential.

The script assumes the current reviewed migrations and functions have been installed in `public`. It grants access to the three inventory-control tables and revokes runtime UPDATE/DELETE on `stock_movements` and `audit_logs`; restricted-role tests verify these grants and denials. It is not executed by normal API startup and has not been run against production. For Cloud editions, provision equivalent grants through the managed database's approved role workflow; confirm provider restrictions on `BYPASSRLS` before adopting logical backups. If unavailable, use and test the provider's managed backup/restore facility instead.

The script fails closed if any of the three roles already participate in a role membership. Review such memberships explicitly rather than allowing inherited or settable privileges to survive role provisioning.

## Separate connection secrets

- `POSTGRES_MIGRATION_URL`: only the explicit migration CLI reads this value.
- `POSTGRES_RUNTIME_URL`: read by API startup to create the restricted runtime pool.
- `POSTGRES_BACKUP_URL`: reserved for a separately operated backup job; API code does not read it.
- `POSTGRES_TEST_ADMIN_URL` and `POSTGRES_TEST_URL`: isolated integration-test setup and restricted test app role only.

The API server loads the configured runtime URL; migration and backup URLs remain reserved for their separate commands. Keep each credential distinct, server-side, least-privileged, and in an approved secret store.

## Remaining readiness gaps

- The user schema remains single-business. Invitation business scope is taken from the verified active context; cross-business membership and business switching remain unimplemented.
- A production email provider is not configured or tested. Development capture is not delivery.
- Desktop screens are typechecked and production-built but do not yet have automated end-to-end workflow tests.
- The runtime role provisioning script has not been executed against a production or Cloud database. Review and verify grants with actual deployment-role credentials before cutover.
- The backup role is intentionally high-sensitivity because it can read all tenants; backup encryption, key recovery, retention, restore into a separate instance, and Cloud recovery remain unverified.
- PostgreSQL context settings protect against ordinary application mistakes, not an attacker who obtains the runtime database credential and can issue arbitrary SQL; keep credentials server-only and restrict network access.
