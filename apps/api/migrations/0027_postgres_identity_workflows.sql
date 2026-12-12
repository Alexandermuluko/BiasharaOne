ALTER TABLE business_memberships
  DROP CONSTRAINT business_memberships_role_name_check,
  ADD CONSTRAINT business_memberships_role_name_check
    CHECK (role_name IN ('owner','branch_manager','cashier','inventory_officer','accountant','auditor','member'));

ALTER TABLE identity_invitations
  DROP CONSTRAINT identity_invitations_role_name_check,
  DROP CONSTRAINT identity_invitations_status_check,
  ADD CONSTRAINT identity_invitations_role_name_check
    CHECK (role_name IN ('owner','branch_manager','cashier','inventory_officer','accountant','auditor','member')),
  ADD CONSTRAINT identity_invitations_status_check
    CHECK (status IN ('pending','accepted','revoked','expired','delivery_pending','delivery_failed')),
  ADD COLUMN delivery_status text NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending','captured','sent','failed')),
  ADD COLUMN delivery_attempts integer NOT NULL DEFAULT 0 CHECK (delivery_attempts >= 0),
  ADD COLUMN delivery_error text;

ALTER TABLE password_recovery_requests
  ADD COLUMN delivery_status text NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending','captured','sent','failed')),
  ADD COLUMN delivery_attempts integer NOT NULL DEFAULT 0 CHECK (delivery_attempts >= 0),
  ADD COLUMN delivery_error text,
  ADD COLUMN notification_delivery_status text NOT NULL DEFAULT 'pending'
    CHECK (notification_delivery_status IN ('pending','captured','sent','failed'));

INSERT INTO custom_permissions (key, name, description)
VALUES ('members:invite', 'Invite business members', 'Create, resend and revoke business invitations')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE identity_invitation_branches (
  invitation_id text NOT NULL REFERENCES identity_invitations(id) ON DELETE CASCADE,
  business_id text NOT NULL REFERENCES businesses(id),
  branch_id text NOT NULL,
  PRIMARY KEY (invitation_id, branch_id),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id)
);

CREATE TABLE password_recovery_rate_limits (
  scope text NOT NULL CHECK (scope IN ('ip','email')),
  key_hash char(64) NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  request_count integer NOT NULL CHECK (request_count > 0),
  window_started_at timestamptz NOT NULL,
  PRIMARY KEY (scope, key_hash)
);

CREATE UNIQUE INDEX identity_invitations_one_pending_email
  ON identity_invitations (business_id, email)
  WHERE status = 'pending';
CREATE INDEX identity_invitations_expiration
  ON identity_invitations (expires_at)
  WHERE status IN ('pending','delivery_pending');
CREATE INDEX identity_invitation_branches_scope
  ON identity_invitation_branches (business_id, branch_id, invitation_id);
CREATE INDEX password_recovery_rate_limits_expiration
  ON password_recovery_rate_limits (window_started_at);

ALTER TABLE identity_invitation_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_invitation_branches FORCE ROW LEVEL SECURITY;
ALTER TABLE password_recovery_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_recovery_rate_limits FORCE ROW LEVEL SECURITY;

DO $policies$
DECLARE
  v_schema text := current_schema();
  v_owner text := current_user;
BEGIN
  EXECUTE format('DROP POLICY identity_scope ON %I.identity_invitations', v_schema);
  EXECUTE format($policy$
    CREATE POLICY identity_scope ON %1$I.identity_invitations
    USING (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id,current_setting('app.branch_id',true),current_setting('app.user_id',true)
        )
      )
    )
    WITH CHECK (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id,current_setting('app.branch_id',true),current_setting('app.user_id',true)
        )
      )
    )
  $policy$, v_schema, v_owner);

  EXECUTE format($policy$
    CREATE POLICY identity_invitation_branches_scope ON %1$I.identity_invitation_branches
    USING (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id,current_setting('app.branch_id',true),current_setting('app.user_id',true)
        )
      )
    )
    WITH CHECK (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id,current_setting('app.branch_id',true),current_setting('app.user_id',true)
        )
      )
    )
  $policy$, v_schema, v_owner);

  EXECUTE format('DROP POLICY password_recovery_owner_only ON %I.password_recovery_requests', v_schema);
  EXECUTE format($policy$
    CREATE POLICY password_recovery_owner_only ON %1$I.password_recovery_requests
    USING (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id,current_setting('app.branch_id',true),current_setting('app.user_id',true)
        )
      )
    )
    WITH CHECK (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id,current_setting('app.branch_id',true),current_setting('app.user_id',true)
        )
      )
    )
  $policy$, v_schema, v_owner);

  EXECUTE format(
    'CREATE POLICY password_recovery_rate_limits_owner_only ON %I.password_recovery_rate_limits USING (current_user = %L) WITH CHECK (current_user = %L)',
    v_schema,v_owner,v_owner
  );
END
$policies$;

DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format($definition$
    CREATE FUNCTION %1$I.preserve_biasharaone_invited_member_role()
    RETURNS trigger
    LANGUAGE plpgsql
    SET search_path = %1$I, pg_catalog
    AS $function$
    BEGIN
      IF OLD.role_name='member' THEN NEW.role_name := 'member'; END IF;
      RETURN NEW;
    END
    $function$
  $definition$,v_schema);
  EXECUTE format(
    'CREATE TRIGGER business_membership_preserve_invited_role BEFORE UPDATE OF role_name ON %I.business_memberships FOR EACH ROW EXECUTE FUNCTION %I.preserve_biasharaone_invited_member_role()',
    v_schema,v_schema
  );
  EXECUTE format('REVOKE ALL ON FUNCTION %I.preserve_biasharaone_invited_member_role() FROM PUBLIC',v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.can_biasharaone_assign_invitation_role(
      p_actor_id text,p_role_id text
    ) RETURNS boolean
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id',true);
      v_actor_id text := current_setting('app.user_id',true);
      v_actor_role text;
      v_actor_role_id text;
      v_actor_active boolean;
      v_actor_membership_status text;
      v_actor_permissions text[];
      v_target_active boolean;
      v_permission text;
    BEGIN
      IF p_actor_id IS DISTINCT FROM v_actor_id THEN RETURN false; END IF;
      SELECT u.role,u.active,m.role_id,m.status
      INTO v_actor_role,v_actor_active,v_actor_role_id,v_actor_membership_status
      FROM users u
      LEFT JOIN business_memberships m ON m.business_id=u.business_id AND m.user_id=u.id
      WHERE u.business_id=v_business_id AND u.id=v_actor_id;
      IF NOT FOUND OR NOT v_actor_active OR v_actor_membership_status IS DISTINCT FROM 'active' THEN
        RETURN false;
      END IF;
      IF v_actor_role='owner' THEN RETURN true; END IF;
      IF v_actor_role_id IS NULL THEN
        IF v_actor_role <> 'branch_manager' THEN RETURN false; END IF;
        v_actor_permissions := ARRAY[
          'catalogue:read','catalogue:write','inventory:read','inventory:adjust',
          'inventory:approve','inventory:receive','inventory:transfer',
          'purchasing:read','purchasing:write','purchasing:approve','purchasing:return',
          'sales:read','sales:create','sales:cancel_any','sales:refund',
          'registers:read','registers:manage','tax:read','tax:configure',
          'customers:read','customers:write','suppliers:read','suppliers:write',
          'members:invite'
        ];
      ELSE
        IF NOT EXISTS (
          SELECT 1 FROM custom_roles assigned
          WHERE assigned.business_id=v_business_id
            AND assigned.id=v_actor_role_id AND assigned.active
        ) THEN RETURN false; END IF;
        SELECT COALESCE(array_agg(permission_key),ARRAY[]::text[])
        INTO v_actor_permissions
        FROM custom_role_permissions
        WHERE business_id=v_business_id AND role_id=v_actor_role_id;
      END IF;

      IF NOT (
        'members:invite'=ANY(v_actor_permissions)
        OR 'users:manage'=ANY(v_actor_permissions)
      ) THEN RETURN false; END IF;

      SELECT role.active INTO v_target_active
      FROM custom_roles role
      WHERE role.business_id=v_business_id AND role.id=p_role_id;
      IF NOT FOUND OR NOT v_target_active THEN RETURN false; END IF;

      FOR v_permission IN
        SELECT DISTINCT expanded.permission_key
        FROM custom_role_permissions target
        CROSS JOIN LATERAL unnest(
          CASE target.permission_key
            WHEN 'business:admin' THEN ARRAY['__owner_only__']
            WHEN 'roles:manage' THEN ARRAY['__owner_only__']
            WHEN 'branches:manage' THEN ARRAY['__owner_only__']
            WHEN 'users:manage' THEN ARRAY['members:invite']
            WHEN 'catalogue:manage' THEN ARRAY['catalogue:read','catalogue:write']
            WHEN 'inventory:manage' THEN ARRAY['inventory:read','inventory:adjust','inventory:approve','inventory:receive','inventory:transfer']
            WHEN 'purchasing:manage' THEN ARRAY['purchasing:read','purchasing:write','purchasing:approve','purchasing:return','suppliers:read','suppliers:write']
            WHEN 'pos:manage' THEN ARRAY['sales:read','sales:create','sales:cancel_any','sales:refund','registers:read','registers:manage']
            WHEN 'financial:read' THEN ARRAY['sales:read','registers:read']
            WHEN 'customer:manage' THEN ARRAY['customers:read','customers:write']
            ELSE ARRAY[target.permission_key]
          END
        ) expanded(permission_key)
        WHERE target.business_id=v_business_id AND target.role_id=p_role_id
      LOOP
        IF NOT (
          v_permission=ANY(v_actor_permissions)
          OR ('catalogue:manage'=ANY(v_actor_permissions) AND v_permission IN ('catalogue:read','catalogue:write'))
          OR ('inventory:manage'=ANY(v_actor_permissions) AND v_permission IN ('inventory:read','inventory:adjust','inventory:approve','inventory:receive','inventory:transfer'))
          OR ('purchasing:manage'=ANY(v_actor_permissions) AND v_permission IN ('purchasing:read','purchasing:write','purchasing:approve','purchasing:return','suppliers:read','suppliers:write'))
          OR ('pos:manage'=ANY(v_actor_permissions) AND v_permission IN ('sales:read','sales:create','sales:cancel_any','sales:refund','registers:read','registers:manage'))
          OR ('financial:read'=ANY(v_actor_permissions) AND v_permission IN ('sales:read','registers:read'))
          OR ('customer:manage'=ANY(v_actor_permissions) AND v_permission IN ('customers:read','customers:write'))
        ) THEN RETURN false; END IF;
      END LOOP;
      RETURN true;
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.can_biasharaone_invite_branches(
      p_actor_id text,p_branch_ids text[]
    ) RETURNS boolean
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id',true);
      v_actor_role text;
      v_role_id text;
      v_actor_active boolean;
      v_membership_status text;
      v_count integer;
      v_expected integer;
    BEGIN
      IF p_actor_id IS DISTINCT FROM current_setting('app.user_id',true)
        OR p_branch_ids IS NULL
        OR cardinality(p_branch_ids) <> cardinality(ARRAY(
          SELECT DISTINCT branch_id FROM unnest(p_branch_ids) requested(branch_id)
        )) THEN RETURN false; END IF;
      SELECT u.role,u.active,m.role_id,m.status
      INTO v_actor_role,v_actor_active,v_role_id,v_membership_status
      FROM users u
      LEFT JOIN business_memberships m ON m.business_id=u.business_id AND m.user_id=u.id
      WHERE u.business_id=v_business_id AND u.id=p_actor_id;
      IF NOT FOUND OR NOT v_actor_active OR v_membership_status IS DISTINCT FROM 'active' THEN
        RETURN false;
      END IF;
      IF v_actor_role='owner' THEN
        IF cardinality(p_branch_ids)=0 THEN RETURN true; END IF;
        SELECT count(*)::integer INTO v_count
        FROM unnest(p_branch_ids) requested(branch_id)
        JOIN branches b ON b.business_id=v_business_id AND b.id=requested.branch_id AND b.status='active';
        RETURN v_count=cardinality(p_branch_ids);
      END IF;

      IF cardinality(p_branch_ids)=0 THEN
        SELECT count(*)::integer INTO v_expected FROM branches
        WHERE business_id=v_business_id AND status='active';
        SELECT count(*)::integer INTO v_count
        FROM branches branch
        JOIN user_branch_assignments assignment
          ON assignment.business_id=branch.business_id AND assignment.branch_id=branch.id
         AND assignment.user_id=p_actor_id
        WHERE branch.business_id=v_business_id AND branch.status='active'
          AND (
            v_role_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM business_membership_role_branches scoped
              WHERE scoped.business_id=v_business_id AND scoped.user_id=p_actor_id
            ) OR EXISTS (
              SELECT 1 FROM business_membership_role_branches scoped
              WHERE scoped.business_id=v_business_id AND scoped.user_id=p_actor_id
                AND scoped.branch_id=branch.id
            )
          );
        RETURN v_count=v_expected;
      END IF;

      SELECT count(*)::integer INTO v_count
      FROM unnest(p_branch_ids) requested(branch_id)
      JOIN user_branch_assignments assignment
        ON assignment.business_id=v_business_id AND assignment.user_id=p_actor_id
       AND assignment.branch_id=requested.branch_id
      JOIN branches branch
        ON branch.business_id=v_business_id AND branch.id=requested.branch_id
       AND branch.status='active'
      WHERE v_role_id IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM business_membership_role_branches scoped
          WHERE scoped.business_id=v_business_id AND scoped.user_id=p_actor_id
        )
        OR EXISTS (
          SELECT 1 FROM business_membership_role_branches scoped
          WHERE scoped.business_id=v_business_id AND scoped.user_id=p_actor_id
            AND scoped.branch_id=requested.branch_id
        );
      RETURN v_count=cardinality(p_branch_ids);
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.list_biasharaone_invitation_roles(p_actor_id text)
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM users u
        JOIN business_memberships m ON m.business_id=u.business_id AND m.user_id=u.id
        WHERE u.business_id=current_setting('app.business_id',true)
          AND u.id=current_setting('app.user_id',true)
          AND u.active AND m.status='active'
          AND (
            u.role='owner'
            OR (m.role_id IS NULL AND u.role='branch_manager')
            OR EXISTS (
              SELECT 1 FROM custom_role_permissions p
              WHERE p.business_id=m.business_id AND p.role_id=m.role_id
                AND p.permission_key IN ('members:invite','users:manage')
            )
          )
      ) OR p_actor_id IS DISTINCT FROM current_setting('app.user_id',true) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Member invitation permission is required';
      END IF;
      RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id',role.id,'name',role.name,'description',role.description,
          'permissions',COALESCE((
            SELECT jsonb_agg(p.permission_key ORDER BY p.permission_key)
            FROM custom_role_permissions p
            WHERE p.business_id=role.business_id AND p.role_id=role.id
          ),'[]'::jsonb)
        ) ORDER BY role.name,role.id)
        FROM custom_roles role
        WHERE role.business_id=current_setting('app.business_id',true)
          AND role.active
          AND %1$I.can_biasharaone_assign_invitation_role(p_actor_id,role.id)
      ),'[]'::jsonb);
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.list_biasharaone_invitation_branches(p_actor_id text)
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    BEGIN
      IF p_actor_id IS DISTINCT FROM current_setting('app.user_id',true)
        OR NOT EXISTS (
          SELECT 1 FROM users u
          JOIN business_memberships m ON m.business_id=u.business_id AND m.user_id=u.id
          WHERE u.business_id=current_setting('app.business_id',true)
            AND u.id=p_actor_id AND u.active AND m.status='active'
            AND (
              u.role='owner'
              OR (m.role_id IS NULL AND u.role='branch_manager')
              OR EXISTS (
                SELECT 1 FROM custom_role_permissions p
                WHERE p.business_id=m.business_id AND p.role_id=m.role_id
                  AND p.permission_key IN ('members:invite','users:manage')
              )
            )
        ) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Member invitation permission is required';
      END IF;
      RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id',branch.id,'name',branch.name) ORDER BY branch.name,branch.id)
        FROM branches branch
        JOIN user_branch_assignments assignment
          ON assignment.business_id=branch.business_id AND assignment.branch_id=branch.id
         AND assignment.user_id=p_actor_id
        LEFT JOIN business_memberships membership
          ON membership.business_id=branch.business_id AND membership.user_id=p_actor_id
        WHERE branch.business_id=current_setting('app.business_id',true)
          AND branch.status='active'
          AND (
            membership.role_id IS NULL
            OR NOT EXISTS (
              SELECT 1 FROM business_membership_role_branches scoped
              WHERE scoped.business_id=membership.business_id AND scoped.user_id=membership.user_id
            )
            OR EXISTS (
              SELECT 1 FROM business_membership_role_branches scoped
              WHERE scoped.business_id=membership.business_id
                AND scoped.user_id=membership.user_id AND scoped.branch_id=branch.id
            )
          )
      ),'[]'::jsonb);
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.create_biasharaone_invitation(
      p_actor_id text,p_invitation_id text,p_email text,p_full_name text,
      p_role_id text,p_token_hash text,p_expires_at timestamptz,p_branch_ids text[]
    ) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id',true);
      v_actor_role text;
      v_existing_business text;
      v_existing_role text;
      v_existing_status text;
      v_invitation identity_invitations;
    BEGIN
      IF p_actor_id IS DISTINCT FROM current_setting('app.user_id',true)
        OR p_email IS NULL OR p_email<>lower(btrim(p_email))
        OR length(p_email)>254 OR position('@' in p_email)<2
        OR p_full_name IS NULL OR length(btrim(p_full_name))<2 OR length(p_full_name)>120
        OR p_invitation_id IS NULL OR p_role_id IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$'
        OR p_expires_at<=now() THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invitation values are invalid';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(v_business_id||':'||p_email,0));
      IF NOT %1$I.can_biasharaone_assign_invitation_role(p_actor_id,p_role_id)
        OR NOT %1$I.can_biasharaone_invite_branches(p_actor_id,p_branch_ids) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Invitation role or branch scope exceeds the inviter authority';
      END IF;
      SELECT u.business_id,u.role,m.status INTO v_existing_business,v_existing_role,v_existing_status
      FROM users u LEFT JOIN business_memberships m
        ON m.business_id=u.business_id AND m.user_id=u.id
      WHERE u.email=p_email;
      IF FOUND THEN
        IF v_existing_business<>v_business_id OR v_existing_role='owner' OR v_existing_status='active' THEN
          RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='IDENTITY_INVITATION_CONFLICT';
        END IF;
      END IF;
      IF EXISTS (
        SELECT 1 FROM identity_invitations
        WHERE business_id=v_business_id AND email=p_email AND status='pending' AND expires_at>now()
      ) THEN
        RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='IDENTITY_INVITATION_CONFLICT';
      END IF;
      IF (SELECT count(*) FROM identity_invitations
          WHERE business_id=v_business_id AND invited_by=p_actor_id
            AND created_at>=now()-interval '1 hour')>=20 THEN
        RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='IDENTITY_INVITATION_RATE_LIMITED';
      END IF;
      UPDATE identity_invitations
      SET status='delivery_failed',delivery_status='failed',
          delivery_error='superseded_by_new_delivery',delivery_attempts=delivery_attempts+1
      WHERE business_id=v_business_id AND email=p_email AND status='delivery_pending';
      INSERT INTO identity_invitations(
        id,business_id,email,full_name,role_name,role_id,token_hash,status,
        expires_at,invited_by,delivery_status
      ) VALUES (
        p_invitation_id,v_business_id,p_email,btrim(p_full_name),'member',p_role_id,
        p_token_hash,'delivery_pending',p_expires_at,p_actor_id,'pending'
      ) RETURNING * INTO v_invitation;
      INSERT INTO identity_invitation_branches(invitation_id,business_id,branch_id)
      SELECT p_invitation_id,v_business_id,branch_id FROM unnest(p_branch_ids) requested(branch_id);
      INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
      VALUES (
        p_invitation_id||':'||gen_random_uuid()::text,v_business_id,
        current_setting('app.branch_id',true),p_actor_id,'invitation.created',
        'identity_invitation',p_invitation_id,'success',
        jsonb_build_object('roleId',p_role_id,'branchIds',p_branch_ids)
      );
      RETURN jsonb_build_object(
        'id',v_invitation.id,'email',v_invitation.email,'fullName',v_invitation.full_name,
        'roleId',v_invitation.role_id,'roleName',COALESCE((SELECT name FROM custom_roles WHERE business_id=v_business_id AND id=p_role_id),''),
        'branchIds',to_jsonb(p_branch_ids),'status',v_invitation.status,
        'deliveryStatus',v_invitation.delivery_status,'expiresAt',v_invitation.expires_at,
        'createdAt',v_invitation.created_at,'acceptedAt',v_invitation.accepted_at,'revokedAt',v_invitation.revoked_at
      );
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.list_biasharaone_invitations(p_actor_id text)
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_result jsonb;
    BEGIN
      IF p_actor_id IS DISTINCT FROM current_setting('app.user_id',true)
        OR NOT EXISTS (
          SELECT 1 FROM users u JOIN business_memberships m
            ON m.business_id=u.business_id AND m.user_id=u.id
          WHERE u.business_id=current_setting('app.business_id',true)
            AND u.id=p_actor_id AND u.active AND m.status='active'
            AND (
              u.role='owner'
              OR (m.role_id IS NULL AND u.role='branch_manager')
              OR EXISTS (
                SELECT 1 FROM custom_role_permissions p
                WHERE p.business_id=m.business_id AND p.role_id=m.role_id
                  AND p.permission_key IN ('members:invite','users:manage')
              )
            )
        ) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Member invitation permission is required';
      END IF;
      UPDATE identity_invitations SET status='expired'
      WHERE business_id=current_setting('app.business_id',true)
        AND status='pending' AND expires_at<=now();
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',i.id,'email',i.email,'fullName',i.full_name,'roleId',i.role_id,
        'roleName',COALESCE(role.name,''),'branchIds',COALESCE((
          SELECT jsonb_agg(scope.branch_id ORDER BY scope.branch_id)
          FROM identity_invitation_branches scope WHERE scope.invitation_id=i.id
        ),'[]'::jsonb),'status',i.status,'deliveryStatus',i.delivery_status,
        'expiresAt',i.expires_at,'createdAt',i.created_at,
        'acceptedAt',i.accepted_at,'revokedAt',i.revoked_at
      ) ORDER BY i.created_at DESC),'[]'::jsonb)
      INTO v_result
      FROM identity_invitations i
      LEFT JOIN custom_roles role ON role.business_id=i.business_id AND role.id=i.role_id
      WHERE i.business_id=current_setting('app.business_id',true)
        AND %1$I.can_biasharaone_invite_branches(
          p_actor_id,COALESCE((
            SELECT array_agg(scope.branch_id ORDER BY scope.branch_id)
            FROM identity_invitation_branches scope WHERE scope.invitation_id=i.id
          ),ARRAY[]::text[])
        );
      RETURN v_result;
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.finalize_biasharaone_invitation_delivery(
      p_actor_id text,p_invitation_id text,p_delivery_status text
    ) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id',true);
      v_invitation identity_invitations;
      v_branches text[];
    BEGIN
      IF p_delivery_status NOT IN ('sent','captured') THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid email delivery status';
      END IF;
      SELECT * INTO v_invitation FROM identity_invitations
      WHERE business_id=v_business_id AND id=p_invitation_id AND status='delivery_pending'
      FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Invitation delivery was superseded'; END IF;
      SELECT COALESCE(array_agg(branch_id ORDER BY branch_id),ARRAY[]::text[])
      INTO v_branches FROM identity_invitation_branches WHERE invitation_id=p_invitation_id;
      IF NOT %1$I.can_biasharaone_assign_invitation_role(p_actor_id,v_invitation.role_id)
        OR NOT %1$I.can_biasharaone_invite_branches(p_actor_id,v_branches) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Invitation authority changed before delivery completed';
      END IF;
      UPDATE identity_invitations
      SET status='revoked',revoked_at=now()
      WHERE business_id=v_business_id AND email=v_invitation.email
        AND id<>p_invitation_id AND status='pending';
      UPDATE identity_invitations
      SET status='pending',delivery_status=p_delivery_status,
          delivery_attempts=delivery_attempts+1,delivery_error=NULL
      WHERE id=p_invitation_id RETURNING * INTO v_invitation;
      INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
      VALUES (
        p_invitation_id||':'||gen_random_uuid()::text,v_business_id,
        current_setting('app.branch_id',true),p_actor_id,'invitation.delivery_accepted',
        'identity_invitation',p_invitation_id,'success',jsonb_build_object('deliveryStatus',p_delivery_status)
      );
      RETURN jsonb_build_object('id',v_invitation.id,'status',v_invitation.status,'deliveryStatus',v_invitation.delivery_status);
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.fail_biasharaone_invitation_delivery(
      p_actor_id text,p_invitation_id text,p_error_code text
    ) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id',true);
      v_invitation identity_invitations;
      v_branches text[];
    BEGIN
      IF p_error_code NOT IN ('provider_unavailable','provider_rejected','network_error','superseded') THEN
        p_error_code := 'provider_rejected';
      END IF;
      IF p_actor_id IS DISTINCT FROM current_setting('app.user_id',true) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Administrative actor must match the authenticated identity';
      END IF;
      SELECT * INTO v_invitation FROM identity_invitations
      WHERE business_id=v_business_id AND id=p_invitation_id
        AND invited_by=p_actor_id AND status='delivery_pending'
      FOR UPDATE;
      IF NOT FOUND THEN RETURN; END IF;
      SELECT COALESCE(array_agg(branch_id ORDER BY branch_id),ARRAY[]::text[])
      INTO v_branches FROM identity_invitation_branches WHERE invitation_id=p_invitation_id;
      IF NOT %1$I.can_biasharaone_invite_branches(p_actor_id,v_branches) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Invitation branch scope is not authorized';
      END IF;
      UPDATE identity_invitations SET status='delivery_failed',delivery_status='failed',
        delivery_attempts=delivery_attempts+1,delivery_error=p_error_code
      WHERE business_id=v_business_id AND id=p_invitation_id AND invited_by=p_actor_id
        AND status='delivery_pending';
      IF FOUND THEN
        INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
        VALUES (
          p_invitation_id||':'||gen_random_uuid()::text,v_business_id,
          current_setting('app.branch_id',true),p_actor_id,'invitation.delivery_failed',
          'identity_invitation',p_invitation_id,'failure',jsonb_build_object('errorCode',p_error_code)
        );
      END IF;
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.prepare_biasharaone_invitation_resend(
      p_actor_id text,p_invitation_id text,p_new_id text,
      p_token_hash text,p_expires_at timestamptz
    ) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id',true);
      v_old identity_invitations;
      v_new identity_invitations;
      v_branches text[];
    BEGIN
      SELECT * INTO v_old FROM identity_invitations
      WHERE business_id=v_business_id AND id=p_invitation_id
        AND (
          status IN ('pending','delivery_failed')
          OR (status='expired' AND expires_at<=now())
        )
      FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Invitation not found'; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(v_business_id||':'||v_old.email,0));
      SELECT COALESCE(array_agg(branch_id ORDER BY branch_id),ARRAY[]::text[])
      INTO v_branches FROM identity_invitation_branches WHERE invitation_id=v_old.id;
      IF NOT %1$I.can_biasharaone_assign_invitation_role(p_actor_id,v_old.role_id)
        OR NOT %1$I.can_biasharaone_invite_branches(p_actor_id,v_branches) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Invitation authority is insufficient';
      END IF;
      UPDATE identity_invitations SET status='delivery_failed',delivery_status='failed',
        delivery_error='superseded_by_resend',delivery_attempts=delivery_attempts+1
      WHERE business_id=v_business_id AND email=v_old.email AND status='delivery_pending';
      INSERT INTO identity_invitations(
        id,business_id,email,full_name,role_name,role_id,token_hash,status,
        expires_at,invited_by,delivery_status
      ) VALUES (
        p_new_id,v_business_id,v_old.email,v_old.full_name,'member',v_old.role_id,
        p_token_hash,'delivery_pending',p_expires_at,p_actor_id,'pending'
      ) RETURNING * INTO v_new;
      INSERT INTO identity_invitation_branches(invitation_id,business_id,branch_id)
      SELECT p_new_id,v_business_id,branch_id FROM unnest(v_branches) requested(branch_id);
      INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
      VALUES (
        p_new_id||':'||gen_random_uuid()::text,v_business_id,
        current_setting('app.branch_id',true),p_actor_id,'invitation.resent',
        'identity_invitation',v_old.id,'success',jsonb_build_object('replacementId',p_new_id)
      );
      RETURN jsonb_build_object(
        'id',v_new.id,'email',v_new.email,'fullName',v_new.full_name,
        'roleId',v_new.role_id,'roleName',COALESCE((SELECT name FROM custom_roles WHERE business_id=v_business_id AND id=v_new.role_id),''),
        'branchIds',to_jsonb(v_branches),'status',v_new.status,
        'deliveryStatus',v_new.delivery_status,'expiresAt',v_new.expires_at,
        'createdAt',v_new.created_at,'acceptedAt',v_new.accepted_at,'revokedAt',v_new.revoked_at
      );
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.revoke_biasharaone_invitation(
      p_actor_id text,p_invitation_id text
    ) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_business_id text := current_setting('app.business_id',true);
      v_invitation identity_invitations;
      v_branches text[];
    BEGIN
      SELECT * INTO v_invitation FROM identity_invitations
      WHERE business_id=v_business_id AND id=p_invitation_id AND status='pending'
      FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Invitation not found'; END IF;
      SELECT COALESCE(array_agg(branch_id ORDER BY branch_id),ARRAY[]::text[])
      INTO v_branches FROM identity_invitation_branches WHERE invitation_id=p_invitation_id;
      IF NOT %1$I.can_biasharaone_assign_invitation_role(p_actor_id,v_invitation.role_id)
        OR NOT %1$I.can_biasharaone_invite_branches(p_actor_id,v_branches) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Invitation authority is insufficient';
      END IF;
      UPDATE identity_invitations SET status='revoked',revoked_at=now()
      WHERE id=p_invitation_id;
      INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
      VALUES (
        p_invitation_id||':'||gen_random_uuid()::text,v_business_id,
        current_setting('app.branch_id',true),p_actor_id,'invitation.revoked',
        'identity_invitation',p_invitation_id,'success','{}'::jsonb
      );
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.accept_biasharaone_invitation(
      p_token_hash text,p_existing_user_id text,p_new_user_id text,
      p_password_hash text,p_session_hash text
    ) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_invitation identity_invitations;
      v_user users;
      v_branches text[];
      v_membership_status text;
      v_now timestamptz := now();
    BEGIN
      IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN RETURN NULL; END IF;
      SELECT * INTO v_invitation FROM identity_invitations
      WHERE token_hash=p_token_hash AND status='pending' AND expires_at>v_now
      FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT COALESCE(array_agg(branch_id ORDER BY branch_id),ARRAY[]::text[])
      INTO v_branches FROM identity_invitation_branches WHERE invitation_id=v_invitation.id;
      IF cardinality(v_branches)=0 THEN
        SELECT COALESCE(array_agg(id ORDER BY id),ARRAY[]::text[])
        INTO v_branches FROM branches
        WHERE business_id=v_invitation.business_id AND status='active';
      END IF;
      IF cardinality(v_branches)=0 THEN RETURN NULL; END IF;

      IF p_existing_user_id IS NOT NULL THEN
          SELECT m.status INTO v_membership_status
          FROM business_memberships m
          WHERE m.business_id=v_invitation.business_id AND m.user_id=p_existing_user_id
          FOR UPDATE;
          SELECT u.* INTO v_user
          FROM users u
          WHERE u.id=p_existing_user_id AND u.business_id=v_invitation.business_id
            AND u.email=v_invitation.email AND u.active AND u.role<>'owner'
          FOR UPDATE;
        IF NOT FOUND OR v_membership_status='active' THEN RETURN NULL; END IF;
      ELSE
        IF p_new_user_id IS NULL OR p_password_hash IS NULL OR p_session_hash IS NULL
          OR p_session_hash !~ '^[a-f0-9]{64}$'
          OR p_password_hash IS NULL
          OR split_part(p_password_hash,'$',1)<>'scrypt'
          OR split_part(p_password_hash,'$',2)<>'32768'
          OR split_part(p_password_hash,'$',3)<>'8'
          OR split_part(p_password_hash,'$',4)<>'1'
          OR split_part(p_password_hash,'$',5)!~'^[A-Za-z0-9+/]{22}==$'
          OR split_part(p_password_hash,'$',6)!~'^[A-Za-z0-9+/]{86}==$' THEN
          RETURN NULL;
        END IF;
        INSERT INTO users(id,business_id,full_name,email,role,password_hash,active)
        VALUES(p_new_user_id,v_invitation.business_id,v_invitation.full_name,v_invitation.email,'auditor',p_password_hash,true)
        ON CONFLICT (email) DO NOTHING
        RETURNING * INTO v_user;
        IF NOT FOUND THEN RETURN NULL; END IF;
      END IF;

      DELETE FROM user_branch_assignments
      WHERE business_id=v_invitation.business_id AND user_id=v_user.id;
      INSERT INTO user_branch_assignments(business_id,user_id,branch_id)
      SELECT v_invitation.business_id,v_user.id,branch_id
      FROM unnest(v_branches) requested(branch_id)
      JOIN branches branch ON branch.business_id=v_invitation.business_id
        AND branch.id=requested.branch_id AND branch.status='active';
      IF NOT FOUND THEN RETURN NULL; END IF;

      INSERT INTO business_memberships(id,business_id,user_id,role_id,role_name,status)
      VALUES('membership:'||v_user.id,v_invitation.business_id,v_user.id,v_invitation.role_id,'member','active')
      ON CONFLICT (business_id,user_id) DO UPDATE
      SET role_id=EXCLUDED.role_id,role_name='member',status='active',updated_at=v_now;
      DELETE FROM business_membership_role_branches
      WHERE business_id=v_invitation.business_id AND user_id=v_user.id;
      INSERT INTO business_membership_role_branches(business_id,user_id,branch_id)
      SELECT v_invitation.business_id,v_user.id,branch_id
      FROM identity_invitation_branches WHERE invitation_id=v_invitation.id;

      IF p_existing_user_id IS NULL THEN
        INSERT INTO sessions(token_hash,business_id,user_id,created_at,expires_at)
        VALUES(p_session_hash,v_invitation.business_id,v_user.id,v_now,v_now+interval '12 hours');
      END IF;
      UPDATE identity_invitations SET status='accepted',accepted_at=v_now
      WHERE id=v_invitation.id;
      PERFORM pg_catalog.set_config('app.business_id',v_invitation.business_id,true);
      PERFORM pg_catalog.set_config('app.branch_id',v_branches[1],true);
      PERFORM pg_catalog.set_config('app.user_id',v_user.id,true);
      INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
      VALUES (
        v_invitation.id||':'||gen_random_uuid()::text,v_invitation.business_id,v_branches[1],
        v_user.id,'invitation.accepted','identity_invitation',v_invitation.id,'success','{}'::jsonb
      );
      RETURN jsonb_build_object(
        'id',v_user.id,'businessId',v_user.business_id,'fullName',v_user.full_name,
        'email',v_user.email,'role','member','branchIds',to_jsonb(v_branches)
      );
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.request_biasharaone_password_recovery(
      p_email text,p_token_hash text,p_expires_at timestamptz,
      p_ip_hash text,p_email_hash text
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
      IF p_email IS NULL OR p_email<>lower(btrim(p_email)) OR length(p_email)>254
        OR p_token_hash !~ '^[a-f0-9]{64}$' OR p_ip_hash !~ '^[a-f0-9]{64}$'
        OR p_email_hash !~ '^[a-f0-9]{64}$' OR p_expires_at<=now() THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Password recovery request is invalid';
      END IF;
      FOR v_key IN
        SELECT * FROM (VALUES
          ('email'::text,p_email_hash,5),
          ('ip'::text,p_ip_hash,20)
        ) AS limits(scope,key_hash,maximum)
        ORDER BY scope,key_hash
      LOOP
        INSERT INTO password_recovery_rate_limits(scope,key_hash,request_count,window_started_at)
        VALUES(v_key.scope,v_key.key_hash,1,now())
        ON CONFLICT(scope,key_hash) DO UPDATE
        SET request_count=CASE
              WHEN password_recovery_rate_limits.window_started_at<=now()-interval '1 hour' THEN 1
              ELSE password_recovery_rate_limits.request_count+1
            END,
            window_started_at=CASE
              WHEN password_recovery_rate_limits.window_started_at<=now()-interval '1 hour' THEN now()
              ELSE password_recovery_rate_limits.window_started_at
            END
        RETURNING request_count INTO v_count;
        IF v_count>v_key.maximum THEN v_limited := true; END IF;
      END LOOP;
      IF v_limited THEN RETURN jsonb_build_object('issued',false); END IF;

      SELECT * INTO v_user FROM users WHERE email=p_email AND active FOR UPDATE;
      IF NOT FOUND OR NOT EXISTS (
        SELECT 1 FROM businesses WHERE id=v_user.business_id AND status='active'
      ) THEN RETURN jsonb_build_object('issued',false); END IF;
      SELECT assignment.branch_id INTO v_branch_id
      FROM user_branch_assignments assignment
      JOIN branches branch ON branch.business_id=assignment.business_id
        AND branch.id=assignment.branch_id AND branch.status='active'
      WHERE assignment.business_id=v_user.business_id AND assignment.user_id=v_user.id
      ORDER BY assignment.branch_id LIMIT 1;
      IF v_branch_id IS NULL THEN RETURN jsonb_build_object('issued',false); END IF;
      PERFORM pg_catalog.set_config('app.business_id',v_user.business_id,true);
      PERFORM pg_catalog.set_config('app.branch_id',v_branch_id,true);
      PERFORM pg_catalog.set_config('app.user_id',v_user.id,true);
      UPDATE password_recovery_requests
      SET status='revoked'
      WHERE user_id=v_user.id AND status='pending';
      INSERT INTO password_recovery_requests(
        id,business_id,user_id,email,token_hash,status,expires_at,delivery_status
      ) VALUES (
        gen_random_uuid()::text,v_user.business_id,v_user.id,v_user.email,
        p_token_hash,'pending',p_expires_at,'pending'
      ) RETURNING * INTO v_request;
      INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
      VALUES (
        v_request.id||':'||gen_random_uuid()::text,v_user.business_id,v_branch_id,
        v_user.id,'password_recovery.requested','password_recovery',v_request.id,'success','{}'::jsonb
      );
      RETURN jsonb_build_object(
        'issued',true,'requestId',v_request.id,'email',v_user.email,'fullName',v_user.full_name
      );
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.update_biasharaone_recovery_delivery(
      p_token_hash text,p_delivery_status text,p_error_code text
    ) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_request password_recovery_requests;
      v_branch_id text;
    BEGIN
      IF p_delivery_status NOT IN ('sent','captured','failed') THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid recovery delivery status';
      END IF;
      UPDATE password_recovery_requests
      SET delivery_status=p_delivery_status,
          delivery_attempts=delivery_attempts+1,
          delivery_error=CASE WHEN p_delivery_status='failed' THEN
            CASE WHEN p_error_code IN ('provider_unavailable','provider_rejected','network_error')
              THEN p_error_code ELSE 'provider_rejected' END
            ELSE NULL END,
          status=CASE WHEN p_delivery_status='failed' AND status='pending' THEN 'revoked' ELSE status END
      WHERE token_hash=p_token_hash AND status='pending'
      RETURNING * INTO v_request;
      IF FOUND THEN
        SELECT assignment.branch_id INTO v_branch_id
        FROM user_branch_assignments assignment
        JOIN branches branch ON branch.business_id=assignment.business_id
          AND branch.id=assignment.branch_id AND branch.status='active'
        WHERE assignment.business_id=v_request.business_id
          AND assignment.user_id=v_request.user_id
        ORDER BY assignment.branch_id LIMIT 1;
        IF v_branch_id IS NULL THEN
          RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Recovery identity no longer has an active branch';
        END IF;
        PERFORM pg_catalog.set_config('app.business_id',v_request.business_id,true);
        PERFORM pg_catalog.set_config('app.branch_id',v_branch_id,true);
        PERFORM pg_catalog.set_config('app.user_id',v_request.user_id,true);
        INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
        VALUES (
          v_request.id||':'||gen_random_uuid()::text,v_request.business_id,NULL,v_request.user_id,
          'password_recovery.delivery_'||p_delivery_status,'password_recovery',v_request.id,
          CASE WHEN p_delivery_status='failed' THEN 'failure' ELSE 'success' END,
          jsonb_build_object('deliveryStatus',p_delivery_status)
        );
      END IF;
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.complete_biasharaone_password_recovery(
      p_token_hash text,p_password_hash text
    ) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_request password_recovery_requests;
      v_user users;
      v_branch_id text;
      v_now timestamptz := now();
    BEGIN
      IF p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$'
        OR p_password_hash IS NULL
        OR split_part(p_password_hash,'$',1)<>'scrypt'
        OR split_part(p_password_hash,'$',2)<>'32768'
        OR split_part(p_password_hash,'$',3)<>'8'
        OR split_part(p_password_hash,'$',4)<>'1'
        OR split_part(p_password_hash,'$',5)!~'^[A-Za-z0-9+/]{22}==$'
        OR split_part(p_password_hash,'$',6)!~'^[A-Za-z0-9+/]{86}==$' THEN RETURN NULL; END IF;
      SELECT * INTO v_request FROM password_recovery_requests
      WHERE token_hash=p_token_hash AND status='pending' AND expires_at>v_now
      FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT * INTO v_user FROM users
      WHERE business_id=v_request.business_id AND id=v_request.user_id
        AND email=v_request.email AND active FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      UPDATE users SET password_hash=p_password_hash
      WHERE business_id=v_user.business_id AND id=v_user.id;
      DELETE FROM sessions WHERE business_id=v_user.business_id AND user_id=v_user.id;
      UPDATE password_recovery_requests
      SET status='used',used_at=v_now
      WHERE id=v_request.id;
      UPDATE password_recovery_requests
      SET status='revoked'
      WHERE user_id=v_user.id AND id<>v_request.id AND status='pending';
      SELECT assignment.branch_id INTO v_branch_id
      FROM user_branch_assignments assignment
      JOIN branches branch ON branch.business_id=assignment.business_id
        AND branch.id=assignment.branch_id AND branch.status='active'
      WHERE assignment.business_id=v_user.business_id AND assignment.user_id=v_user.id
      ORDER BY assignment.branch_id LIMIT 1;
      IF v_branch_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Recovery identity no longer has an active branch';
      END IF;
      PERFORM pg_catalog.set_config('app.business_id',v_user.business_id,true);
      PERFORM pg_catalog.set_config('app.branch_id',v_branch_id,true);
      PERFORM pg_catalog.set_config('app.user_id',v_user.id,true);
      INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
      VALUES (
        v_request.id||':'||gen_random_uuid()::text,v_user.business_id,v_branch_id,
        v_user.id,        'password_recovery.completed','password_recovery',v_request.id,'success','{}'::jsonb
      );
      RETURN jsonb_build_object(
        'requestId',v_request.id,'email',v_user.email,'fullName',v_user.full_name
      );
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.update_biasharaone_recovery_notification(
      p_token_hash text,p_delivery_status text
    ) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    DECLARE
      v_request password_recovery_requests;
      v_branch_id text;
    BEGIN
      IF p_delivery_status NOT IN ('sent','captured','failed') THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid recovery notification status';
      END IF;
      UPDATE password_recovery_requests
      SET notification_delivery_status=p_delivery_status
      WHERE token_hash=p_token_hash AND status='used'
      RETURNING * INTO v_request;
      IF FOUND THEN
        SELECT assignment.branch_id INTO v_branch_id
        FROM user_branch_assignments assignment
        JOIN branches branch ON branch.business_id=assignment.business_id
          AND branch.id=assignment.branch_id AND branch.status='active'
        WHERE assignment.business_id=v_request.business_id
          AND assignment.user_id=v_request.user_id
        ORDER BY assignment.branch_id LIMIT 1;
        IF v_branch_id IS NULL THEN
          RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='Recovery identity no longer has an active branch';
        END IF;
        PERFORM pg_catalog.set_config('app.business_id',v_request.business_id,true);
        PERFORM pg_catalog.set_config('app.branch_id',v_branch_id,true);
        PERFORM pg_catalog.set_config('app.user_id',v_request.user_id,true);
        INSERT INTO audit_logs(id,business_id,branch_id,actor_id,action,entity_type,entity_id,outcome,details)
        VALUES (
          v_request.id||':'||gen_random_uuid()::text,v_request.business_id,NULL,v_request.user_id,
          'password_recovery.notification_'||p_delivery_status,'password_recovery',v_request.id,
          CASE WHEN p_delivery_status='failed' THEN 'failure' ELSE 'success' END,
          jsonb_build_object('deliveryStatus',p_delivery_status)
        );
      END IF;
    END
    $function$
  $definition$,v_schema);

  EXECUTE format($definition$
    CREATE OR REPLACE FUNCTION %1$I.resolve_biasharaone_authorization()
    RETURNS jsonb
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT jsonb_build_object(
        'active',
          user_record.active
          AND business.status='active'
          AND (membership.id IS NULL OR membership.status='active')
          AND %1$I.has_biasharaone_branch_access(
            user_record.business_id,current_setting('app.branch_id',true),user_record.id
          ),
        'role',COALESCE(membership.role_name,user_record.role),
        'customRoleAssigned',membership.role_id IS NOT NULL,
        'customRoleActive',COALESCE(role.active,false),
        'permissions',CASE WHEN membership.role_id IS NULL THEN NULL ELSE COALESCE((
          SELECT jsonb_agg(role_permission.permission_key ORDER BY role_permission.permission_key)
          FROM custom_role_permissions role_permission
          WHERE role_permission.business_id=membership.business_id
            AND role_permission.role_id=membership.role_id
        ),'[]'::jsonb) END
      )
      FROM users user_record
      JOIN businesses business ON business.id=user_record.business_id
      LEFT JOIN business_memberships membership
        ON membership.business_id=user_record.business_id AND membership.user_id=user_record.id
      LEFT JOIN custom_roles role
        ON role.business_id=membership.business_id AND role.id=membership.role_id
      WHERE user_record.business_id=current_setting('app.business_id',true)
        AND user_record.id=current_setting('app.user_id',true)
    $function$
  $definition$,v_schema);

  EXECUTE format('REVOKE ALL ON FUNCTION %I.can_biasharaone_assign_invitation_role(text,text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.can_biasharaone_invite_branches(text,text[]) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.list_biasharaone_invitation_roles(text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.list_biasharaone_invitation_branches(text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.create_biasharaone_invitation(text,text,text,text,text,text,timestamptz,text[]) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.list_biasharaone_invitations(text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.finalize_biasharaone_invitation_delivery(text,text,text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.fail_biasharaone_invitation_delivery(text,text,text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.prepare_biasharaone_invitation_resend(text,text,text,text,timestamptz) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.revoke_biasharaone_invitation(text,text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.accept_biasharaone_invitation(text,text,text,text,text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.request_biasharaone_password_recovery(text,text,timestamptz,text,text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.update_biasharaone_recovery_delivery(text,text,text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.complete_biasharaone_password_recovery(text,text) FROM PUBLIC',v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.update_biasharaone_recovery_notification(text,text) FROM PUBLIC',v_schema);
END
$migration$;
