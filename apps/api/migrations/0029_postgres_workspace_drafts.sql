CREATE TABLE workspace_drafts (
  business_id text NOT NULL,
  branch_id text NOT NULL,
  user_id text NOT NULL,
  draft_key text NOT NULL CHECK (draft_key ~ '^[a-z0-9][a-z0-9._:-]{0,119}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, branch_id, user_id, draft_key),
  FOREIGN KEY (business_id, branch_id) REFERENCES branches (business_id, id),
  FOREIGN KEY (business_id, user_id) REFERENCES users (business_id, id)
);

ALTER TABLE workspace_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_drafts FORCE ROW LEVEL SECURITY;

CREATE POLICY workspace_drafts_owner_scope ON workspace_drafts
  USING (
    business_id = current_setting('app.business_id', true)
    AND branch_id = current_setting('app.branch_id', true)
    AND user_id = current_setting('app.user_id', true)
    AND has_biasharaone_branch_access(
      business_id, branch_id, current_setting('app.user_id', true)
    )
  )
  WITH CHECK (
    business_id = current_setting('app.business_id', true)
    AND branch_id = current_setting('app.branch_id', true)
    AND user_id = current_setting('app.user_id', true)
    AND has_biasharaone_branch_access(
      business_id, branch_id, current_setting('app.user_id', true)
    )
  );
