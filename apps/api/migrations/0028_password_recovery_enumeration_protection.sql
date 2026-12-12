DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.request_biasharaone_password_recovery(
      p_email text,
      p_token_hash text,
      p_expires_at timestamptz,
      p_ip_hash text,
      p_email_hash text
    ) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_key record;
      v_count integer;
      v_limited boolean := false;
      v_user users;
      v_request password_recovery_requests;
      v_branch_id text;
    BEGIN
      IF p_email IS NULL OR p_email <> lower(btrim(p_email)) OR length(p_email) > 254
        OR p_token_hash !~ '^[a-f0-9]{64}$' OR p_ip_hash !~ '^[a-f0-9]{64}$'
        OR p_email_hash !~ '^[a-f0-9]{64}$' OR p_expires_at <= now() THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Password recovery request is invalid';
      END IF;

      FOR v_key IN
        SELECT * FROM (VALUES
          ('email'::text, p_email_hash, 5),
          ('ip'::text, p_ip_hash, 20)
        ) AS limits(scope, key_hash, maximum)
        ORDER BY scope, key_hash
      LOOP
        INSERT INTO password_recovery_rate_limits(scope, key_hash, request_count, window_started_at)
        VALUES (v_key.scope, v_key.key_hash, 1, now())
        ON CONFLICT (scope, key_hash) DO UPDATE
        SET request_count = CASE
              WHEN password_recovery_rate_limits.window_started_at <= now() - interval '1 hour' THEN 1
              ELSE password_recovery_rate_limits.request_count + 1
            END,
            window_started_at = CASE
              WHEN password_recovery_rate_limits.window_started_at <= now() - interval '1 hour' THEN now()
              ELSE password_recovery_rate_limits.window_started_at
            END
        RETURNING request_count INTO v_count;
        IF v_count > v_key.maximum THEN v_limited := true; END IF;
      END LOOP;

      IF v_limited THEN
        RETURN jsonb_build_object('issued', false, 'deliverGeneric', false);
      END IF;

      SELECT * INTO v_user FROM users WHERE email = p_email AND active FOR UPDATE;
      IF NOT FOUND OR NOT EXISTS (
        SELECT 1 FROM businesses WHERE id = v_user.business_id AND status = 'active'
      ) THEN
        RETURN jsonb_build_object('issued', false, 'deliverGeneric', true);
      END IF;

      SELECT assignment.branch_id INTO v_branch_id
      FROM user_branch_assignments assignment
      JOIN branches branch ON branch.business_id = assignment.business_id
        AND branch.id = assignment.branch_id AND branch.status = 'active'
      WHERE assignment.business_id = v_user.business_id AND assignment.user_id = v_user.id
      ORDER BY assignment.branch_id
      LIMIT 1;
      IF v_branch_id IS NULL THEN
        RETURN jsonb_build_object('issued', false, 'deliverGeneric', true);
      END IF;

      PERFORM pg_catalog.set_config('app.business_id', v_user.business_id, true);
      PERFORM pg_catalog.set_config('app.branch_id', v_branch_id, true);
      PERFORM pg_catalog.set_config('app.user_id', v_user.id, true);
      UPDATE password_recovery_requests
      SET status = 'revoked'
      WHERE user_id = v_user.id AND status = 'pending';

      INSERT INTO password_recovery_requests(
        id, business_id, user_id, email, token_hash, status, expires_at, delivery_status
      ) VALUES (
        gen_random_uuid()::text, v_user.business_id, v_user.id, v_user.email,
        p_token_hash, 'pending', p_expires_at, 'pending'
      ) RETURNING * INTO v_request;

      INSERT INTO audit_logs(id, business_id, branch_id, actor_id, action, entity_type, entity_id, outcome, details)
      VALUES (
        v_request.id || ':' || gen_random_uuid()::text, v_user.business_id, v_branch_id,
        v_user.id, 'password_recovery.requested', 'password_recovery', v_request.id, 'success', '{}'::jsonb
      );

      RETURN jsonb_build_object(
        'issued', true,
        'deliverGeneric', false,
        'requestId', v_request.id,
        'email', v_user.email,
        'fullName', v_user.full_name
      );
    END
    $function$
  $definition$, v_schema);

  EXECUTE format(
    'REVOKE ALL ON FUNCTION %I.request_biasharaone_password_recovery(text,text,timestamptz,text,text) FROM PUBLIC',
    v_schema
  );
END
$migration$;
