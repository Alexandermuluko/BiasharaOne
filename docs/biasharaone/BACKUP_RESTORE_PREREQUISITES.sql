-- NOT FOR CURRENT EXECUTION.
-- Run only after an authorized PostgreSQL 18 role/database administrator has reviewed
-- this plan and confirmed the exact source/target database names and cluster.
-- This script intentionally does not set passwords or create the restore target database.

\set ON_ERROR_STOP on
\echo 'Review this script before execution. It is intentionally non-executable in the current task.'

-- The backup role is global to the cluster. Source database object grants must be
-- applied inside the source database after migrations exist.
DO $role$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'biasharaone_backup') THEN
    RAISE EXCEPTION 'Role biasharaone_backup already exists; inspect and normalize it explicitly.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'biasharaone_restore_admin') THEN
    RAISE EXCEPTION 'Role biasharaone_restore_admin already exists; inspect and normalize it explicitly.';
  END IF;
END
$role$;

CREATE ROLE biasharaone_backup LOGIN NOINHERIT
  NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
\password biasharaone_backup

-- Routine restoration uses a non-superuser restore administrator that owns the
-- separately pre-created target database and restore schema. Privileged/extension
-- recovery remains an exceptional DBA procedure.
CREATE ROLE biasharaone_restore_admin LOGIN NOINHERIT
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
\password biasharaone_restore_admin

-- Replace only as an operator-reviewed execution variable; do not place passwords here.
\prompt 'Type the authorized source database name: ' source_database
\prompt 'Type the separately authorized empty restore database name: ' restore_database

SELECT :'source_database' <> :'restore_database' AS source_target_names_differ \gset
\if :source_target_names_differ
\else
\echo 'Source and restore database names must differ.'
\quit 3
\endif

SELECT format('Database provisioning is required by an authorized DBA: source=%I target=%I',
              :'source_database', :'restore_database') AS operator_action;

-- Execute the following in the SOURCE database, after connecting to it explicitly:
-- \connect <source_database>
-- GRANT CONNECT ON DATABASE <source_database> TO biasharaone_backup;
-- GRANT USAGE ON SCHEMA public TO biasharaone_backup;
-- GRANT SELECT ON ALL TABLES IN SCHEMA public TO biasharaone_backup;
-- GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO biasharaone_backup;
-- ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO biasharaone_backup;
-- ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO biasharaone_backup;

-- Execute the following in the RESTORE TARGET database after it has been
-- pre-created empty and the public schema has been created:
-- GRANT CONNECT ON DATABASE <restore_database> TO biasharaone_restore_admin;
-- The authorized DBA must make the restore role owner of the target database
-- and required schema(s). Routine restore uses pg_restore --no-owner --no-acl;
-- no superuser or REASSIGN OWNED is required for application-only archives.
-- If the dump contains extensions or privileged cluster objects, handle those
-- in a separate DBA-approved recovery procedure.
--
-- Example DBA operations (replace placeholders; execute only where authorized):
-- ALTER DATABASE <restore_database> OWNER TO biasharaone_restore_admin;
-- \connect <restore_database>
-- ALTER SCHEMA public OWNER TO biasharaone_restore_admin;
-- GRANT USAGE, CREATE ON SCHEMA public TO biasharaone_restore_admin;

-- Environment placeholders only:
-- POSTGRES_BACKUP_URL=postgresql://biasharaone_backup@host:5432/<source_database>
-- POSTGRES_RESTORE_URL=postgresql://biasharaone_restore_admin@host:5432/<restore_database>
-- POSTGRES_RESTORE_AUTHORIZED_DATABASE=<restore_database>
-- Passwords must be supplied through protected local environment/credential storage.
-- POSTGRES_RUNTIME_URL and POSTGRES_MIGRATION_URL remain separate and must not use
-- backup or restore credentials.

-- Passphrase is never an environment variable or command argument.
