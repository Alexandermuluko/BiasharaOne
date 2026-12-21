# Database Backup and Recovery

## Local edition

- Run `npm run db:backup-local -w @biasharaone/api -- <new-archive-path>` with `POSTGRES_BACKUP_URL` set to the dedicated, non-superuser backup role. The backup URL must target the same local PostgreSQL 18 database as the runtime and migration URLs.
- The command streams `pg_dump` directly into an AES-256-GCM encrypted archive and does not write an unencrypted dump during backup. A SHA-256 checksum detects damaged or truncated archives before decryption. The encrypted manifest records the source database, PostgreSQL version, schema, migration head/count and timestamp.
- Enter a passphrase of at least 12 characters in the hidden terminal prompt. It is not accepted as a command argument or environment variable and is not stored with the archive. Keep the passphrase separately from the backup.
- The command refuses to overwrite an existing backup file. Store backups on a protected, access-controlled destination and maintain independent copies.
- To restore, configure `POSTGRES_RESTORE_URL` for a separate local PostgreSQL administrator and pre-create a different empty target database. Run `npm run db:restore-local -w @biasharaone/api -- <archive-path>`. The command verifies and fully decrypts the archive before passing it to `pg_restore`, rejects a target with existing objects, restores in one transaction, transfers restored object ownership to the migration role, and checks migration checksums, runtime readiness and inventory balance reconciliation. Because `pg_restore` requires a seekable custom-format file, restore temporarily writes a decrypted dump in a unique directory under the operating system's temporary folder and removes it when restore ends; ensure the temp volume has adequate free space and is protected by user-only OS permissions.
- Restore may require PostgreSQL 18 `pg_dump` and `pg_restore` client tools. Set `PG_BIN_DIR` if they are not installed under `C:\Program Files\PostgreSQL\18\bin`.
- Stop the API and other writers before restoring. Never point `POSTGRES_RESTORE_URL` at a production or populated database. The command does not change `.env`; review its verification output before manually pointing runtime and migration URLs at the restored database.
- The local command does not schedule backups, provision PostgreSQL roles/databases, or encrypt external storage. Protect the backup destination and passphrase separately; perform periodic independent restore drills.

## Cloud edition

- Use Supabase/PITR or managed snapshot/backup facilities with explicit retention.
- Use encrypted managed storage and least-privilege restore approval.
- Record RPO/RTO, test result, migration ledger and operator evidence.
- Keep tenant export/deletion and platform backup authorities separate.

## Restore gate

A backup is successful only after:

1. restoration succeeds in an isolated database;
2. schema migrations and migration ledger are verified;
3. row counts and foreign keys are validated;
4. stock balances reconcile to movements;
5. sales, payments and refunds reconcile by minor units;
6. an authorized operator approves the recovery.

The application must not claim automatic backup success from file creation alone.

## Authorized prerequisite preparation (not recovery acceptance)

The current implementation requires a dedicated backup role, a separate restore
administrator, and a separately pre-created empty restore database. These are
preparation steps only; role/database creation and migration application are not
performed by this repository task.

### Backup role

Provision `biasharaone_backup` only after reviewing global role-name conflicts.
Required attributes:

- `LOGIN`
- `NOINHERIT`
- `NOSUPERUSER`
- `NOCREATEDB`
- `NOCREATEROLE`
- `BYPASSRLS`

On the source database, the role needs:

- `CONNECT` to the source database;
- `USAGE` on `public`;
- `SELECT` on application tables and the migration ledger;
- `USAGE, SELECT` on sequences.

The role must not receive DDL, INSERT, UPDATE, DELETE, database creation or role
administration privileges. `BYPASSRLS` is required for the documented `pg_dump`
workflow to include tenant rows hidden by forced RLS. It must remain separate
from runtime and migration roles.

### Restore administrator

The routine restore CLI now uses a dedicated non-superuser restore administrator
with:

- `NOSUPERUSER`
- `NOCREATEDB`
- `NOCREATEROLE`
- `NOBYPASSRLS`
- separate from runtime, migration and backup credentials.

The authorized DBA pre-creates the target database and makes
`biasharaone_restore_admin` the target database owner and owner of the required
restore schemas. The CLI uses `pg_restore --no-owner --no-acl`, so restored
application objects are owned by the restore administrator rather than source
roles, and the CLI reconfigures runtime/migration access afterward.

This removes the routine superuser and `REASSIGN OWNED` requirement for
application-only archives. Extensions, event triggers or other privileged objects
that require cluster/database privileges beyond the restore role remain an
exceptional DBA procedure and must not be silently skipped.

The authorized database administrator must pre-create the target database and
empty `public` schema. The CLI requires that the target has no application objects
and refuses any target containing non-system relations. The restore database must
have a name different from the archive source. Set
`POSTGRES_RESTORE_AUTHORIZED_DATABASE` to that exact target database name; the
restore URL must match it.

### Provisioning sequence

1. Confirm PostgreSQL 18 and PostgreSQL 18 `pg_dump`/`pg_restore`.
2. Confirm global role names do not already represent different credentials.
3. Through an approved PostgreSQL administrator:
   - create or normalize `biasharaone_backup`;
   - create or normalize `biasharaone_restore_admin`;
   - apply source database grants to the backup role;
   - pre-create the separately authorized empty target database;
   - grant the restore role the target/database/schema privileges needed for restore;
   - keep runtime and migration roles separate.
4. Configure protected local `.env` entries:

   - `POSTGRES_BACKUP_URL=...`
   - `POSTGRES_RESTORE_URL=...`

   Do not place passwords in source code or chat. Password values belong in
   protected local environment/credential storage. Passphrases are entered
   interactively and must never be set as environment variables or command arguments.
5. Keep `.env`, credential files and backup passphrases out of Git.
6. Review the target authorization and emptiness before any future restore command.

See [BACKUP_RESTORE_PREREQUISITES.sql](BACKUP_RESTORE_PREREQUISITES.sql).
That file is an operational plan marked for later authorized execution and must
not be run by this preparation task.

### Restore safety review

- The CLI compares target and archive source database names.
- It rejects targets containing application objects.
- It requires the restore target to differ from the source.
- It verifies/decrypts the archive before writing the plaintext dump.
- Restore uses `pg_restore --single-transaction --exit-on-error`.
- The plaintext dump is in a unique OS-temp directory and is removed in `finally`;
  restore should not create or leave an archive on success/failure when cleanup works.
- Backup reads source metadata/data and should not modify source records.
- Errors are printed to the operator/terminal and should not include URLs or passphrases.

### Windows limitations

The restore implementation uses unique temp directories and `0o600` where supported.
On Windows, Node modes do not guarantee NTFS ACL semantics. User-level ACL inheritance,
folder ACL policy and antivirus/user-profile policy may differ. The operator must
confirm that the temp volume and containing profile directory are protected from
other users and verify actual plaintext cleanup with an authorized manual drill.
This implementation should not claim Windows ACL hardening unless those checks pass.

## Manual acceptance procedure

Preparation is complete only after an authorized DBA can provide/document:

- dedicated backup and restore roles;
- source and target database names;
- separate target database ownership/authorization;
- protected environment entries;
- PostgreSQL 18 matching `pg_dump`/`pg_restore`.

Do not run backup or restore for preparation acceptance. Recovery is accepted only
after a later, separately authorized drill succeeds and verifies data, migrations,
RLS, runtime-role access and cleanup.

## Executed isolated verification

The opt-in PostgreSQL integration suite performs a non-production schema-level drill against the PostgreSQL 18 test database:

1. Creates a random schema and applies the canonical migrations.
2. Seeds one synthetic business, user, branch, product and inventory balance.
3. Creates a custom-format `pg_dump` archive with row security enabled and the synthetic branch context.
4. Decrypts the authenticated archive to a temporary file, restores it with `pg_restore --clean --if-exists --exit-on-error` into that same disposable schema, then removes the temporary dump during test cleanup.
5. Compares index, constraint, policy and RLS counts, then reads the restored business/inventory using the restricted application role and confirms the migration-ledger table remains inaccessible to that role.
6. Drops the disposable schema and temporary archive during test cleanup.

The test verifies PostgreSQL archive restoration and restricted-role access in an isolated schema. It does not by itself verify the new encrypted CLI against a separate PostgreSQL instance, restore cluster globals/role definitions, or exercise Supabase Cloud recovery. Role provisioning and an independent restore drill remain prerequisites for production recovery.
