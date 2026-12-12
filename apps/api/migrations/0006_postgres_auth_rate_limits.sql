ALTER TABLE auth_login_attempts
  RENAME COLUMN locked_until TO next_allowed_at;
ALTER TABLE auth_login_attempts
  ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX auth_login_attempts_last_seen_at ON auth_login_attempts (last_seen_at);

CREATE TABLE auth_login_ip_attempts (
  client_ip inet PRIMARY KEY,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  blocked_until timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CHECK (family(client_ip) IN (4, 6))
);
ALTER TABLE auth_login_ip_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_login_ip_attempts FORCE ROW LEVEL SECURITY;
CREATE INDEX auth_login_ip_attempts_last_seen_at ON auth_login_ip_attempts (last_seen_at);

DO $migration$
DECLARE
  v_schema text := current_schema();
  v_owner text := current_user;
BEGIN
  EXECUTE format(
    'CREATE POLICY auth_owner_only ON %I.auth_login_ip_attempts USING (current_user = %L) WITH CHECK (current_user = %L)',
    v_schema, v_owner, v_owner
  );

  EXECUTE format('DROP FUNCTION %I.authenticate_biasharaone_login(text, text, text)', v_schema);
  EXECUTE format('DROP FUNCTION %I.get_biasharaone_login_salt(text)', v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.get_biasharaone_login_salt(
      p_email text,
      p_client_ip inet
    )
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_email text := lower(btrim(COALESCE(p_email, '')));
      v_now timestamptz := clock_timestamp();
      v_attempt_count integer;
      v_window_started_at timestamptz;
      v_blocked_until timestamptz;
      v_account_next_allowed_at timestamptz;
      v_password_hash text;
      v_delay_seconds integer;
    BEGIN
      IF p_client_ip IS NULL THEN
        RETURN jsonb_build_object('passwordSalt', 'AAAAAAAAAAAAAAAAAAAAAA==', 'rateLimited', true);
      END IF;

      IF pg_try_advisory_xact_lock(721970012345678901) THEN
        DELETE FROM auth_login_attempts
        WHERE last_seen_at < v_now - interval '24 hours';
        DELETE FROM auth_login_ip_attempts
        WHERE last_seen_at < v_now - interval '24 hours';
      END IF;

      INSERT INTO auth_login_ip_attempts (client_ip, attempt_count, window_started_at, last_seen_at)
      VALUES (p_client_ip, 0, v_now, v_now)
      ON CONFLICT (client_ip) DO NOTHING;

      SELECT attempt_count, window_started_at, blocked_until
      INTO v_attempt_count, v_window_started_at, v_blocked_until
      FROM auth_login_ip_attempts
      WHERE client_ip = p_client_ip
      FOR UPDATE;

      IF v_window_started_at <= v_now - interval '5 minutes' THEN
        v_attempt_count := 0;
        v_window_started_at := v_now;
        v_blocked_until := NULL;
      END IF;

      IF v_blocked_until > v_now THEN
        UPDATE auth_login_ip_attempts
        SET last_seen_at = v_now
        WHERE client_ip = p_client_ip;
        RETURN jsonb_build_object('passwordSalt', 'AAAAAAAAAAAAAAAAAAAAAA==', 'rateLimited', true);
      END IF;

      v_attempt_count := v_attempt_count + 1;
      IF v_attempt_count > 20 THEN
        v_delay_seconds := LEAST(300, (5 * power(2, LEAST(v_attempt_count - 21, 6)))::integer);
        v_blocked_until := v_now + make_interval(secs => v_delay_seconds);
        UPDATE auth_login_ip_attempts
        SET attempt_count = v_attempt_count,
            window_started_at = v_window_started_at,
            blocked_until = v_blocked_until,
            last_seen_at = v_now
        WHERE client_ip = p_client_ip;
        RETURN jsonb_build_object('passwordSalt', 'AAAAAAAAAAAAAAAAAAAAAA==', 'rateLimited', true);
      END IF;

      UPDATE auth_login_ip_attempts
      SET attempt_count = v_attempt_count,
          window_started_at = v_window_started_at,
          blocked_until = NULL,
          last_seen_at = v_now
      WHERE client_ip = p_client_ip;

      IF length(v_email) < 3 OR length(v_email) > 254
        OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
      THEN
        RETURN jsonb_build_object('passwordSalt', 'AAAAAAAAAAAAAAAAAAAAAA==', 'rateLimited', false);
      END IF;

      SELECT next_allowed_at INTO v_account_next_allowed_at
      FROM auth_login_attempts
      WHERE email = v_email;
      IF v_account_next_allowed_at > v_now THEN
        RETURN jsonb_build_object('passwordSalt', 'AAAAAAAAAAAAAAAAAAAAAA==', 'rateLimited', true);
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

      RETURN jsonb_build_object(
        'passwordSalt', COALESCE(split_part(v_password_hash, '$', 5), 'AAAAAAAAAAAAAAAAAAAAAA=='),
        'rateLimited', false
      );
    END
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.authenticate_biasharaone_login(
      p_email text,
      p_password_key_hex text,
      p_token_hash text,
      p_client_ip inet
    )
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_email text := lower(btrim(COALESCE(p_email, '')));
      v_now timestamptz := clock_timestamp();
      v_attempt_count integer;
      v_window_started_at timestamptz;
      v_blocked_until timestamptz;
      v_failed_attempts integer;
      v_account_window_started_at timestamptz;
      v_account_next_allowed_at timestamptz;
      v_delay_seconds integer;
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
      IF p_client_ip IS NULL OR length(v_email) < 3 OR length(v_email) > 254
        OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
      THEN
        RETURN NULL;
      END IF;

      SELECT attempt_count, window_started_at, blocked_until
      INTO v_attempt_count, v_window_started_at, v_blocked_until
      FROM auth_login_ip_attempts
      WHERE client_ip = p_client_ip
      FOR UPDATE;
      IF v_blocked_until > v_now THEN
        RETURN NULL;
      END IF;

      INSERT INTO auth_login_attempts (email)
      VALUES (v_email)
      ON CONFLICT (email) DO NOTHING;

      SELECT failed_attempts, window_started_at, next_allowed_at
      INTO v_failed_attempts, v_account_window_started_at, v_account_next_allowed_at
      FROM auth_login_attempts
      WHERE email = v_email
      FOR UPDATE;

      IF v_account_window_started_at <= v_now - interval '15 minutes' THEN
        v_failed_attempts := 0;
        v_account_window_started_at := v_now;
        v_account_next_allowed_at := NULL;
      END IF;
      IF v_account_next_allowed_at > v_now THEN
        UPDATE auth_login_attempts SET last_seen_at = v_now WHERE email = v_email;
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
        IF v_account_window_started_at <= v_now - interval '15 minutes' THEN
          v_failed_attempts := 0;
          v_account_window_started_at := v_now;
        END IF;
        v_failed_attempts := v_failed_attempts + 1;
        v_delay_seconds := CASE
          WHEN v_failed_attempts < 3 THEN 0
          ELSE LEAST(30, power(2, v_failed_attempts - 3)::integer)
        END;
        UPDATE auth_login_attempts
        SET failed_attempts = v_failed_attempts,
            window_started_at = v_account_window_started_at,
            next_allowed_at = CASE
              WHEN v_delay_seconds = 0 THEN NULL
              ELSE v_now + make_interval(secs => v_delay_seconds)
            END,
            last_seen_at = v_now
        WHERE email = v_email;
        RETURN NULL;
      END IF;

      INSERT INTO sessions (token_hash, business_id, user_id, created_at, expires_at)
      VALUES (p_token_hash, v_business_id, v_user_id, v_now, v_now + interval '12 hours');
      UPDATE auth_login_attempts
      SET failed_attempts = 0,
          window_started_at = v_now,
          next_allowed_at = NULL,
          last_seen_at = v_now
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

  EXECUTE format(
    'REVOKE ALL ON FUNCTION %I.get_biasharaone_login_salt(text, inet) FROM PUBLIC',
    v_schema
  );
  EXECUTE format(
    'REVOKE ALL ON FUNCTION %I.authenticate_biasharaone_login(text, text, text, inet) FROM PUBLIC',
    v_schema
  );
END
$migration$;
