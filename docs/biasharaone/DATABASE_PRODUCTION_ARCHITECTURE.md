# Database Production Architecture

## Standard

PostgreSQL 18 is the canonical database standard for BiasharaOne Local and Cloud. Both editions use the same business schema and transaction semantics.

## Local edition

- Native PostgreSQL 18, normally on the Windows host.
- The Node/TypeScript business API is the only normal database access boundary.
- LAN terminals connect to the local API; they do not receive database credentials.
- Internet loss does not stop permitted local sales or inventory operations.
- Local PostgreSQL is backed up and restored through controlled API/administration procedures.
- Optional cloud backup and event synchronisation use outbox/inbox records and explicit identity.

## Cloud edition

- Supabase-managed PostgreSQL 18.
- Initially shared tenant-aware business schema with RLS.
- The business API validates identity, business membership and branch assignment before setting transaction-local context.
- A separate control-plane store owns businesses, subscriptions, licences, devices and platform audit.
- Electron and browser clients receive bearer/session credentials only, never database credentials.

## Canonical domain boundary

The same SQL migration chain owns businesses, users, memberships, branches, categories, products, parties, inventory, purchases, sales, payments, refunds, expenses, cash, credit/payables, audit, synchronisation and licensing records.

Money uses integer minor units. Financial and inventory history is append-only where it represents an accepted event. JSONB is limited to genuinely flexible metadata and is not used for monetary or stock authority.

## Runtime sequence

1. Authenticate the server-side principal.
2. Verify active business membership.
3. Verify active branch assignment.
4. Begin the database transaction.
5. Call the trusted `set_biasharaone_context` function.
6. Execute only domain operations.
7. Verify context immediately before commit.
8. Commit or roll back; never expose pool clients across requests.

MongoDB remains operational until PostgreSQL repository parity, migration rehearsal and cutover approval are complete.
