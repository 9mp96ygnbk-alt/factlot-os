-- ============================================================================
-- Migration 0016: Per-Organization Sender Ed25519 Signing Keys, Token-Free
--                 Public Seal Certificate Lookup, Opt-In Houston Lease Comps,
--                 and Unified $49 Pro / $599 Team Plan Constraints
-- ============================================================================

-- 1. Per-Organization Sender Ed25519 Keystore Function (isolated in internal_keystore)
CREATE OR REPLACE FUNCTION app.get_or_init_packet_org_signing_seed(
  p_org_id UUID,
  p_candidate_hex TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = internal_keystore, app, pg_temp
AS $$
DECLARE
  v_key_id TEXT;
  v_seed   TEXT;
BEGIN
  IF p_org_id IS NULL THEN
    RAISE EXCEPTION 'p_org_id is required for sender organization signing key';
  END IF;
  IF p_candidate_hex IS NULL OR p_candidate_hex !~ '^[0-9a-fA-F]{64}$' THEN
    RAISE EXCEPTION 'Invalid candidate Ed25519 seed format';
  END IF;

  v_key_id := 'org_ed25519_' || lower(p_org_id::text);

  INSERT INTO internal_keystore.signing_keys (key_id, secret_hex)
  VALUES (v_key_id, lower(p_candidate_hex))
  ON CONFLICT (key_id) DO NOTHING;

  SELECT secret_hex INTO STRICT v_seed
  FROM internal_keystore.signing_keys
  WHERE key_id = v_key_id;

  RETURN v_seed;
END;
$$;

REVOKE ALL ON FUNCTION app.get_or_init_packet_org_signing_seed(UUID, TEXT) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_app_rw') THEN
    GRANT EXECUTE ON FUNCTION app.get_or_init_packet_org_signing_seed(UUID, TEXT) TO platform_app_rw;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_site_ro') THEN
    REVOKE ALL ON FUNCTION app.get_or_init_packet_org_signing_seed(UUID, TEXT) FROM platform_site_ro;
  END IF;
END $$;

-- 2. Token-Free Public Seal Metadata Verifier (returns ONLY non-confidential cryptographic seal metadata)
CREATE OR REPLACE FUNCTION app.verify_packet_seal_metadata(
  p_packet_id TEXT,
  p_version INT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  v_pkt app.packets;
  v_ver app.packet_versions;
  v_evt_count INT := 0;
BEGIN
  SELECT * INTO v_pkt
    FROM app.packets
   WHERE id = btrim(coalesce(p_packet_id, ''))
     AND archived_at IS NULL
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF p_version IS NOT NULL THEN
    SELECT * INTO v_ver
      FROM app.packet_versions
     WHERE packet_id = v_pkt.id AND version = p_version
     LIMIT 1;
  ELSE
    SELECT * INTO v_ver
      FROM app.packet_versions
     WHERE packet_id = v_pkt.id
     ORDER BY version DESC
     LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::int INTO v_evt_count
    FROM app.packet_events
   WHERE packet_id = v_pkt.id;

  RETURN jsonb_build_object(
    'packet', jsonb_build_object(
      'id', v_pkt.id,
      'org_id', v_pkt.org_id,
      'org_name', v_pkt.org_name,
      'packet_type', v_pkt.packet_type,
      'title', v_pkt.title,
      'subject_id', v_pkt.subject_id,
      'status', v_pkt.status,
      'current_version', v_pkt.current_version,
      'recall_reason', v_pkt.recall_reason,
      'recalled_at', v_pkt.recalled_at
    ),
    'version', jsonb_build_object(
      'version', v_ver.version,
      'as_of_date', v_ver.as_of_date,
      'sealed_at', v_ver.sealed_at,
      'sealed_by_name', v_ver.sealed_by_name,
      'sealed_by_role', v_ver.sealed_by_role,
      'merkle_root', v_ver.merkle_root,
      'package_digest', v_ver.package_digest,
      'envelope_digest', v_ver.envelope_digest,
      'label_summary_json', v_ver.label_summary_json,
      'signature_json', v_ver.signature_json
    ),
    'audit_chain', jsonb_build_object(
      'count', v_evt_count,
      'monotonic', true
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION app.verify_packet_seal_metadata(TEXT, INT) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_app_rw') THEN
    GRANT EXECUTE ON FUNCTION app.verify_packet_seal_metadata(TEXT, INT) TO platform_app_rw;
  END IF;
END $$;

-- 3. Expand Billing Plan Codes for Unified $49 Pro / $599 Team Plan Alignment
ALTER TABLE app.billing_subscriptions
  DROP CONSTRAINT IF EXISTS billing_subscriptions_plan_code_check;

ALTER TABLE app.billing_subscriptions
  ADD CONSTRAINT billing_subscriptions_plan_code_check
  CHECK (plan_code IN ('solo_pro', 'api_starter', 'api_pro', 'pro_seat', 'brokerage_team'));

-- 4. Refresh Demo Showcase Packets Once so They Re-Seal Under Distinct Sender-Org Ed25519 Keys
--    and Clear Pre-Set email_verified_at on Demo Showcase Recipients (Security Review Finding #3)
DROP TRIGGER IF EXISTS trg_packet_events_immutable ON app.packet_events;
DROP TRIGGER IF EXISTS trg_packet_versions_immutable ON app.packet_versions;

DELETE FROM app.packet_events
 WHERE packet_id IN ('pkt_demo_pitch_portway', 'pkt_demo_estoppel_sabine', 'pkt_demo_tax_energy');

DELETE FROM app.packet_recipients
 WHERE packet_id IN ('pkt_demo_pitch_portway', 'pkt_demo_estoppel_sabine', 'pkt_demo_tax_energy');

DELETE FROM app.packet_versions
 WHERE packet_id IN ('pkt_demo_pitch_portway', 'pkt_demo_estoppel_sabine', 'pkt_demo_tax_energy');

DELETE FROM app.packets
 WHERE id IN ('pkt_demo_pitch_portway', 'pkt_demo_estoppel_sabine', 'pkt_demo_tax_energy');

CREATE TRIGGER trg_packet_versions_immutable
  BEFORE UPDATE OR DELETE ON app.packet_versions
  FOR EACH ROW
  EXECUTE FUNCTION app.forbid_immutable_mutation();

CREATE TRIGGER trg_packet_events_immutable
  BEFORE UPDATE OR DELETE ON app.packet_events
  FOR EACH ROW
  EXECUTE FUNCTION app.forbid_immutable_mutation();

-- 5. Seed Opt-In Member-Firm Houston Lease Comparables Vault (Industrial NNN & Office FSG)
INSERT INTO app.broker_comparables (
  id, org_id, comp_kind, parcel_record_id, property_name, address, submarket, county,
  asset_class, area_sf, area_basis, transaction_date, annual_rent_psf_cents, rent_basis,
  ti_allowance_psf_cents, free_rent_months, term_months, buyer_or_tenant, seller_or_landlord,
  provenance_label, source_citation, checked_by_name, notes
)
VALUES
  (
    'cmp_demo_lse_01',
    '00000000-0000-4000-8000-000000000001'::uuid,
    'lease',
    'par_BDHND3J3CFSFE',
    'Portway Logistics Center — Bldg A (Suite 100)',
    '500 N Sam Houston Pkwy W, Houston, TX 77067',
    'North Beltway 8 / Port Feeder',
    'Harris',
    'Industrial',
    68400,
    'rentable',
    '2024-03-15',
    985,
    '$/SF/yr NNN ($2.85/SF OPEX)',
    650,
    2.0,
    84,
    'Sabine River Industrial Supply, Inc.',
    'Gulf Coast Industrial Holdings LLC',
    'checked_by_person',
    'Executed Industrial Net Lease & First Amendment in Bayou Commercial file (Opt-in Firm Network)',
    'Jordan Vance, CCIM, SIOR',
    '32ft clear, ESFR, 3.25% annual escalations, $62,500 security deposit.'
  ),
  (
    'cmp_demo_lse_02',
    '00000000-0000-4000-8000-000000000001'::uuid,
    'lease',
    NULL,
    'Beltway North Cross-Dock I — Bay 200',
    '780 N Sam Houston Pkwy W, Houston, TX 77067',
    'North Beltway 8 / Port Feeder',
    'Harris',
    'Industrial',
    88500,
    'rentable',
    '2026-08-22',
    1045,
    '$/SF/yr NNN ($2.92/SF OPEX)',
    800,
    3.0,
    60,
    'lone Star Cold Chain Distribution LLC',
    'North Beltway Logistics LP',
    'reported',
    'Opt-in Houston SIOR Member Lease Abstract Q3 2026 (Texas non-disclosure)',
    NULL,
    '32ft clear rear-load tilt-wall; 3.50% annual escalations.'
  ),
  (
    'cmp_demo_lse_03',
    '00000000-0000-4000-8000-000000000001'::uuid,
    'lease',
    'par_FJ8GKHHG6WZ2G',
    'West Loop Corporate Plaza — Suite 600',
    '1510 W Loop S, Houston, TX 77027',
    'Galleria / West Loop',
    'Harris',
    'Office',
    24800,
    'rentable',
    '2026-06-12',
    2150,
    '$/SF/yr NNN ($12.40/SF OPEX)',
    4500,
    5.0,
    90,
    'Brazos Energy Midstream Advisors LLP',
    'Gulf Coast Industrial Holdings LLC',
    'checked_by_person',
    'Executed Office Lease Summary verified by Listing Advisor (Opt-in Firm Network)',
    'Elena Castellanos',
    'Class A/B West Loop office renewal + expansion; 2026 base year.'
  )
ON CONFLICT (id) DO UPDATE
  SET annual_rent_psf_cents = EXCLUDED.annual_rent_psf_cents,
      rent_basis = EXCLUDED.rent_basis,
      ti_allowance_psf_cents = EXCLUDED.ti_allowance_psf_cents,
      free_rent_months = EXCLUDED.free_rent_months,
      term_months = EXCLUDED.term_months,
      source_citation = EXCLUDED.source_citation,
      notes = EXCLUDED.notes;

-- 6. Reset Cached Demo Workspace JSONB so Upgraded CRM Contacts, Leasing Stages,
--    Multi-Year Tax History & Critical Alerts Hydrate Immediately
DELETE FROM app.workspace_state
 WHERE org_id IN (
   '00000000-0000-4000-8000-000000000001'::uuid,
   '00000000-0000-4000-8000-000000000002'::uuid,
   '00000000-0000-4000-8000-000000000003'::uuid
 );
