DROP TRIGGER IF EXISTS auth_login_attempts_progressive_delay ON auth_login_attempts;

CREATE OR REPLACE FUNCTION strengthen_biasharaone_auth_delay()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.failed_attempts >= 3 THEN
    NEW.next_allowed_at := GREATEST(
      COALESCE(NEW.next_allowed_at, clock_timestamp()),
      clock_timestamp() + interval '2 seconds'
    );
  END IF;
  IF NEW.failed_attempts = 0 THEN
    NEW.next_allowed_at := NULL;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER auth_login_attempts_progressive_delay
BEFORE UPDATE ON auth_login_attempts
FOR EACH ROW EXECUTE FUNCTION strengthen_biasharaone_auth_delay();
