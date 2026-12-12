DO $migration$
DECLARE
  v_schema text := current_schema();
  v_owner text := current_user;
BEGIN
  EXECUTE format('DROP POLICY IF EXISTS business_scope ON %I.businesses', v_schema);
  EXECUTE format($policy$
    CREATE POLICY business_scope ON %1$I.businesses
    USING (
      current_user = %2$L
      OR (
        id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_business_access(id, current_setting('app.user_id', true))
      )
    )
    WITH CHECK (
      current_user = %2$L
      OR (
        id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_business_access(id, current_setting('app.user_id', true))
      )
    )
  $policy$, v_schema, v_owner);

  EXECUTE format('DROP POLICY IF EXISTS branch_scope ON %I.branches', v_schema);
  EXECUTE format($policy$
    CREATE POLICY branch_scope ON %1$I.branches
    USING (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND status = 'active'
        AND %1$I.has_biasharaone_user_assignment(
          business_id, id, current_setting('app.user_id', true)
        )
      )
    )
    WITH CHECK (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND status = 'active'
        AND %1$I.has_biasharaone_user_assignment(
          business_id, id, current_setting('app.user_id', true)
        )
      )
    )
  $policy$, v_schema, v_owner);

  EXECUTE format('DROP POLICY IF EXISTS business_scope ON %I.users', v_schema);
  EXECUTE format($policy$
    CREATE POLICY business_scope ON %1$I.users
    USING (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND id = current_setting('app.user_id', true)
      )
    )
    WITH CHECK (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND id = current_setting('app.user_id', true)
      )
    )
  $policy$, v_schema, v_owner);

  EXECUTE format('DROP POLICY IF EXISTS business_scope ON %I.user_branch_assignments', v_schema);
  EXECUTE format($policy$
    CREATE POLICY business_scope ON %1$I.user_branch_assignments
    USING (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND user_id = current_setting('app.user_id', true)
      )
    )
    WITH CHECK (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND user_id = current_setting('app.user_id', true)
      )
    )
  $policy$, v_schema, v_owner);

  EXECUTE format('DROP POLICY IF EXISTS business_scope ON %I.sessions', v_schema);
  EXECUTE format($policy$
    CREATE POLICY business_scope ON %1$I.sessions
    USING (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND user_id = current_setting('app.user_id', true)
      )
    )
    WITH CHECK (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND user_id = current_setting('app.user_id', true)
      )
    )
  $policy$, v_schema, v_owner);

  EXECUTE format('DROP POLICY IF EXISTS business_scope ON %I.local_setup', v_schema);
  EXECUTE format($policy$
    CREATE POLICY business_scope ON %1$I.local_setup
    USING (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_business_access(
          business_id, current_setting('app.user_id', true)
        )
      )
    )
    WITH CHECK (
      current_user = %2$L
      OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_business_access(
          business_id, current_setting('app.user_id', true)
        )
      )
    )
  $policy$, v_schema, v_owner);
END
$migration$;

CREATE TABLE auth_login_attempts (
  email text PRIMARY KEY CHECK (email = lower(trim(email))),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz
);
ALTER TABLE auth_login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_login_attempts FORCE ROW LEVEL SECURITY;

DO $migration$
DECLARE
  v_owner text := current_user;
BEGIN
  EXECUTE format(
    'CREATE POLICY auth_owner_only ON %I.auth_login_attempts USING (current_user = %L) WITH CHECK (current_user = %L)',
    current_schema(), v_owner, v_owner
  );
END
$migration$;

DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.is_biasharaone_setup_required()
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT NOT EXISTS (SELECT 1 FROM local_setup WHERE setup_key = 'primary')
    $function$
  $definition$, v_schema);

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
        OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$'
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
      INSERT INTO sessions (token_hash, business_id, user_id, created_at, expires_at)
      VALUES (p_token_hash, p_business_id, p_user_id, now(), now() + interval '12 hours');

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

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.get_biasharaone_login_salt(p_email text)
    RETURNS text
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_email text := lower(btrim(COALESCE(p_email, '')));
      v_locked_until timestamptz;
      v_password_hash text;
    BEGIN
      IF length(v_email) < 3 OR length(v_email) > 254
        OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
      THEN
        RETURN 'AAAAAAAAAAAAAAAAAAAAAA==';
      END IF;

      SELECT locked_until INTO v_locked_until
      FROM auth_login_attempts
      WHERE email = v_email;
      IF v_locked_until > clock_timestamp() THEN
        RETURN 'AAAAAAAAAAAAAAAAAAAAAA==';
      END IF;

      SELECT u.password_hash INTO v_password_hash
      FROM users u
      JOIN businesses b ON b.id = u.business_id
      WHERE u.email = v_email
        AND u.active
        AND b.status = 'active'
        AND split_part(u.password_hash, '$', 1) = 'scrypt'
        AND split_part(u.password_hash, '$', 2) = '32768'
        AND split_part(u.password_hash, '$', 3) = '8'
        AND split_part(u.password_hash, '$', 4) = '1'
        AND split_part(u.password_hash, '$', 5) ~ '^[A-Za-z0-9+/]{22}==$'
        AND split_part(u.password_hash, '$', 6) ~ '^[A-Za-z0-9+/]{86}==$';

      RETURN COALESCE(split_part(v_password_hash, '$', 5), 'AAAAAAAAAAAAAAAAAAAAAA==');
    END
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.authenticate_biasharaone_login(
      p_email text,
      p_password_key_hex text,
      p_token_hash text
    )
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_email text := lower(btrim(COALESCE(p_email, '')));
      v_now timestamptz := clock_timestamp();
      v_failed_attempts integer;
      v_window_started_at timestamptz;
      v_locked_until timestamptz;
      v_user_id text;
      v_business_id text;
      v_full_name text;
      v_stored_email text;
      v_role text;
      v_password_hash text;
      v_branch_ids text[];
      v_assignment_count integer := 0;
      v_active_branch_count integer := 0;
      v_expected_key bytea := decode(repeat('00', 64), 'hex');
      v_candidate_key bytea := decode(repeat('00', 64), 'hex');
      v_key_difference integer := 0;
      v_key_matches boolean := false;
      v_index integer;
      v_identity_valid boolean := false;
    BEGIN
      IF length(v_email) < 3 OR length(v_email) > 254
        OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
      THEN
        RETURN NULL;
      END IF;

      INSERT INTO auth_login_attempts (email)
      VALUES (v_email)
      ON CONFLICT (email) DO NOTHING;

      SELECT failed_attempts, window_started_at, locked_until
      INTO v_failed_attempts, v_window_started_at, v_locked_until
      FROM auth_login_attempts
      WHERE email = v_email
      FOR UPDATE;

      IF v_locked_until > v_now THEN
        RETURN NULL;
      END IF;

      SELECT u.id, u.business_id, u.full_name, u.email, u.role, u.password_hash
      INTO v_user_id, v_business_id, v_full_name, v_stored_email, v_role, v_password_hash
      FROM users u
      JOIN businesses b ON b.id = u.business_id AND b.status = 'active'
      WHERE u.email = v_email AND u.active;

      IF v_password_hash IS NOT NULL
        AND split_part(v_password_hash, '$', 1) = 'scrypt'
        AND split_part(v_password_hash, '$', 2) = '32768'
        AND split_part(v_password_hash, '$', 3) = '8'
        AND split_part(v_password_hash, '$', 4) = '1'
        AND split_part(v_password_hash, '$', 5) ~ '^[A-Za-z0-9+/]{22}==$'
        AND split_part(v_password_hash, '$', 6) ~ '^[A-Za-z0-9+/]{86}==$'
        AND p_password_key_hex ~ '^[a-f0-9]{128}$'
      THEN
        v_expected_key := decode(split_part(v_password_hash, '$', 6), 'base64');
        v_candidate_key := decode(p_password_key_hex, 'hex');
        v_key_difference := 0;
        FOR v_index IN 0..63 LOOP
          v_key_difference := v_key_difference |
            (get_byte(v_expected_key, v_index) # get_byte(v_candidate_key, v_index));
        END LOOP;
        v_key_matches := v_key_difference = 0;
      END IF;

      IF v_user_id IS NOT NULL THEN
        SELECT count(*)::integer,
               count(branch.id)::integer,
               array_agg(branch.id ORDER BY branch.id) FILTER (WHERE branch.id IS NOT NULL)
        INTO v_assignment_count, v_active_branch_count, v_branch_ids
        FROM user_branch_assignments assignment
        LEFT JOIN branches branch
          ON branch.business_id = assignment.business_id
         AND branch.id = assignment.branch_id
         AND branch.status = 'active'
        WHERE assignment.business_id = v_business_id
          AND assignment.user_id = v_user_id;
      END IF;

      v_identity_valid := v_key_matches
        AND v_assignment_count > 0
        AND v_assignment_count = v_active_branch_count
        AND COALESCE(cardinality(v_branch_ids), 0) = v_assignment_count
        AND p_token_hash ~ '^[a-f0-9]{64}$';

      IF NOT v_identity_valid THEN
        IF v_window_started_at <= v_now - interval '15 minutes' THEN
          v_failed_attempts := 1;
          v_window_started_at := v_now;
          v_locked_until := NULL;
        ELSE
          v_failed_attempts := v_failed_attempts + 1;
          IF v_failed_attempts >= 5 THEN
            v_locked_until := v_now + interval '15 minutes';
          END IF;
        END IF;
        UPDATE auth_login_attempts
        SET failed_attempts = v_failed_attempts,
            window_started_at = v_window_started_at,
            locked_until = v_locked_until
        WHERE email = v_email;
        RETURN NULL;
      END IF;

      INSERT INTO sessions (token_hash, business_id, user_id, created_at, expires_at)
      VALUES (p_token_hash, v_business_id, v_user_id, v_now, v_now + interval '12 hours');
      UPDATE auth_login_attempts
      SET failed_attempts = 0, window_started_at = v_now, locked_until = NULL
      WHERE email = v_email;

      RETURN jsonb_build_object(
        'id', v_user_id,
        'businessId', v_business_id,
        'fullName', v_full_name,
        'email', v_stored_email,
        'role', v_role,
        'branchIds', to_jsonb(v_branch_ids)
      );
    END
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.resolve_biasharaone_session(p_token_hash text)
    RETURNS jsonb
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT jsonb_build_object(
        'id', u.id,
        'businessId', u.business_id,
        'fullName', u.full_name,
        'email', u.email,
        'role', u.role,
        'branchIds', to_jsonb(array_agg(branch.id ORDER BY branch.id))
      )
      FROM sessions session
      JOIN users u
        ON u.business_id = session.business_id
       AND u.id = session.user_id
       AND u.active
      JOIN businesses business
        ON business.id = u.business_id
       AND business.status = 'active'
      JOIN user_branch_assignments assignment
        ON assignment.business_id = u.business_id
       AND assignment.user_id = u.id
      JOIN branches branch
        ON branch.business_id = assignment.business_id
       AND branch.id = assignment.branch_id
       AND branch.status = 'active'
      WHERE session.token_hash = p_token_hash
        AND session.expires_at > now()
        AND p_token_hash ~ '^[a-f0-9]{64}$'
        AND (
          SELECT count(*) FROM user_branch_assignments all_assignments
          WHERE all_assignments.business_id = u.business_id
            AND all_assignments.user_id = u.id
        ) = (
          SELECT count(*) FROM user_branch_assignments active_assignment
          JOIN branches active_branch
            ON active_branch.business_id = active_assignment.business_id
           AND active_branch.id = active_assignment.branch_id
           AND active_branch.status = 'active'
          WHERE active_assignment.business_id = u.business_id
            AND active_assignment.user_id = u.id
        )
      GROUP BY u.id, u.business_id, u.full_name, u.email, u.role
      HAVING count(branch.id) > 0
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.revoke_biasharaone_session(p_token_hash text)
    RETURNS void
    LANGUAGE sql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      DELETE FROM sessions
      WHERE token_hash = p_token_hash
        AND p_token_hash ~ '^[a-f0-9]{64}$'
    $function$
  $definition$, v_schema);

  EXECUTE format('REVOKE ALL ON FUNCTION %I.is_biasharaone_setup_required() FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.create_biasharaone_business_owner(text, text, text, text, text, text, text, text, boolean) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.get_biasharaone_login_salt(text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.authenticate_biasharaone_login(text, text, text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.resolve_biasharaone_session(text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.revoke_biasharaone_session(text) FROM PUBLIC', v_schema);
END
$migration$;
