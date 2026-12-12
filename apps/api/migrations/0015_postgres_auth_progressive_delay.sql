CREATE FUNCTION strengthen_biasharaone_auth_delay()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.failed_attempts >= 3
    AND (NEW.next_allowed_at IS NULL OR NEW.next_allowed_at <= clock_timestamp() + interval '1 second')
  THEN
    NEW.next_allowed_at := clock_timestamp() + interval '2 seconds';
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
