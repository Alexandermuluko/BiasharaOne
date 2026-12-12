CREATE TABLE business_membership_role_branches (
  business_id text NOT NULL,
  user_id text NOT NULL,
  branch_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, user_id, branch_id),
  FOREIGN KEY (business_id, user_id)
    REFERENCES business_memberships(business_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, branch_id)
    REFERENCES branches(business_id, id) ON DELETE CASCADE
);

ALTER TABLE business_memberships DROP CONSTRAINT business_memberships_business_id_user_id_fkey;
ALTER TABLE business_memberships
  ADD CONSTRAINT business_memberships_business_id_user_id_fkey
  FOREIGN KEY (business_id, user_id)
  REFERENCES users(business_id, id)
  ON DELETE CASCADE;

ALTER TABLE business_memberships DROP CONSTRAINT business_memberships_business_id_role_id_fkey;
ALTER TABLE business_memberships
  ADD CONSTRAINT business_memberships_business_id_role_id_fkey
  FOREIGN KEY (business_id, role_id)
  REFERENCES custom_roles(business_id, id)
  ON DELETE SET NULL (role_id);

ALTER TABLE business_membership_role_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_membership_role_branches FORCE ROW LEVEL SECURITY;

DO $policies$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format('DROP POLICY identity_scope ON %I.business_memberships', v_schema);
  EXECUTE format($policy$
    CREATE POLICY identity_scope ON %1$I.business_memberships
    USING (
      business_id = current_setting('app.business_id', true)
      AND %1$I.has_biasharaone_business_access(
        business_id, current_setting('app.user_id', true)
      )
    )
    WITH CHECK (
      business_id = current_setting('app.business_id', true)
      AND %1$I.has_biasharaone_business_access(
        business_id, current_setting('app.user_id', true)
      )
    )
  $policy$, v_schema);

  EXECUTE format($policy$
    CREATE POLICY identity_scope ON %1$I.business_membership_role_branches
    USING (
      business_id = current_setting('app.business_id', true)
      AND %1$I.has_biasharaone_business_access(
        business_id, current_setting('app.user_id', true)
      )
    )
    WITH CHECK (
      business_id = current_setting('app.business_id', true)
      AND %1$I.has_biasharaone_business_access(
        business_id, current_setting('app.user_id', true)
      )
    )
  $policy$, v_schema);
END
$policies$;

DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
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
        )
        AND (
          NOT EXISTS (
            SELECT 1
            FROM business_memberships membership
            WHERE membership.business_id = p_business_id
              AND membership.user_id = p_user_id
              AND membership.role_id IS NOT NULL
          )
          OR NOT EXISTS (
            SELECT 1
            FROM business_membership_role_branches scope
            WHERE scope.business_id = p_business_id
              AND scope.user_id = p_user_id
          )
          OR EXISTS (
            SELECT 1
            FROM business_membership_role_branches scope
            WHERE scope.business_id = p_business_id
              AND scope.user_id = p_user_id
              AND scope.branch_id = p_branch_id
          )
        ),
        false
      )
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.list_biasharaone_member_role_assignment(
      p_actor_id text,
      p_member_id text
    ) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id', true);
      v_actor_id text := current_setting('app.user_id', true);
      v_result jsonb;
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
      IF p_member_id IS NULL OR btrim(p_member_id)='' OR p_member_id=v_actor_id THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owners cannot inspect or change their own custom role assignment';
      END IF;

      SELECT jsonb_build_object(
        'roleId', role.id,
        'roleName', role.name,
        'roleActive', role.active,
        'branchIds', COALESCE((
          SELECT jsonb_agg(scope.branch_id ORDER BY scope.branch_id)
          FROM business_membership_role_branches scope
          WHERE scope.business_id=membership.business_id
            AND scope.user_id=membership.user_id
        ), '[]'::jsonb)
      )
      INTO v_result
      FROM business_memberships membership
      JOIN users member
        ON member.business_id=membership.business_id AND member.id=membership.user_id
      JOIN custom_roles role
        ON role.business_id=membership.business_id AND role.id=membership.role_id
      WHERE membership.business_id=v_business_id
        AND membership.user_id=p_member_id
        AND member.role <> 'owner';

      IF NOT EXISTS (
        SELECT 1 FROM users
        WHERE business_id=v_business_id AND id=p_member_id AND role <> 'owner'
      ) THEN
        RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Member was not found in the authenticated business';
      END IF;
      RETURN v_result;
    END
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.manage_biasharaone_member_role_assignment(
      p_actor_id text,
      p_member_id text,
      p_role_id text,
      p_branch_ids text[],
      p_revoke boolean
    ) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id', true);
      v_actor_id text := current_setting('app.user_id', true);
      v_branch_id text := current_setting('app.branch_id', true);
      v_member users;
      v_role custom_roles;
      v_branch_count integer;
      v_result jsonb;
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
      IF p_member_id IS NULL OR btrim(p_member_id)='' OR p_member_id=v_actor_id THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owners cannot change their own custom role assignment';
      END IF;
      IF p_revoke IS NULL OR (NOT p_revoke AND (
        p_role_id IS NULL OR btrim(p_role_id)='' OR p_branch_ids IS NULL
      )) OR (p_revoke AND p_role_id IS NOT NULL) THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Custom role assignment values are invalid';
      END IF;

      SELECT * INTO v_member
      FROM users
      WHERE business_id=v_business_id AND id=p_member_id
      FOR UPDATE;
      IF NOT FOUND OR v_member.role='owner' THEN
        RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Eligible member was not found in the authenticated business';
      END IF;

      IF NOT p_revoke THEN
        SELECT * INTO v_role
        FROM custom_roles
        WHERE business_id=v_business_id AND id=p_role_id AND active
        FOR SHARE;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Active custom role was not found in the authenticated business';
        END IF;

        IF cardinality(p_branch_ids) <> cardinality(ARRAY(
          SELECT DISTINCT branch_id FROM unnest(p_branch_ids) requested(branch_id)
        )) THEN
          RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Branch restrictions must be unique';
        END IF;
        SELECT count(*)::integer INTO v_branch_count
        FROM unnest(p_branch_ids) requested(branch_id)
        JOIN user_branch_assignments assignment
          ON assignment.business_id=v_business_id
         AND assignment.user_id=p_member_id
         AND assignment.branch_id=requested.branch_id
        JOIN branches branch
          ON branch.business_id=v_business_id
         AND branch.id=requested.branch_id
         AND branch.status='active';
        IF v_branch_count <> cardinality(p_branch_ids) THEN
          RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Every restricted branch must be active and assigned to the member';
        END IF;

        INSERT INTO business_memberships(
          id,business_id,user_id,role_name,status
        ) VALUES (
          'membership:'||p_member_id,v_business_id,p_member_id,v_member.role,
          CASE WHEN v_member.active THEN 'active' ELSE 'inactive' END
        )
        ON CONFLICT (business_id,user_id) DO NOTHING;
        UPDATE business_memberships
        SET role_id=p_role_id, role_name=v_member.role,
            status=CASE WHEN v_member.active THEN 'active' ELSE 'inactive' END,
            updated_at=now()
        WHERE business_id=v_business_id AND user_id=p_member_id;

        DELETE FROM business_membership_role_branches
        WHERE business_id=v_business_id AND user_id=p_member_id;
        INSERT INTO business_membership_role_branches(business_id,user_id,branch_id)
        SELECT v_business_id,p_member_id,requested.branch_id
        FROM unnest(p_branch_ids) requested(branch_id);
      ELSE
        UPDATE business_memberships
        SET role_id=NULL, updated_at=now()
        WHERE business_id=v_business_id AND user_id=p_member_id;
        DELETE FROM business_membership_role_branches
        WHERE business_id=v_business_id AND user_id=p_member_id;
        v_role := NULL;
      END IF;

      INSERT INTO audit_logs(
        id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details
      ) VALUES (
        p_member_id||':'||gen_random_uuid()::text,
        v_business_id,v_branch_id,v_actor_id,
        CASE WHEN p_revoke THEN 'member.role_revoked' ELSE 'member.role_assigned' END,
        'business_membership',p_member_id,'success',
        jsonb_build_object(
          'roleId',CASE WHEN p_revoke THEN NULL ELSE p_role_id END,
          'branchIds',CASE WHEN p_revoke THEN '[]'::jsonb ELSE to_jsonb(p_branch_ids) END
        )
      );

      IF p_revoke THEN RETURN NULL; END IF;
      v_result := jsonb_build_object(
        'roleId',v_role.id,
        'roleName',v_role.name,
        'roleActive',v_role.active,
        'branchIds',to_jsonb(p_branch_ids)
      );
      RETURN v_result;
    END
    $function$
  $definition$, v_schema);

  EXECUTE format('REVOKE ALL ON FUNCTION %I.has_biasharaone_branch_access(text,text,text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.list_biasharaone_member_role_assignment(text,text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.manage_biasharaone_member_role_assignment(text,text,text,text[],boolean) FROM PUBLIC', v_schema);
END
$migration$;
