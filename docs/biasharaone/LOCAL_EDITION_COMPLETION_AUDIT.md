# BiasharaOne Local Edition Completion Audit

## Executive summary

The checked-out application is PostgreSQL-only and its current local runtime is healthy. The configured runtime URL targets loopback, the runtime and migration roles are distinct, the runtime role is restricted, and the live database reports 28 applied migrations. All 67 application tables have RLS enabled and forced, with one `ALL` policy per table. The running API returned healthy/database-connected, and setup is already complete.

This is not a full acceptance sign-off. The current audit did not create an account or business data, exercise authenticated renderer actions, restart the API to test persistence, or execute a backup/restore. PostgreSQL integration tests were deliberately disabled to avoid schema changes. The encrypted backup implementation has useful unit-test coverage, but its dedicated credentials are absent from this environment and an independent restore has not been demonstrated.

The desktop main process and window are present, and renderer/preload builds pass. However, the current window's accessibility tree exposed no renderer content and no user-facing operation was exercised. Several backend workflows also lack desktop screens or controls. External payment, fiscalization, email delivery, and automatic reminders must not be presented as live integrations.

## Audit scope and repository state

- Branch: `feature/encrypted-local-postgres-backups`
- HEAD at audit start: `a456331bebe43b6a38c7937f0fb8d41bb43958b2`
- Audit-start worktree: clean and synced with `origin`
- PostgreSQL only; no MongoDB runtime or migration was found in the audited application configuration.
- No application source, schema, or existing documentation was changed. This report is the requested audit deliverable.
- No deployment, database write, account creation, backup creation, restore, or destructive test was performed.

## Evidence and verification levels

| Area | Finding | Evidence and limits |
|---|---|---|
| Runtime configuration | **Verified, read-only** | `.env` has runtime and migration URLs. The runtime URL uses PostgreSQL on loopback; the configured database matches; migration and runtime URLs target the same database but use distinct roles. Schema name is valid. Secret values were not displayed. |
| Runtime-role privileges | **Verified, read-only** | Connected as the runtime role and checked PostgreSQL role attributes: it is not superuser, `BYPASSRLS`, `CREATEDB`, or `CREATEROLE`. |
| Schema/migrations | **Verified, read-only** | The live migration ledger contains 28 migrations; the application's readiness check verified the expected migration state/checksums and required schema. |
| RLS | **Catalog verified; behavioral isolation not rerun** | Read-only catalog query found 67/67 application tables with RLS enabled and forced, and exactly one `ALL` policy on each. This does not by itself prove every tenant/branch predicate is correct. Historical project documentation reports restricted-role isolation tests passing; those tests were not run in this audit. |
| API startup/health | **Partially verified** | The API process for this checkout was running; `GET /health` returned healthy with database connected, and setup status reported setup complete. The process was not restarted during this audit. |
| Database persistence | **Not end-to-end verified** | A live database connection and schema were verified, but no business record was written and read after restart. |
| Electron startup | **Partially verified** | A responsive `BiasharaOne` Electron window and API process were present. The current renderer page was not inspectable through its accessibility tree; no sign-in, setup, or business operation was performed. |
| Renderer/preload security | **Source/build verified** | BrowserWindow uses context isolation, disabled Node integration, and sandboxing. Preload exposes an allowlisted bridge; IPC handlers validate senders, and the bearer token is kept in the main process. This audit did not execute each IPC call in the live window. |
| Typecheck/build | **Passed** | Workspace typecheck and API/desktop production builds completed successfully. |
| Automated tests | **Partial suite passed** | API test run: 49 passed, 24 skipped. PostgreSQL integration tests were explicitly disabled to avoid database mutation. No desktop test suite was found/run. |

### Configuration details (values redacted)

The project environment contains runtime, migration, and PostgreSQL test URLs, expected database/schema settings, and SSL configuration. It does **not** contain `POSTGRES_BACKUP_URL` or `POSTGRES_RESTORE_URL`. No email provider settings or live payment/fiscalization credentials were present. PostgreSQL 18 `pg_dump` and `pg_restore` binaries exist in the standard installation directory, but are not on `PATH`.

## Verified working features

These are verified at the stated level, not a claim that every end-user path is accepted:

- The current PostgreSQL runtime database is reachable by the application, has the expected migration state, and reports healthy through the API.
- Runtime and migration database credentials are separated; the runtime database role is restricted.
- Catalog-level RLS is enabled and forced across all 67 application tables.
- Workspace TypeScript checks and API/desktop production builds pass.
- The non-integration API suite passed 49 tests. Backup archive unit tests in that suite exercise encryption/decryption and invalid-passphrase/tamper handling; this is not a full backup/restore test.
- Source implements PostgreSQL-only startup/readiness, authenticated API access, tenant/branch-scoped database context, inventory adjustments, receiving, supplier purchasing/returns, branch transfers, POS sales, held bills, refunds, customer credit/repayments, and reminder-draft flows.
- Desktop source includes workflows for inventory adjustments, receiving, supplier purchasing/returns, transfers, held bills, refunds, customer credit/repayments, and payment reminders. Their presence is source-level evidence; this audit did not execute them against the live database.

## Workflow implementation status

“API only” means an endpoint or service exists but the corresponding complete desktop workflow was not found. It does not mean the backend behavior has passed end-to-end acceptance.

| Workflow | Status | Gap / qualification |
|---|---|---|
| Business setup | **Implemented; setup already complete on the current database** | No new owner account was created in this audit. |
| Business/branch management | **Partial** | Initial business setup and branch-aware backend exist. Desktop branch CRUD and active-branch switching were not found; desktop selects the first assigned branch. |
| Users, roles, permissions | **Partial** | Backend membership, role, branch scope, and invitation capabilities exist. Desktop has invitation management, but lacks full member administration, custom-role creation/assignment, and a clear branch selector. |
| Catalogue/product management | **Implemented in source; not live-tested** | Product UI/API exist. Product imports are present in the renderer; no authenticated import was run. |
| Inventory adjustments | **Implemented in source; not live-tested** | Inventory adjustment UI, product selection, quantity editing, and selectable/free-text adjustment reasons are present. |
| Stock counts and reconciliation | **API only** | Backend lifecycle/reconciliation exists; no corresponding desktop workflow was found. |
| Low-stock thresholds | **API only** | Backend configuration/query support exists; no complete desktop settings/alert workflow was found. |
| Unit management/conversion | **API only** | Backend routes exist; no desktop management workflow was found. |
| Suppliers and purchasing | **Implemented in source; not live-tested** | Supplier, purchase-order, approval/receiving, return, and supplier-account workflows are represented in the desktop app. |
| Receiving and returns | **Implemented in source; not live-tested** | Receipt/return paths exist in the desktop app and backend. Stock effects and permission boundaries were not exercised in this audit. |
| Branch transfers | **Implemented in source; not live-tested** | Desktop/API flow exists. No cross-branch authorization or reconciliation test was run. |
| POS checkout | **Partial** | Cash and customer-account/credit choices are surfaced. No live payment gateway is connected. |
| Held bills and refunds | **Implemented in source; not live-tested** | Desktop/API paths exist. This audit did not verify refund totals against financial summaries. |
| Split payments | **API capability; desktop gap** | Backend accepts payment allocations, but the POS UI does not offer a complete split-tender workflow. |
| Customer credit and repayments | **Implemented in source; not live-tested** | Credit, repayment, record updates, and reminder drafts exist. Actual provider delivery is not configured. |
| Financial summaries | **API only** | A secured summary endpoint exists; no complete financial reporting screen was found. |
| Audit logs | **Partial** | Audit events are written by backend operations, but no general-purpose audit-log search/view/export workflow was found. |

## Backup and recovery assessment

### Implemented in source

- Archive encryption uses scrypt key derivation and AES-256-GCM, with an integrity checksum and authenticated encryption.
- The CLI prompts for a hidden passphrase, enforces a minimum length, and does not take the passphrase as a command-line argument.
- Backup requires a dedicated non-superuser role with `BYPASSRLS`, so tenant rows hidden from the normal runtime role can be included.
- Restore targets a separately pre-created database, checks that the target is empty and not the source, and uses error-sensitive restore options.
- Post-restore checks cover migration/readiness and inventory consistency. Existing tests/docs describe a schema-level isolated restore test.
- Archive unit tests passed as part of the 49 passing API tests.

### Not verified / remaining risks

- No backup or restore credential is configured in the current environment; the backup-role grants and authentication therefore could not be verified.
- No full archive was produced, and no CLI restore into a separate database or independent PostgreSQL instance was run.
- A schema-level isolated test is not equivalent to a full operational restore drill of all tenant data and objects.
- The backup role is intentionally high privilege with respect to RLS and needs tightly controlled credentials and auditability.
- Restore temporarily materializes a decrypted dump under the operating-system temp directory. The code requests restrictive file permissions, but Windows ACL behavior was not verified here.
- Verify that runtime-role grants still work after restoring into a separately provisioned database; do not assume database roles are included in a database dump.

**Backup verdict: implemented but not operationally accepted.** Do not treat successful archive unit tests as proof that a business can recover from a real database loss.

## Business identity architecture (proposal only; not implemented)

The current model binds a user row to one `business_id`. Membership rows reference that same business/user pair, so the existing structure does not represent one global identity that belongs to multiple businesses. Desktop session setup also selects the first assigned branch instead of letting the user explicitly select a business and branch.

Before any schema change, review this design with authentication, authorization, migration, and RLS owners:

1. Make the authenticated principal a global identity, independent of any one business.
2. Represent each business relationship as a separate membership with its own status, role, and permitted branch scope.
3. On login, obtain eligible memberships from the server. Require explicit business selection when there is more than one; never accept a client-supplied business ID as proof of access.
4. Bind the active business and branch to a server-validated session. On switching, re-check active membership and branch authorization and rotate or invalidate session credentials so stale context cannot survive.
5. Have database context-setting validate the authenticated identity against membership and branch records before setting transaction-local RLS context. RLS policies must not trust renderer-provided IDs or arbitrary request headers.
6. Plan staged migration/backfill, duplicate-email and invitation behavior, account recovery, owner transfer, audit history, session revocation, and rollback before altering constraints.
7. Prove non-members cannot read or write another business's data, including after switching, replaying an old token, changing a branch ID, or calling APIs directly.

This is a proposal for review, not an authorization to implement multi-business support.

## Integrations

| Integration | Current status | Acceptance implication |
|---|---|---|
| Email | **Provider code exists; live delivery not configured or tested** | Development has a capture-only adapter; a generic HTTPS provider exists. No provider credentials are configured in the audited environment. Do not claim email was delivered. |
| M-Pesa | **Simulation only** | Payment code uses a simulated provider with synthetic references/statuses. No live M-Pesa credentials or sandbox transaction was tested. |
| Card | **No live integration verified** | No configured gateway or live/sandbox card credentials were found. |
| Bank | **Manual/simulated workflow** | Repayment entries can be recorded manually; no bank connection was verified. |
| eTIMS | **Not implemented as an integration** | Tax policy/configuration is not evidence of KRA eTIMS API submission, fiscal receipt issuance, or reconciliation. |
| Reminders/notifications | **User-mediated drafts** | Customer reminders open prefilled WhatsApp/email drafts for review; the app does not automatically deliver them. |

Treat all payment references/statuses as simulated until a provider sandbox and then live integration are explicitly configured, tested, and documented. No external message or payment was sent in this audit.

## Security and reliability risks

| Priority | Risk | Recommended control |
|---|---|---|
| High | Backup/recovery is not independently proven and dedicated credentials are absent. | Complete a separate-target restore drill before relying on Local Edition data; retain a tested recovery procedure and credential rotation plan. |
| High | Several useful backend workflows are unreachable through a desktop UI, including stock counts, low-stock thresholds, units, split tender, reporting, and audit-log review. | Prioritize the UI gaps that affect daily operations and financial reconciliation; verify permissions through both UI and direct API tests. |
| High | No active-branch selector; the first assigned branch is silently selected. | Make the active branch visible and user-selectable, and bind every operation to an authorized branch. |
| High | Payment/eTIMS/email paths are not live integrations in this environment. | Label simulations and drafts clearly; prevent simulated payment status from being mistaken for settled money or fiscal submission. |
| Medium | Multi-business membership is not supported by the current identity model. | Review the identity/RLS design above before any implementation or data-model change. |
| Medium | Current test evidence does not include live authenticated UI flows, persistence after restart, or the PostgreSQL isolation suite. | Add a disposable-database end-to-end acceptance lane and keep production-like data out of destructive test runs. |
| Medium | `BIASHARAONE_COMPLETION_ROADMAP.md` still describes MongoDB as runtime and PostgreSQL as opt-in through migration 0017; current code is PostgreSQL-only and the live ledger has 28 migrations. `POSTGRESQL_ONLY_MIGRATION_STATUS.md` also says runtime was not checked because the URL was absent, which contradicts this audit's current environment checks. | Reconcile these documents with the source of truth in a documentation-only follow-up. Neither stale document was edited as part of this audit. |
| Low | Electron main-process source still uses synchronous `safeStorage` APIs that emit deprecation warnings. | Plan a focused migration to supported asynchronous APIs and verify credential compatibility. |

## Prioritized roadmap and acceptance tests

### Phase 1 — Prove the complete Local Edition runtime path

Use an isolated disposable PostgreSQL database and test account. Do not run these acceptance tests against the current business database.

- Start the API with the restricted runtime role; verify startup rejects a missing/wrong schema or migration checksum and `/health` reports database connectivity.
- From the actual Electron renderer, complete first-time setup, sign in, load the business/branch context, and create/read/update a product through the allowlisted preload bridge.
- Create a controlled sale and refund; verify inventory movements and financial totals agree. Restart the API and app and verify the same records remain.
- Verify renderer code cannot read database URLs or bearer tokens; reject IPC calls from an untrusted sender and reject API requests with missing/expired credentials.
- Stop the API and verify the renderer displays a useful, recoverable error rather than hanging or reporting success.

### Phase 2 — Close daily-workflow desktop gaps

- **Stock count:** create count, submit, approve/reconcile; verify expected stock movements, audit actor/branch, idempotent retry, and denial for unauthorized branch/user.
- **Low stock and units:** configure a threshold, test boundary conditions and branch scope; create/update a unit and conversion, then verify invalid/ambiguous conversions are rejected.
- **Branch/member administration:** create/update/deactivate a branch/member and role through the UI; verify server permissions and that a user cannot grant permissions they do not hold.
- **POS split tender:** pay one sale with multiple allocations; require allocations to equal the payable total, reject negative/duplicate/overpaid allocations, and verify refunds unwind the correct tenders and financial totals.
- **Financial summaries/audit:** reconcile report totals against controlled sales, refunds, repayments, and transfers; verify audit search/export is permission-scoped and records actor, business, branch, and action.

### Phase 3 — Accept encrypted backup and recovery

- Provision dedicated backup and restore roles using the documented least-privilege model; confirm backup role is not superuser but has only the required `BYPASSRLS` capability.
- Seed two businesses and multiple branches in a disposable database; create an encrypted full backup and verify data hidden from the runtime role is present in the archive.
- Restore to a separately created empty database (preferably a separate PostgreSQL instance); verify tables, data, indexes, constraints, functions, grants, RLS flags/policies, migration readiness, and runtime-role access.
- Confirm restore refuses a populated database and refuses the source database. Verify wrong passphrase and tampered archive fail closed and leave no partial restore.
- Run application-level checks after restore using the restricted runtime role; prove each tenant sees only its own rows. Record measured restore time and recovery-point assumptions.
- Verify decrypted temporary-file ACLs and cleanup behavior on Windows.

### Phase 4 — Integrations and operational readiness

- Email: use a provider sandbox to verify delivery, failure reporting, secret handling, and that development capture mode cannot be mistaken for delivery.
- Payments: use provider sandboxes for M-Pesa/card/bank; verify signatures, callback replay/idempotency, amount/currency matching, timeout/reversal behavior, and settlement reconciliation before enabling real transactions.
- eTIMS: test genuine sandbox submission, accepted/rejected receipts, retries, duplicate prevention, and reconciliation. Until then, clearly state that eTIMS is unavailable.
- Reminders: verify drafts contain the correct customer, balance, and business identity and require a human send action.

### Phase 5 — Review multi-business identity before implementation

- First complete an architecture/threat-model review covering identity migration, invitation collisions, session switching, role/branch scope, RLS context, auditability, rollback, and data backfill.
- Only after approval, write migration tests proving membership isolation and active-business switching; include stale-token, forged-business-ID, cross-branch, and direct-API negative cases.
- Do not begin this phase by weakening or bypassing existing RLS or by trusting a client-selected tenant identifier.

## Highest-priority next-cycle task

**Complete an independent encrypted PostgreSQL backup/restore acceptance drill into a separate empty database, using dedicated backup/restore credentials, and document a passing runtime-role and RLS verification after restore.** This is the most consequential unverified Local Edition capability because failure could mean unrecoverable business data loss. It can be completed without broad feature changes or altering the current business database.
