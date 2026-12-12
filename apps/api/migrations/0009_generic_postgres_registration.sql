DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.create_biasharaone_business_owner(
      p_business_id text,
      p_business_name text,
      p_user_id text,
      p_full_name text,
      p_email text,
      p_password_hash text,
      p_branch_id text,
      p_token_hash text,
      p_initial_setup boolean
    )
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    BEGIN
      IF p_business_id IS NULL OR btrim(p_business_id) = ''
        OR p_business_name IS NULL OR btrim(p_business_name) = ''
        OR p_user_id IS NULL OR btrim(p_user_id) = ''
        OR p_full_name IS NULL OR btrim(p_full_name) = ''
        OR p_email IS NULL OR p_email <> lower(btrim(p_email))
        OR p_branch_id IS NULL OR btrim(p_branch_id) = ''
        OR p_initial_setup IS NULL
        OR p_token_hash IS NOT NULL
        OR p_password_hash IS NULL
        OR split_part(p_password_hash, '$', 1) <> 'scrypt'
        OR split_part(p_password_hash, '$', 2) <> '32768'
        OR split_part(p_password_hash, '$', 3) <> '8'
        OR split_part(p_password_hash, '$', 4) <> '1'
        OR split_part(p_password_hash, '$', 5) !~ '^[A-Za-z0-9+/]{22}==$'
        OR split_part(p_password_hash, '$', 6) !~ '^[A-Za-z0-9+/]{86}==$'
      THEN
        RAISE EXCEPTION 'Invalid account registration input';
      END IF;

      IF p_initial_setup AND EXISTS (
        SELECT 1 FROM local_setup WHERE setup_key = 'primary'
      ) THEN
        RAISE EXCEPTION USING
          ERRCODE = '23505',
          CONSTRAINT = 'local_setup_pkey',
          MESSAGE = 'BiasharaOne has already been set up on this device.';
      END IF;

      INSERT INTO businesses (id, name, default_currency, timezone, status)
      VALUES (p_business_id, p_business_name, 'KES', 'Africa/Nairobi', 'active');
      INSERT INTO branches (id, business_id, name, code, timezone, status)
      VALUES (p_branch_id, p_business_id, 'Main branch', 'MAIN', 'Africa/Nairobi', 'active');
      INSERT INTO users (id, business_id, full_name, email, role, password_hash, active)
      VALUES (p_user_id, p_business_id, p_full_name, p_email, 'owner', p_password_hash, true);
      INSERT INTO user_branch_assignments (business_id, user_id, branch_id)
      VALUES (p_business_id, p_user_id, p_branch_id);

      IF p_initial_setup THEN
        INSERT INTO local_setup (setup_key, business_id, owner_id)
        VALUES ('primary', p_business_id, p_user_id);
      END IF;

      RETURN jsonb_build_object(
        'id', p_user_id,
        'businessId', p_business_id,
        'fullName', p_full_name,
        'email', p_email,
        'role', 'owner',
        'branchIds', jsonb_build_array(p_branch_id)
      );
    END
    $function$
  $definition$, v_schema);

  EXECUTE format(
    'REVOKE ALL ON FUNCTION %I.create_biasharaone_business_owner(text, text, text, text, text, text, text, text, boolean) FROM PUBLIC',
    v_schema
  );
END
$migration$;
