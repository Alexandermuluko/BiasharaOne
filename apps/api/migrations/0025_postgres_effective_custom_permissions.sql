DO $migration$
DECLARE
  v_schema text := current_schema();
BEGIN
  EXECUTE format($definition$
    CREATE FUNCTION %1$I.sync_biasharaone_business_membership()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
    BEGIN
      INSERT INTO business_memberships (
        id, business_id, user_id, role_name, status
      ) VALUES (
        'membership:' || NEW.id,
        NEW.business_id,
        NEW.id,
        NEW.role,
        CASE WHEN NEW.active THEN 'active' ELSE 'inactive' END
      )
      ON CONFLICT (business_id, user_id) DO UPDATE
      SET role_name = EXCLUDED.role_name,
          status = EXCLUDED.status,
          updated_at = now();
      RETURN NEW;
    END
    $function$
  $definition$, v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.sync_biasharaone_business_membership() FROM PUBLIC', v_schema);
  EXECUTE format(
    'CREATE TRIGGER users_sync_business_membership AFTER INSERT ON %I.users FOR EACH ROW EXECUTE FUNCTION %I.sync_biasharaone_business_membership()',
    v_schema, v_schema
  );
  EXECUTE format(
    'CREATE TRIGGER users_update_business_membership AFTER UPDATE OF role, active ON %I.users FOR EACH ROW EXECUTE FUNCTION %I.sync_biasharaone_business_membership()',
    v_schema, v_schema
  );

  EXECUTE format('DROP POLICY identity_scope ON %I.business_memberships', v_schema);
  EXECUTE format($policy$
    CREATE POLICY identity_scope ON %1$I.business_memberships
    USING (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_business_access(
          business_id, current_setting('app.user_id', true)
        )
      )
    )
    WITH CHECK (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_business_access(
          business_id, current_setting('app.user_id', true)
        )
      )
    )
  $policy$, v_schema, current_user);
  EXECUTE format('DROP POLICY identity_scope ON %I.custom_roles', v_schema);
  EXECUTE format('DROP POLICY identity_scope ON %I.custom_role_permissions', v_schema);
  EXECUTE format('DROP POLICY identity_scope ON %I.business_membership_role_branches', v_schema);
  EXECUTE format($policy$
    CREATE POLICY identity_scope ON %1$I.custom_roles
    USING (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id, current_setting('app.branch_id', true),
          current_setting('app.user_id', true)
        )
      )
    )
    WITH CHECK (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id, current_setting('app.branch_id', true),
          current_setting('app.user_id', true)
        )
      )
    )
  $policy$, v_schema, current_user);
  EXECUTE format($policy$
    CREATE POLICY identity_scope ON %1$I.custom_role_permissions
    USING (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id, current_setting('app.branch_id', true),
          current_setting('app.user_id', true)
        )
      )
    )
    WITH CHECK (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id, current_setting('app.branch_id', true),
          current_setting('app.user_id', true)
        )
      )
    )
  $policy$, v_schema, current_user);
  EXECUTE format($policy$
    CREATE POLICY identity_scope ON %1$I.business_membership_role_branches
    USING (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id, current_setting('app.branch_id', true),
          current_setting('app.user_id', true)
        )
      )
    )
    WITH CHECK (
      current_user = %2$L OR (
        business_id = current_setting('app.business_id', true)
        AND %1$I.has_biasharaone_branch_access(
          business_id, current_setting('app.branch_id', true),
          current_setting('app.user_id', true)
        )
      )
    )
  $policy$, v_schema, current_user);
  EXECUTE format('DROP POLICY custom_permissions_readable ON %I.custom_permissions', v_schema);
  EXECUTE format($policy$
    CREATE POLICY custom_permissions_readable ON %1$I.custom_permissions
    USING (true)
    WITH CHECK (current_user = %2$L)
  $policy$, v_schema, current_user);
  INSERT INTO custom_permissions (key, name, description)
  VALUES
    ('catalogue:read', 'Read catalogue', 'View products and catalogue records'),
    ('catalogue:write', 'Manage catalogue', 'Create and update catalogue records'),
    ('inventory:read', 'Read inventory', 'View inventory, counts and movements'),
    ('inventory:adjust', 'Adjust inventory', 'Adjust stock and manage stock counts'),
    ('inventory:approve', 'Approve inventory', 'Approve inventory counts and transfers'),
    ('inventory:receive', 'Receive inventory', 'Receive stock and purchase orders'),
    ('inventory:transfer', 'Transfer inventory', 'Create and process branch transfers'),
    ('purchasing:read', 'Read purchasing', 'View purchase orders and supplier records'),
    ('purchasing:write', 'Manage purchasing', 'Create and update purchasing records'),
    ('purchasing:approve', 'Approve purchasing', 'Approve purchasing and settlement actions'),
    ('purchasing:return', 'Return purchasing', 'Create supplier returns and settlements'),
    ('sales:read', 'Read sales', 'View sales, held sales and refunds'),
    ('sales:create', 'Create sales', 'Create sales, held sales and payment events'),
    ('sales:cancel_any', 'Cancel other users held sales', 'Cancel held sales created by other members'),
    ('sales:refund', 'Refund sales', 'Refund sales and reverse payments'),
    ('registers:read', 'Read registers', 'View register shifts'),
    ('registers:manage', 'Manage registers', 'Open and close register shifts'),
    ('tax:read', 'Read tax settings', 'View tax policies and classes'),
    ('tax:configure', 'Configure tax settings', 'Configure tax policies and classes'),
    ('customers:read', 'Read customers', 'View customer records and accounts'),
    ('customers:write', 'Manage customers', 'Create customers and record repayments'),
    ('suppliers:read', 'Read suppliers', 'View supplier records'),
    ('suppliers:write', 'Manage suppliers', 'Create and update supplier records')
  ON CONFLICT (key) DO NOTHING;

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
        AND p_branch_id = current_setting('app.branch_id', true)
        AND p_user_id = current_setting('app.user_id', true)
        AND EXISTS (
          SELECT 1
          FROM users u
          JOIN businesses business
            ON business.id = u.business_id AND business.status = 'active'
          JOIN user_branch_assignments assignment
            ON assignment.business_id = u.business_id AND assignment.user_id = u.id
          JOIN branches branch
            ON branch.business_id = assignment.business_id
           AND branch.id = assignment.branch_id
           AND branch.status = 'active'
          LEFT JOIN business_memberships membership
            ON membership.business_id = u.business_id
           AND membership.user_id = u.id
          LEFT JOIN custom_roles role
            ON role.business_id = membership.business_id
           AND role.id = membership.role_id
          WHERE u.business_id = p_business_id
            AND u.id = p_user_id
            AND u.active
            AND assignment.branch_id = p_branch_id
            AND (membership.id IS NULL OR membership.status = 'active')
            AND (membership.role_id IS NULL OR role.active)
            AND (
              membership.role_id IS NULL
              OR NOT EXISTS (
                SELECT 1
                FROM business_membership_role_branches scoped
                WHERE scoped.business_id = membership.business_id
                  AND scoped.user_id = membership.user_id
              )
              OR EXISTS (
                SELECT 1
                FROM business_membership_role_branches scoped
                WHERE scoped.business_id = membership.business_id
                  AND scoped.user_id = membership.user_id
                  AND scoped.branch_id = p_branch_id
              )
            )
        ),
        false
      )
    $function$
  $definition$, v_schema);

  EXECUTE format($definition$
    CREATE FUNCTION %1$I.resolve_biasharaone_authorization()
    RETURNS jsonb
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = %1$I, pg_catalog
    AS $function$
      SELECT jsonb_build_object(
        'active',
          user_record.active
          AND business.status = 'active'
          AND (membership.id IS NULL OR membership.status = 'active')
          AND %1$I.has_biasharaone_branch_access(
            user_record.business_id,
            current_setting('app.branch_id', true),
            user_record.id
          ),
        'role', user_record.role,
        'customRoleAssigned', membership.role_id IS NOT NULL,
        'customRoleActive', COALESCE(role.active, false),
        'permissions', CASE
          WHEN membership.role_id IS NULL THEN NULL
          ELSE COALESCE((
            SELECT jsonb_agg(role_permission.permission_key ORDER BY role_permission.permission_key)
            FROM custom_role_permissions role_permission
            WHERE role_permission.business_id = membership.business_id
              AND role_permission.role_id = membership.role_id
          ), '[]'::jsonb)
        END
      )
      FROM users user_record
      JOIN businesses business ON business.id = user_record.business_id
      LEFT JOIN business_memberships membership
        ON membership.business_id = user_record.business_id
       AND membership.user_id = user_record.id
      LEFT JOIN custom_roles role
        ON role.business_id = membership.business_id
       AND role.id = membership.role_id
      WHERE user_record.business_id = current_setting('app.business_id', true)
        AND user_record.id = current_setting('app.user_id', true)
    $function$
  $definition$, v_schema);

  EXECUTE format('REVOKE ALL ON FUNCTION %I.has_biasharaone_branch_access(text,text,text) FROM PUBLIC', v_schema);
  EXECUTE format('REVOKE ALL ON FUNCTION %I.resolve_biasharaone_authorization() FROM PUBLIC', v_schema);
END
$migration$;
