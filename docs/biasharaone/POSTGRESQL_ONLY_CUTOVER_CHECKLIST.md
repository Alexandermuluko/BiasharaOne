# PostgreSQL-Only Cutover Checklist

**Status:** PostgreSQL runtime cutover implemented; final operations and identity workflows remain in progress.

## Completed

- [x] PostgreSQL is mandatory in API startup.
- [x] MongoDB source, tests, dependencies and provider switching removed.
- [x] Runtime and migration configuration separated.
- [x] Runtime migration-ledger/checksum verification added.
- [x] Runtime role cannot be superuser or bypass RLS.
- [x] Request-scoped PostgreSQL repositories retained.
- [x] PostgreSQL authentication and trusted identity retained.
- [x] Branch/member administration retained.
- [x] Persistent custom-role schema and owner-only role API added.
- [x] Migration `0021` membership/invitation/recovery foundation added.
- [x] Migration `0022` authentication delay contract added.
- [x] Migration `0023` custom-role administration added.
- [x] Migration `0024` persistent custom-role assignment and branch-scope enforcement added.
- [x] Owner-only member role assignment, inspection and revocation API added with audit records.
- [x] Migration `0025` central PostgreSQL permission resolver and supported route-permission catalogue added.
- [x] Protected business routes and sensitive sales/inventory repository operations now consult persistent permissions.
- [x] Assigned custom roles override built-in role permissions; owners stay owner-protected; no-assignment compatibility behavior is explicit.
- [x] Permission checks are uncached and branch/membership scoped; permission changes are effective on the next check.
- [x] Migration `0026` restores progressive login delays without shortening a longer scheduled delay.
- [x] Migration `0027` adds invitation/recovery lifecycle functions, hashed tokens, branch scope, rate limits, delivery state and audit records.
- [x] Migration `0028` equalizes the recovery request provider path for eligible unknown addresses without issuing or persisting a token.
- [x] Invitation API supports authorized creation, listing, resend/token rotation, revocation and single-use acceptance.
- [x] Password-recovery API supports generic requests, token expiry/consumption, rate limits, password updates and session invalidation.
- [x] Email provider abstraction and development/test capture adapter added; actual delivery is not claimed without configuration.
- [x] Desktop invitation management and auth-screen acceptance/recovery/reset flows wired through Electron's main process.
- [x] Live PostgreSQL 18.7 API startup and core HTTP flows verified.
- [x] Live Electron process and renderer startup verified.

## Runtime verification

- [x] Restricted PostgreSQL suite passes (24/24), including recovery enumeration parity, rate limiting, token rotation/replay, transactional rollback, session invalidation, preserved membership, audit records, direct identity-table denial and security-definer ACL checks.
- [x] Full API suite passes (62/62), including the restricted PostgreSQL suite.
- [x] Workspace typecheck passes.
- [x] API and desktop production builds pass.
- [x] Backup/restore test passes in isolation and in the full suite; prior timeout not reproduced without increasing its timeout.
- [x] Progressive authentication delay test verifies the scheduled duration and repeated-attempt behavior.
- [ ] Live active-request shutdown drain test.
- [ ] Startup-failure pool closure process test.
- [ ] Migration checksum mismatch process test.
- [ ] Missing migration process test.
- [ ] Unavailable/invalid PostgreSQL server process test.

## Remaining identity work

- [x] Public invitation acceptance route and single-use token consumption.
- [x] Invitation email provider abstraction, capture adapter and resend/token-rotation safeguards.
- [x] Password recovery request/confirmation routes with generic public responses.
- [x] Recovery email provider abstraction and single-use token consumption.
- [x] Unknown-account recovery requests receive only a non-actionable generic email while within the same email/IP rate limits; API status/body remain generic.
- [ ] Configure and verify a production email provider; development mode only captures messages.
- [ ] Multi-business membership activation API and active-business switching.
- [x] Persistent member-role assignment, reassignment, revocation and branch restrictions.
- [x] Restricted PostgreSQL integration test for assignment, branch restriction, authorization denial and audit record.
- [x] Persistent role permissions control applicable protected business routes; owner-only administration remains an explicit safeguard.

## Operations and Cloud

- [ ] Windows PostgreSQL installer/package orchestration.
- [ ] Managed Cloud PostgreSQL live acceptance.
- [ ] Independent encrypted backup and restore.
- [ ] Scheduled/manual backup metadata and retention.
- [ ] RPO/RTO measurement and documented recovery.

## MongoDB retirement

- [x] No MongoDB package or lockfile entry.
- [x] No MongoDB runtime source or test file.
- [x] No provider switch or fallback.
- [x] No MongoDB setup instructions in `.env.example` or README.
- [x] No MongoDB-to-PostgreSQL importer required because no business records require preservation.

## Cutover blockers

MongoDB removal is source/runtime complete. PostgreSQL-backed custom permissions now control applicable protected business operations. Compatibility is deliberate: assigned custom roles are authoritative for non-owners, while users without an assignment use the existing built-in-role map; owner-only administration remains protected. Permission changes are not cached.

Current verification: migration head 0028; restricted PostgreSQL integration suite 24/24, full API suite 62/62, workspace typecheck, API build and desktop build passed. Password-recovery rollback and transaction behavior are exercised only on disposable PostgreSQL integration schemas. The backup/restore workflow passed in isolation and as part of the earlier full suite; its previous timeout was not reproduced, and the timeout was not raised. The progressive-login-delay test now checks the stored delay relative to its scheduling timestamp and verifies increasing delays after repeated failures.

Remaining blockers are production email-provider configuration, multi-business membership/active-business selection, desktop end-to-end tests, process-level lifecycle tests, independent backup/recovery rehearsal and Cloud verification. The existing user schema remains single-business.
