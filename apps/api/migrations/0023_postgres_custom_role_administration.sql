DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format($definition$
    CREATE FUNCTION %1$I.list_biasharaone_custom_roles(p_actor_id text)
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id', true);
      v_user_id text := current_setting('app.user_id', true);
    BEGIN
      IF p_actor_id IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Administrative actor must match the authenticated identity';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM users
        WHERE business_id=v_business_id AND id=v_user_id AND role='owner' AND active
      ) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Business owner permission is required';
      END IF;
      RETURN COALESCE(
        (SELECT jsonb_agg(
          jsonb_build_object(
            'id', role.id,
            'name', role.name,
            'description', role.description,
            'active', role.active,
            'permissions', COALESCE((
              SELECT jsonb_agg(permission.permission_key ORDER BY permission.permission_key)
              FROM custom_role_permissions permission
              WHERE permission.business_id=role.business_id AND permission.role_id=role.id
            ), '[]'::jsonb),
            'createdAt', role.created_at
          ) ORDER BY role.created_at, role.id
        ) FROM custom_roles role WHERE role.business_id=v_business_id),
        '[]'::jsonb
      );
    END
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.manage_biasharaone_custom_role(
      p_actor_id text,
      p_role_id text,
      p_name text,
      p_description text,
      p_active boolean,
      p_permission_keys text[],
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
      v_role custom_roles;
    BEGIN
      IF p_actor_id IS DISTINCT FROM v_actor_id THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Administrative actor must match the authenticated identity';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM users
        WHERE business_id=v_business_id AND id=v_actor_id AND role='owner' AND active
      ) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Business owner permission is required';
      END IF;
      IF p_role_id IS NULL OR btrim(p_role_id)=''
         OR p_name IS NULL OR btrim(p_name)=''
         OR p_description IS NULL OR length(p_description)>240
         OR p_active IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Custom role values are invalid';
      END IF;
      IF EXISTS (
        SELECT 1 FROM unnest(p_permission_keys) requested(key)
        LEFT JOIN custom_permissions permission ON permission.key=requested.key
        WHERE permission.key IS NULL
      ) THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Unknown permission key';
      END IF;

      IF p_create THEN
        INSERT INTO custom_roles(id,business_id,name,description,active)
        VALUES(p_role_id,v_business_id,btrim(p_name),p_description,p_active)
        RETURNING * INTO v_role;
      ELSE
        UPDATE custom_roles
        SET name=btrim(p_name), description=p_description, active=p_active
        WHERE business_id=v_business_id AND id=p_role_id
        RETURNING * INTO v_role;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Custom role was not found';
        END IF;
      END IF;

      DELETE FROM custom_role_permissions
      WHERE business_id=v_business_id AND role_id=p_role_id;
      INSERT INTO custom_role_permissions(business_id,role_id,permission_key)
      SELECT v_business_id,p_role_id,requested.key
      FROM unnest(p_permission_keys) requested(key);

      INSERT INTO audit_logs(
        id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details
      ) VALUES (
        p_role_id||':'||gen_random_uuid()::text,
        v_business_id,v_context_branch_id,v_actor_id,
        CASE WHEN p_create THEN 'role.created' ELSE 'role.updated' END,
        'custom_role',p_role_id,'success',
        jsonb_build_object('name',p_name,'active',p_active,'permissions',p_permission_keys)
      );
      RETURN jsonb_build_object(
        'id',v_role.id,
        'name',v_role.name,
        'description',v_role.description,
        'active',v_role.active,
        'permissions',to_jsonb(p_permission_keys),
        'createdAt',v_role.created_at
      );
    END
    $function$
  $definition$, v_schema);

  EXECUTE format('REVOKE ALL ON FUNCTION %I.list_biasharaone_custom_roles(text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.manage_biasharaone_custom_role(text,text,text,text,boolean,text[],boolean) FROM PUBLIC', v_schema);
END
$migration$;
