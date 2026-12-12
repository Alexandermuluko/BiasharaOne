CREATE TABLE custom_roles (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 240),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, name)
);

CREATE TABLE custom_permissions (
  key text PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 240)
);

INSERT INTO custom_permissions (key, name, description)
VALUES
  ('business:admin', 'Business administration', 'Manage business settings'),
  ('users:manage', 'User administration', 'Invite and manage members'),
  ('roles:manage', 'Role administration', 'Create roles and assign permissions'),
  ('branches:manage', 'Branch administration', 'Create and manage branches'),
  ('catalogue:manage', 'Catalogue management', 'Manage products and categories'),
  ('inventory:manage', 'Inventory management', 'Adjust and reconcile inventory'),
  ('purchasing:manage', 'Purchasing management', 'Manage suppliers and purchase orders'),
  ('pos:manage', 'POS management', 'Checkout, refunds and register operations'),
  ('financial:read', 'Financial reports', 'Read financial summaries'),
  ('customer:manage', 'Customer management', 'Manage customers and credit');

CREATE TABLE custom_role_permissions (
  business_id text NOT NULL,
  role_id text NOT NULL,
  permission_key text NOT NULL REFERENCES custom_permissions(key),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, role_id, permission_key),
  FOREIGN KEY (business_id, role_id) REFERENCES custom_roles(business_id, id)
);

CREATE TABLE business_memberships (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  user_id text NOT NULL,
  role_id text,
  role_name text NOT NULL CHECK (role_name IN ('owner','branch_manager','cashier','inventory_officer','accountant','auditor')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','invited')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, user_id),
  FOREIGN KEY (business_id, role_id) REFERENCES custom_roles(business_id, id),
  FOREIGN KEY (business_id, user_id) REFERENCES users(business_id, id)
);

INSERT INTO business_memberships (
  id, business_id, user_id, role_name, status
)
SELECT 'membership:' || u.id, u.business_id, u.id, u.role, 'active'
FROM users u;

CREATE TABLE identity_invitations (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  email text NOT NULL CHECK (email = lower(trim(email))),
  full_name text NOT NULL CHECK (length(trim(full_name)) BETWEEN 2 AND 120),
  role_name text NOT NULL CHECK (role_name IN ('owner','branch_manager','cashier','inventory_officer','accountant','auditor')),
  role_id text,
  token_hash char(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  expires_at timestamptz NOT NULL,
  invited_by text NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, role_id) REFERENCES custom_roles(business_id, id),
  FOREIGN KEY (business_id, invited_by) REFERENCES users(business_id, id)
);

CREATE TABLE password_recovery_requests (
  id text PRIMARY KEY,
  business_id text,
  user_id text,
  email text NOT NULL CHECK (email = lower(trim(email))),
  token_hash char(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','used','revoked','expired')),
  expires_at timestamptz NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz,
  FOREIGN KEY (business_id, user_id) REFERENCES users(business_id, id)
);

CREATE INDEX identity_invitations_business_status ON identity_invitations (business_id, status, created_at DESC);
CREATE INDEX password_recovery_requests_email_status ON password_recovery_requests (email, status, requested_at DESC);

ALTER TABLE custom_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_recovery_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY custom_permissions_readable ON custom_permissions
  USING (true)
  WITH CHECK (false);

CREATE POLICY password_recovery_owner_only ON password_recovery_requests
  USING (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_branch_access(
      business_id,
      current_setting('app.branch_id', true),
      current_setting('app.user_id', true)
    )
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND has_biasharaone_branch_access(
      business_id,
      current_setting('app.branch_id', true),
      current_setting('app.user_id', true)
    )
  );

ALTER TABLE custom_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE password_recovery_requests FORCE ROW LEVEL SECURITY;

DO $migration$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'custom_roles','custom_role_permissions','business_memberships',
    'identity_invitations'
  ]
  LOOP
    EXECUTE format(
      'ALTER TABLE %I FORCE ROW LEVEL SECURITY',
      table_name
    );
    EXECUTE format(
      'CREATE POLICY identity_scope ON %I
       USING (
         business_id = current_setting(''app.business_id'', true)
         AND has_biasharaone_branch_access(
           business_id,
           current_setting(''app.branch_id'', true),
           current_setting(''app.user_id'', true)
         )
       )
       WITH CHECK (
         business_id = current_setting(''app.business_id'', true)
         AND has_biasharaone_branch_access(
           business_id,
           current_setting(''app.branch_id'', true),
           current_setting(''app.user_id'', true)
         )
       )',
      table_name
    );
  END LOOP;
END
$migration$;
