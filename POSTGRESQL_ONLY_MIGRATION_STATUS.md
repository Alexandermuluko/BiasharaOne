# PostgreSQL-Only Migration Status

**Migration head:** `0028_password_recovery_enumeration_protection`

## Decision

MongoDB data, repositories, dependencies, configuration and tests have no runtime role in this repository. PostgreSQL is the sole database for Local and Cloud editions.

No MongoDB-to-PostgreSQL importer was created because there are no existing MongoDB business records requiring preservation.

## Implemented

- PostgreSQL mandatory startup: `POSTGRES_RUNTIME_URL` is required.
- Separate migration credentials are used only by the explicit migration command.
- Runtime migration-ledger and checksum verification through a non-public security-definer function.
- Request-scoped PostgreSQL repositories and unit-of-work transaction support.
- PostgreSQL authentication, RLS, trusted identity and branch context.
- Branch/member administration.
- Persistent custom-role tables and owner-only custom-role API/migration functions.
- Migration `0021` multi-business membership/invitation/recovery schema foundation.
- Migration `0022` progressive authentication delay contract.
- Migration `0023` custom-role administration.
- Migration `0024` persistent custom-role assignments, optional branch scopes, owner checks and audit events.
- Migration `0025` PostgreSQL-backed effective authorization, exact route permission catalogue, branch-aware resolver and synchronized single-business membership state.
- Migration `0026` restoration of the progressive authentication delay floor without overwriting longer scheduled delays.
- Migration `0027` invitation and recovery token lifecycle, branch scope, rate limits, delivery tracking and restricted database functions.
- Migration `0028` preserves the restricted recovery function while routing eligible unknown-account requests through the same provider path with a non-actionable message, preventing response-time differences from account lookup without issuing a token.
- Authenticated API operations for invitation roles/branches, creation, listing, resend/token rotation, revocation and single-use acceptance.
- Public password-recovery request/confirmation operations with generic responses, one-time token hashes, expiry, rate limits, password updates and session invalidation.
- Password recovery rejects client-supplied account identity, rotates older pending recovery tokens, delivers generic non-actionable mail for eligible unknown addresses, and suppresses further delivery after the per-email/IP limits.
- Provider-independent email delivery with a capture-only development/test adapter and an HTTPS production-provider interface.
- Desktop invitation administration in Settings and password-recovery/invitation acceptance auth screens, routed through the Electron main process.
- Restricted runtime grants for identity workflow functions; protected identity/token/rate-limit tables remain inaccessible directly.
- Owner-only API operations to read, assign and revoke a member's custom role.
- Branch-scope checks integrated into the PostgreSQL branch-access function used by RLS.
- Central, uncached permission resolution for protected API operations. Owners retain their existing owner privileges; an assigned custom role is authoritative, while members without an assignment retain the explicit built-in-role compatibility map.
- Permission checks are enforced at API routes and repeated for sensitive sales, tax-class, held-sale, inventory approval and settlement repository operations. Transaction-scoped repositories resolve permissions in their existing transaction.
- Permission updates take effect on the next authorization check; no long-lived permission cache is used.
- Local PostgreSQL initialization command.
- Cloud PostgreSQL TLS/runtime configuration.
- Desktop API startup no longer depends on MongoDB.

## Verified

- This stage: restricted PostgreSQL suite 24/24 passed using the restricted application role, including recovery enumeration parity, invalid/expired/revoked/used tokens, account and IP throttling, token rotation, transactional rollback, concurrent consumption, session invalidation, preserved membership, audit records, direct identity-table denial and RLS/security-definer checks.
- This stage: full API suite 62/62 passed, including the restricted PostgreSQL integration suite.
- This stage: workspace typecheck, API production build and desktop production build passed.
- This stage: a read-only local PostgreSQL 18.7 check connected as `biashara_test_app` and confirmed it is neither superuser nor `BYPASSRLS`; the test database has no recovery table in `public`, so table/function verification was performed in the disposable migrated schemas created by the restricted integration suite.
- This stage: backup/restore passed in isolation and in the full PostgreSQL suite. The earlier timeout was not reproduced; the current full suite completed in 68 seconds and the isolated backup test in 16 seconds. No timeout was increased. The previous stall's exact historical cause remains unconfirmed.
- This stage: progressive-login-delay integration test passed. The test verifies scheduled delay relative to `last_seen_at` and checks increasing delay after repeated failures, avoiding a wall-clock-expiry assertion.
- Existing live acceptance evidence from the prior stage: PostgreSQL 18.7 API startup/core HTTP operations, custom-role creation, and Electron renderer startup passed. That is not evidence for the newly added assignment flow.

## Insufficiently implemented or tested

- Protected operations use custom permissions where a business permission is applicable. Custom-role/member/branch administration remains explicitly owner-only; accepted custom keys such as `roles:manage` do not override those safeguards.
- Branch-restricted assignments are enforced by PostgreSQL before permission resolution and by RLS. Authentication still returns the user's underlying branch assignment list; an assigned role's restricted branch scope is enforced on each server-side request.
- Process-level shutdown, startup-failure pool closure and active-request drain tests.
- Local Windows service provisioning and repeatable packaging.
- Cloud managed-PostgreSQL provisioning and live Cloud acceptance.
- Independent encrypted backup/restore, RPO/RTO and disaster-recovery rehearsal.
- Production email provider configuration and recipient-delivery verification; no provider is currently configured.
- Normal API process startup/health probe was not repeated because `POSTGRES_RUNTIME_URL` is not configured in the project environment; the restricted live PostgreSQL integration tests did run.
- Multi-business membership API and active-business selection; the current users table remains single-business, so invitations are restricted to its existing business.
- Desktop workflow end-to-end automation and remaining invitation revocation/concurrent-acceptance edge-case coverage.

## Permission compatibility policy

The PostgreSQL resolver is queried for each permission check. An active owner retains owner access. For other users, an active assigned custom role replaces the built-in role's permissions, including denying access when the custom role lacks a requested permission. If no custom role is assigned, the existing built-in-role permission map remains the compatibility fallback. Revoking the assignment returns the member to that fallback. Inactive memberships, inactive custom roles and branch-scope mismatches deny access.

## MongoDB retirement

MongoDB dependencies, source repositories, test files, initialization scripts and provider switching have been removed. No MongoDB package or runtime variable remains in application source or lockfiles.

Remaining documentation may contain historical transition references, but these are not setup instructions. Current identity workflow configuration is documented in `.env.example` and `docs/biasharaone/POSTGRESQL_TRUSTED_AUTH_AND_ROLES.md`.
