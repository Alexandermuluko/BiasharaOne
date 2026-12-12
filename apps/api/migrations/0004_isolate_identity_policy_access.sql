DO $migration$
DECLARE
  v_schema text := current_schema();
  v_table text;
BEGIN
  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.has_biasharaone_business_access(
      p_business_id text,
      p_user_id text
    ) RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT COALESCE(
        p_business_id = current_setting('app.business_id', true)
        AND p_user_id = current_setting('app.user_id', true)
        AND EXISTS (
          SELECT 1
          FROM users u
          WHERE u.business_id = p_business_id
            AND u.id = p_user_id
            AND u.active
        ),
        false
      )
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.has_biasharaone_user_assignment(
      p_business_id text,
      p_branch_id text,
      p_user_id text
    ) RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT COALESCE(
        p_business_id = current_setting('app.business_id', true)
        AND p_user_id = current_setting('app.user_id', true)
        AND EXISTS (
          SELECT 1
          FROM user_branch_assignments a
          JOIN users u
            ON u.business_id = a.business_id
           AND u.id = a.user_id
          WHERE a.business_id = p_business_id
            AND a.branch_id = p_branch_id
            AND a.user_id = p_user_id
            AND u.active
        ),
        false
      )
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.has_biasharaone_branch_access(
      p_business_id text,
      p_branch_id text,
      p_user_id text
    ) RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT COALESCE(
        p_business_id = current_setting('app.business_id', true)
        AND p_user_id = current_setting('app.user_id', true)
        AND EXISTS (
          SELECT 1
          FROM users u
          JOIN user_branch_assignments a
            ON a.business_id = u.business_id
           AND a.user_id = u.id
          JOIN branches b
            ON b.business_id = a.business_id
           AND b.id = a.branch_id
          WHERE u.business_id = p_business_id
            AND u.id = p_user_id
            AND u.active
            AND b.status = 'active'
            AND a.branch_id = p_branch_id
        ),
        false
      )
    $function$
  $definition$, v_schema);

  EXECUTE format(
    'DROP POLICY IF EXISTS business_scope ON %I.businesses',
    v_schema
  );
  EXECUTE format($policy$
    CREATE POLICY business_scope ON %1$I.businesses
    USING (
      id = current_setting('app.business_id', true)
      AND %1$I.has_biasharaone_business_access(
        id,
        current_setting('app.user_id', true)
      )
    )
    WITH CHECK (
      id = current_setting('app.business_id', true)
      AND %1$I.has_biasharaone_business_access(
        id,
        current_setting('app.user_id', true)
      )
    )
  $policy$, v_schema);

  EXECUTE format(
    'DROP POLICY IF EXISTS branch_scope ON %I.branches',
    v_schema
  );
  EXECUTE format($policy$
    CREATE POLICY branch_scope ON %1$I.branches
    USING (
      business_id = current_setting('app.business_id', true)
      AND status = 'active'
      AND %1$I.has_biasharaone_user_assignment(
        business_id,
        id,
        current_setting('app.user_id', true)
      )
    )
    WITH CHECK (
      business_id = current_setting('app.business_id', true)
      AND %1$I.has_biasharaone_user_assignment(
        business_id,
        id,
        current_setting('app.user_id', true)
      )
    )
  $policy$, v_schema);

  FOREACH v_table IN ARRAY ARRAY[
    'local_setup', 'products', 'product_images', 'parties', 'tax_policies',
    'subscriptions', 'licences'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS business_scope ON %I', v_table);
    EXECUTE format($policy$
      CREATE POLICY business_scope ON %1$I
      USING (
        business_id = current_setting('app.business_id', true)
        AND %2$I.has_biasharaone_business_access(
          business_id,
          current_setting('app.user_id', true)
        )
      )
      WITH CHECK (
        business_id = current_setting('app.business_id', true)
        AND %2$I.has_biasharaone_business_access(
          business_id,
          current_setting('app.user_id', true)
        )
      )
    $policy$, v_table, v_schema);
  END LOOP;

  EXECUTE format('REVOKE ALL ON FUNCTION %I.has_biasharaone_business_access(text, text) FROM PUBLIC', current_schema());
  EXECUTE format('REVOKE ALL ON FUNCTION %I.has_biasharaone_user_assignment(text, text, text) FROM PUBLIC', current_schema());
  EXECUTE format('REVOKE ALL ON FUNCTION %I.has_biasharaone_branch_access(text, text, text) FROM PUBLIC', current_schema());
END
$migration$;
