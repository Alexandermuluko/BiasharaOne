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

## Executed isolated verification

The opt-in PostgreSQL integration suite performs a non-production schema-level drill against the PostgreSQL 18 test database:

1. Creates a random schema and applies the canonical migrations.
2. Seeds one synthetic business, user, branch, product and inventory balance.
3. Creates a custom-format `pg_dump` archive with row security enabled and the synthetic branch context.
4. Decrypts the authenticated archive to a temporary file, restores it with `pg_restore --clean --if-exists --exit-on-error` into that same disposable schema, then removes the temporary dump during test cleanup.
5. Compares index, constraint, policy and RLS counts, then reads the restored business/inventory using the restricted application role and confirms the migration-ledger table remains inaccessible to that role.
6. Drops the disposable schema and temporary archive during test cleanup.

The test verifies PostgreSQL archive restoration and restricted-role access in an isolated schema. It does not by itself verify the new encrypted CLI against a separate PostgreSQL instance, restore cluster globals/role definitions, or exercise Supabase Cloud recovery. Role provisioning and an independent restore drill remain prerequisites for production recovery.
