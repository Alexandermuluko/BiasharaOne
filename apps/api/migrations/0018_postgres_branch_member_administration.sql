DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format($definition$
    CREATE FUNCTION %1$I.list_biasharaone_branches(p_actor_id text)
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id', true);
      v_user_id text := current_setting('app.user_id', true);
      v_result jsonb;
    BEGIN
      IF p_actor_id IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Administrative actor must match the authenticated identity';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM users
        WHERE business_id = v_business_id AND id = v_user_id
          AND role = 'owner' AND active
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Business owner permission is required';
      END IF;

      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', branch.id,
        'name', branch.name,
        'code', branch.code,
        'timezone', branch.timezone,
        'status', branch.status,
        'createdAt', branch.created_at
      ) ORDER BY branch.created_at, branch.id), '[]'::jsonb)
      INTO v_result
      FROM branches branch
      WHERE branch.business_id = v_business_id;
      RETURN v_result;
    END
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.manage_biasharaone_branch(
      p_actor_id text,
      p_branch_id text,
      p_name text,
      p_code text,
      p_timezone text,
      p_status text,
      p_create boolean
    )
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id', true);
      v_user_id text := current_setting('app.user_id', true);
      v_context_branch_id text := current_setting('app.branch_id', true);
      v_branch branches;
    BEGIN
      IF p_actor_id IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Administrative actor must match the authenticated identity';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM users
        WHERE business_id = v_business_id AND id = v_user_id
          AND role = 'owner' AND active
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Business owner permission is required';
      END IF;
      IF p_branch_id IS NULL OR btrim(p_branch_id) = ''
         OR p_name IS NULL OR btrim(p_name) = ''
         OR p_code IS NULL OR btrim(p_code) = ''
         OR p_timezone IS NULL OR btrim(p_timezone) = ''
         OR p_status IS NULL OR p_status NOT IN ('active', 'inactive') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Branch values are invalid';
      END IF;

      IF p_create THEN
        INSERT INTO branches (id, business_id, name, code, timezone, status)
        VALUES (p_branch_id, v_business_id, p_name, p_code, p_timezone, p_status)
        RETURNING * INTO v_branch;
        INSERT INTO user_branch_assignments (business_id, user_id, branch_id)
        VALUES (v_business_id, v_user_id, p_branch_id);
      ELSE
        UPDATE branches
        SET name = p_name, code = p_code, timezone = p_timezone, status = p_status
        WHERE business_id = v_business_id AND id = p_branch_id
        RETURNING * INTO v_branch;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Branch was not found in the authenticated business';
        END IF;
      END IF;

      IF p_status = 'inactive' AND NOT EXISTS (
        SELECT 1 FROM branches
        WHERE business_id = v_business_id AND status = 'active'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'A business must retain at least one active branch';
      END IF;

      INSERT INTO audit_logs (
        id, business_id, branch_id, actor_id, action, entity_type, entity_id, outcome, details
      ) VALUES (
        p_branch_id || ':' || gen_random_uuid()::text,
        v_business_id,
        v_context_branch_id,
        v_user_id,
        CASE WHEN p_create THEN 'branch.created' ELSE 'branch.updated' END,
        'branch',
        p_branch_id,
        'success',
        jsonb_build_object('name', p_name, 'code', p_code, 'status', p_status)
      );
      RETURN jsonb_build_object(
        'id', v_branch.id,
        'name', v_branch.name,
        'code', v_branch.code,
        'timezone', v_branch.timezone,
        'status', v_branch.status,
        'createdAt', v_branch.created_at
      );
    END
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.list_biasharaone_members(p_actor_id text)
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id', true);
      v_user_id text := current_setting('app.user_id', true);
      v_result jsonb;
    BEGIN
      IF p_actor_id IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Administrative actor must match the authenticated identity';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM users
        WHERE business_id = v_business_id AND id = v_user_id
          AND role = 'owner' AND active
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Business owner permission is required';
      END IF;

      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', member.id,
        'fullName', member.full_name,
        'email', member.email,
        'role', member.role,
        'active', member.active,
        'branchIds', COALESCE((
          SELECT jsonb_agg(assignment.branch_id ORDER BY assignment.branch_id)
          FROM user_branch_assignments assignment
          WHERE assignment.business_id = member.business_id
            AND assignment.user_id = member.id
        ), '[]'::jsonb),
        'createdAt', member.created_at
      ) ORDER BY member.created_at, member.id), '[]'::jsonb)
      INTO v_result
      FROM users member
      WHERE member.business_id = v_business_id;
      RETURN v_result;
    END
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.manage_biasharaone_member(
      p_actor_id text,
      p_user_id text,
      p_full_name text,
      p_email text,
      p_password_hash text,
      p_role text,
      p_active boolean,
      p_branch_ids text[],
      p_create boolean
    )
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id', true);
      v_actor_id text := current_setting('app.user_id', true);
      v_context_branch_id text := current_setting('app.branch_id', true);
      v_user users;
      v_other_owner_count integer;
      v_distinct_branch_count integer;
      v_active_branch_count integer;
    BEGIN
      IF p_actor_id IS DISTINCT FROM v_actor_id THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Administrative actor must match the authenticated identity';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM users
        WHERE business_id = v_business_id AND id = v_actor_id
          AND role = 'owner' AND active
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Business owner permission is required';
      END IF;
      IF p_user_id IS NULL OR btrim(p_user_id) = '' OR p_user_id = v_actor_id THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Owners cannot change their own membership through this operation';
      END IF;
      IF p_role NOT IN ('owner', 'branch_manager', 'cashier', 'inventory_officer', 'accountant', 'auditor')
         OR p_active IS NULL
         OR COALESCE(cardinality(p_branch_ids), 0) = 0
         OR (p_create AND (
           p_full_name IS NULL OR btrim(p_full_name) = ''
           OR p_email IS NULL OR p_email <> lower(btrim(p_email))
           OR p_password_hash IS NULL OR p_password_hash !~ '^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$'
         )) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Member values are invalid';
      END IF;

      SELECT count(DISTINCT requested.branch_id)::integer,
             count(DISTINCT branch.id)::integer
      INTO v_distinct_branch_count, v_active_branch_count
      FROM unnest(p_branch_ids) requested(branch_id)
      LEFT JOIN branches branch
        ON branch.business_id = v_business_id
       AND branch.id = requested.branch_id
       AND branch.status = 'active';
      IF v_distinct_branch_count <> cardinality(p_branch_ids)
         OR v_active_branch_count <> cardinality(p_branch_ids) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'All member branches must be distinct active branches in this business';
      END IF;

      IF p_create THEN
        INSERT INTO users (id, business_id, full_name, email, role, password_hash, active)
        VALUES (p_user_id, v_business_id, btrim(p_full_name), lower(btrim(p_email)), p_role, p_password_hash, p_active)
        RETURNING * INTO v_user;
      ELSE
        SELECT * INTO v_user
        FROM users
        WHERE business_id = v_business_id AND id = p_user_id
        FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Member was not found in the authenticated business';
        END IF;
        IF v_user.role = 'owner' AND (p_role <> 'owner' OR NOT p_active) THEN
          SELECT count(*)::integer INTO v_other_owner_count
          FROM users
          WHERE business_id = v_business_id AND role = 'owner'
            AND active AND id <> p_user_id;
          IF v_other_owner_count = 0 THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'A business must retain an active owner';
          END IF;
        END IF;
        UPDATE users
        SET role = p_role, active = p_active
        WHERE business_id = v_business_id AND id = p_user_id
        RETURNING * INTO v_user;
      END IF;

      DELETE FROM user_branch_assignments
      WHERE business_id = v_business_id AND user_id = p_user_id;
      INSERT INTO user_branch_assignments (business_id, user_id, branch_id)
      SELECT v_business_id, p_user_id, requested.branch_id
      FROM unnest(p_branch_ids) requested(branch_id);

      INSERT INTO audit_logs (
        id, business_id, branch_id, actor_id, action, entity_type, entity_id, outcome, details
      ) VALUES (
        p_user_id || ':' || gen_random_uuid()::text,
        v_business_id,
        v_context_branch_id,
        v_actor_id,
        CASE WHEN p_create THEN 'member.created' ELSE 'member.updated' END,
        'user',
        p_user_id,
        'success',
        jsonb_build_object('role', p_role, 'active', p_active, 'branchIds', p_branch_ids)
      );
      RETURN jsonb_build_object(
        'id', v_user.id,
        'fullName', v_user.full_name,
        'email', v_user.email,
        'role', v_user.role,
        'active', v_user.active,
        'branchIds', to_jsonb(p_branch_ids),
        'createdAt', v_user.created_at
      );
    END
    $function$
  $definition$, v_schema);

  EXECUTE format('REVOKE ALL ON FUNCTION %I.list_biasharaone_branches(text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.manage_biasharaone_branch(text, text, text, text, text, text, boolean) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.list_biasharaone_members(text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.manage_biasharaone_member(text, text, text, text, text, text, boolean, text[], boolean) FROM PUBLIC', v_schema);
END
$migration$;
