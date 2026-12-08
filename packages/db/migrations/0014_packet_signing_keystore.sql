-- 0014: Isolated Private Schema & Encrypted Cloud SQL Ed25519 Keystore for Sealed FactLot Packets
-- Stores a single CSPRNG 256-bit Ed25519 signing seed in a private schema (`internal_keystore`)
-- with zero schema USAGE or table access for application or public-site database roles.

CREATE SCHEMA IF NOT EXISTS internal_keystore;
REVOKE ALL ON SCHEMA internal_keystore FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_app_rw') THEN
    REVOKE ALL ON SCHEMA internal_keystore FROM platform_app_rw;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_site_ro') THEN
    REVOKE ALL ON SCHEMA internal_keystore FROM platform_site_ro;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS internal_keystore.signing_keys (
  key_id      TEXT PRIMARY KEY,
  secret_hex  TEXT NOT NULL CHECK (secret_hex ~ '^[0-9a-fA-F]{64}$'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE internal_keystore.signing_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal_keystore.signing_keys FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS signing_keys_postgres_only ON internal_keystore.signing_keys;
CREATE POLICY signing_keys_postgres_only ON internal_keystore.signing_keys
  FOR ALL TO postgres USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE internal_keystore.signing_keys FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_app_rw') THEN
    REVOKE ALL ON TABLE internal_keystore.signing_keys FROM platform_app_rw;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_site_ro') THEN
    REVOKE ALL ON TABLE internal_keystore.signing_keys FROM platform_site_ro;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app.get_or_init_packet_signing_seed(p_candidate_hex TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = internal_keystore, app, pg_temp
AS $$
DECLARE
  v_seed TEXT;
BEGIN
  IF p_candidate_hex IS NULL OR p_candidate_hex !~ '^[0-9a-fA-F]{64}$' THEN
    RAISE EXCEPTION 'Invalid candidate Ed25519 seed format';
  END IF;

  INSERT INTO internal_keystore.signing_keys (key_id, secret_hex)
  VALUES ('packet_ed25519_v1', lower(p_candidate_hex))
  ON CONFLICT (key_id) DO NOTHING;

  SELECT secret_hex INTO STRICT v_seed
  FROM internal_keystore.signing_keys
  WHERE key_id = 'packet_ed25519_v1';

  RETURN v_seed;
END;
$$;

REVOKE ALL ON FUNCTION app.get_or_init_packet_signing_seed(TEXT) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_app_rw') THEN
    GRANT EXECUTE ON FUNCTION app.get_or_init_packet_signing_seed(TEXT) TO platform_app_rw;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_site_ro') THEN
    REVOKE ALL ON FUNCTION app.get_or_init_packet_signing_seed(TEXT) FROM platform_site_ro;
  END IF;
END $$;
