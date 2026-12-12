DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.verify_biasharaone_migration_state()
    RETURNS jsonb
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'migrationId', migration.migration_id,
            'checksum', migration.checksum
          )
          ORDER BY migration.migration_id
        ),
        '[]'::jsonb
      )
      FROM _biasharaone_schema_migrations migration
    $function$
  $definition$, v_schema);

  EXECUTE format(
    'REVOKE ALL ON FUNCTION %I.verify_biasharaone_migration_state() FROM PUBLIC',
    v_schema
  );
END
$migration$;
