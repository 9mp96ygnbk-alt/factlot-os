-- 0008: Unified 10-Stakeholder Interconnection Backbone (PostgreSQL 17 FORCE RLS)
-- Unlocks all 10 stakeholder roles in invites & onboarding, adds live interconnected tables for:
--   1. app.custody_exchanges   (Owner/PM -> Tenant Confirmation -> Lender/Investor/Attorney Merkle Reliance)
--   2. app.tax_protest_cases   (Owner <-> Tax Consultant TX §41.43/§42.26 Equity Protest & ARB Tracking)
--   3. app.property_work_orders (Tenant <-> PM <-> Owner Operations & COI Tracking)
--   4. app.investor_lois       (Investor -> Broker Deal OS Structured LOI & Offer Conversion)

-- 1. Expand agent_invites role constraint to ALL 10 CRE stakeholders
ALTER TABLE app.agent_invites DROP CONSTRAINT IF EXISTS agent_invites_role_check;
ALTER TABLE app.agent_invites
  ADD CONSTRAINT agent_invites_role_check CHECK (role IN (
    'broker', 'agent', 'assistant', 'owner', 'pm',
    'tenant', 'lender', 'tax_consultant', 'attorney', 'investor'
  ));

-- 2. Upgrade onboard_workspace to support ALL 8 org_kinds and map every stakeholder role accurately
CREATE OR REPLACE FUNCTION app.onboard_workspace(
  p_firebase_uid TEXT,
  p_email TEXT,
  p_display_name TEXT,
  p_org_name TEXT,
  p_org_kind TEXT,
  p_slug TEXT,
  p_custom_domain TEXT,
  p_trec_license TEXT,
  p_site_theme TEXT,
  p_invite_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_org_id UUID;
  v_slug TEXT;
  v_role TEXT;
  v_org_name TEXT;
  v_org_kind TEXT;
  v_inv RECORD;
  v_clean_domain TEXT;
  v_theme TEXT;
BEGIN
  IF length(btrim(coalesce(p_firebase_uid, ''))) < 3 THEN
    RAISE EXCEPTION 'Invalid firebase_uid';
  END IF;

  INSERT INTO app.users (firebase_uid, email, display_name)
  VALUES (
    btrim(p_firebase_uid),
    lower(btrim(p_email)),
    coalesce(nullif(btrim(p_display_name), ''), split_part(lower(btrim(p_email)), '@', 1))
  )
  ON CONFLICT (firebase_uid) DO UPDATE
    SET display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), app.users.display_name),
        updated_at = now()
  RETURNING id INTO v_user_id;

  IF length(btrim(coalesce(p_invite_code, ''))) >= 8 THEN
    SELECT i.*, o.slug AS org_slug, o.name AS org_name, o.kind AS org_kind
      INTO v_inv
      FROM app.agent_invites i
      JOIN app.organizations o ON o.id = i.org_id AND o.active = true
     WHERE i.invite_code = btrim(p_invite_code) AND i.status = 'pending'
     LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invite code is invalid or already used';
    END IF;

    INSERT INTO app.org_memberships (org_id, user_id, role, title, license_number, show_on_site)
    VALUES (v_inv.org_id, v_user_id, v_inv.role, v_inv.title, v_inv.license_number, v_inv.role IN ('broker', 'agent'))
    ON CONFLICT (org_id, user_id) DO UPDATE
      SET role = EXCLUDED.role, active = true, updated_at = now();

    UPDATE app.agent_invites
       SET status = 'accepted', accepted_at = now()
     WHERE id = v_inv.id;

    RETURN jsonb_build_object(
      'user_id', v_user_id,
      'org_id', v_inv.org_id,
      'slug', v_inv.org_slug,
      'name', v_inv.org_name,
      'kind', v_inv.org_kind,
      'role', v_inv.role,
      'joined_via_invite', true
    );
  END IF;

  v_org_name := btrim(coalesce(p_org_name, ''));
  IF length(v_org_name) < 2 THEN
    RAISE EXCEPTION 'Organization name is required';
  END IF;

  v_org_kind := CASE
    WHEN p_org_kind IN (
      'brokerage', 'owner_operator', 'property_manager', 'tenant_org',
      'lender', 'tax_firm', 'law_firm', 'investor_fund'
    ) THEN p_org_kind
    ELSE 'brokerage'
  END;

  v_role := CASE v_org_kind
    WHEN 'brokerage' THEN 'broker'
    WHEN 'owner_operator' THEN 'owner'
    WHEN 'property_manager' THEN 'pm'
    WHEN 'tenant_org' THEN 'tenant'
    WHEN 'lender' THEN 'lender'
    WHEN 'tax_firm' THEN 'tax_consultant'
    WHEN 'law_firm' THEN 'attorney'
    WHEN 'investor_fund' THEN 'investor'
    ELSE 'broker'
  END;

  v_theme := CASE WHEN p_site_theme IN ('portfolio', 'gallery', 'index', 'principal') THEN p_site_theme ELSE 'portfolio' END;

  v_slug := regexp_replace(lower(coalesce(nullif(btrim(p_slug), ''), v_org_name)), '[^a-z0-9]+', '-', 'g');
  v_slug := btrim(v_slug, '-');
  IF length(v_slug) < 2 THEN
    v_slug := 'firm-' || substr(md5(gen_random_uuid()::text), 1, 6);
  END IF;
  v_slug := left(v_slug, 54);
  IF EXISTS (SELECT 1 FROM app.organizations WHERE slug = v_slug) THEN
    v_slug := left(v_slug, 48) || '-' || substr(md5(gen_random_uuid()::text), 1, 5);
  END IF;

  INSERT INTO app.organizations (slug, name, kind, trec_broker_license, site_theme)
  VALUES (
    v_slug,
    left(v_org_name, 180),
    v_org_kind,
    nullif(btrim(coalesce(p_trec_license, '')), ''),
    v_theme
  )
  RETURNING id INTO v_org_id;

  v_clean_domain := lower(regexp_replace(btrim(coalesce(p_custom_domain, '')), '^https?://|/.*$', '', 'g'));
  IF v_clean_domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$' THEN
    INSERT INTO app.tenant_domains (org_id, hostname, is_primary, verification_status)
    VALUES (v_org_id, v_clean_domain, true, 'pending')
    ON CONFLICT (hostname) DO NOTHING;
  END IF;

  INSERT INTO app.org_memberships (org_id, user_id, role, title, license_number, show_on_site)
  VALUES (
    v_org_id,
    v_user_id,
    v_role,
    CASE v_role
      WHEN 'broker' THEN 'Managing Principal'
      WHEN 'owner' THEN 'Managing Director'
      WHEN 'pm' THEN 'Director of Property Management'
      WHEN 'tenant' THEN 'Corporate Real Estate Director'
      WHEN 'lender' THEN 'Senior Credit Underwriter'
      WHEN 'tax_consultant' THEN 'Managing Tax Consultant'
      WHEN 'attorney' THEN 'Real Estate Partner'
      WHEN 'investor' THEN 'Acquisitions Principal'
      ELSE 'Principal'
    END,
    nullif(btrim(coalesce(p_trec_license, '')), ''),
    v_role = 'broker'
  );

  RETURN jsonb_build_object(
    'user_id', v_user_id,
    'org_id', v_org_id,
    'slug', v_slug,
    'name', v_org_name,
    'kind', v_org_kind,
    'role', v_role,
    'custom_domain', nullif(v_clean_domain, ''),
    'joined_via_invite', false
  );
END $$;

-- 3. Live Cross-Stakeholder Custody Exchanges (Owner/PM -> Tenant Confirm -> Lender/Investor/Attorney Rely)
CREATE TABLE app.custody_exchanges (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  property_id            TEXT NOT NULL,
  property_name          TEXT NOT NULL,
  parcel_record_id       TEXT NOT NULL,
  kind                   TEXT NOT NULL CHECK (kind IN ('estoppel', 'rent_roll', 'expense_reconciliation', 'tax_equity_packet', 'offering_data_room')),
  title                  TEXT NOT NULL,
  counterparty_name      TEXT NOT NULL,
  counterparty_email     TEXT,
  tenant_name            TEXT,
  lease_record_id        TEXT,
  facts                  JSONB NOT NULL DEFAULT '[]'::jsonb,
  merkle_root            TEXT NOT NULL,
  package_digest         TEXT NOT NULL,
  share_token            TEXT NOT NULL UNIQUE,
  status                 TEXT NOT NULL DEFAULT 'certified' CHECK (status IN ('certified', 'sent_to_counterparty', 'counterparty_confirmed', 'disputed', 'relied')),
  counterparty_response  JSONB,
  reliances              JSONB NOT NULL DEFAULT '[]'::jsonb,
  disputes               JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_custody_exchanges_org ON app.custody_exchanges (org_id, created_at DESC);
ALTER TABLE app.custody_exchanges ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.custody_exchanges FORCE ROW LEVEL SECURITY;
CREATE POLICY custody_exchanges_isolation ON app.custody_exchanges
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY custody_exchanges_owner_manage ON app.custody_exchanges
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 4. Owner <-> Tax Consultant Texas Tax Protest Cases (§41.43(b)(3) / §42.26(a)(3))
CREATE TABLE app.tax_protest_cases (
  id                        TEXT PRIMARY KEY,
  org_id                    UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  consultant_org_id         UUID REFERENCES app.organizations(id) ON DELETE SET NULL,
  property_id               TEXT NOT NULL,
  property_name             TEXT NOT NULL,
  parcel_record_id          TEXT NOT NULL,
  tax_year                  INT NOT NULL DEFAULT 2026,
  county                    TEXT NOT NULL DEFAULT 'Harris',
  notice_delivered_date     TEXT NOT NULL DEFAULT '2026-04-28',
  protest_deadline          TEXT NOT NULL DEFAULT '2026-05-28',
  assessed_value_cents      BIGINT NOT NULL DEFAULT 0,
  proposed_value_cents      BIGINT,
  settled_value_cents       BIGINT,
  estimated_savings_cents   BIGINT NOT NULL DEFAULT 0,
  effective_tax_rate_pct    NUMERIC(6,4) NOT NULL DEFAULT 2.3400,
  building_sf               INT NOT NULL DEFAULT 0,
  unequal_appraisal_result  JSONB,
  status                    TEXT NOT NULL DEFAULT 'shared_with_consultant' CHECK (status IN (
    'monitoring', 'shared_with_consultant', 'evidence_ready', 'protest_filed', 'arb_scheduled', 'settled'
  )),
  arb_hearing_date          TEXT,
  consultant_firm           TEXT NOT NULL DEFAULT 'Lone Star Commercial Property Tax Advisors',
  notes                     TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_tax_protest_cases_org ON app.tax_protest_cases (org_id, created_at DESC);
ALTER TABLE app.tax_protest_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tax_protest_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_protest_cases_isolation ON app.tax_protest_cases
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR consultant_org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()) OR consultant_org_id = (SELECT app.current_org_id()));
CREATE POLICY tax_protest_cases_owner_manage ON app.tax_protest_cases
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 5. Tenant <-> Property Manager <-> Owner Work Orders & COI Operations
CREATE TABLE app.property_work_orders (
  id                    TEXT PRIMARY KEY,
  org_id                UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  property_id           TEXT NOT NULL,
  property_name         TEXT NOT NULL,
  lease_record_id       TEXT,
  tenant_name           TEXT NOT NULL,
  category              TEXT NOT NULL CHECK (category IN ('hvac', 'roof_structure', 'electrical', 'dock_door', 'coi_insurance', 'cam_inquiry', 'other')),
  priority              TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  title                 TEXT NOT NULL,
  description           TEXT,
  estimated_cost_cents  BIGINT NOT NULL DEFAULT 0,
  status                TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'awaiting_owner_approval', 'resolved')),
  created_by_role       TEXT NOT NULL DEFAULT 'tenant',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_property_work_orders_org ON app.property_work_orders (org_id, created_at DESC);
ALTER TABLE app.property_work_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.property_work_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY property_work_orders_isolation ON app.property_work_orders
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY property_work_orders_owner_manage ON app.property_work_orders
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 6. Investor / Buyer -> Broker Deal OS Structured Letters of Intent (LOIs)
CREATE TABLE app.investor_lois (
  id                   TEXT PRIMARY KEY,
  org_id               UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  listing_id           TEXT,
  listing_slug         TEXT,
  listing_name         TEXT NOT NULL,
  parcel_record_id     TEXT,
  investor_name        TEXT NOT NULL,
  investor_firm        TEXT NOT NULL,
  investor_email       TEXT NOT NULL,
  offer_type           TEXT NOT NULL DEFAULT 'acquisition' CHECK (offer_type IN ('acquisition', 'lease')),
  offer_price_cents    BIGINT NOT NULL DEFAULT 0,
  earnest_money_cents  BIGINT NOT NULL DEFAULT 0,
  financing_type       TEXT NOT NULL DEFAULT 'Senior Debt (65% LTV)',
  diligence_days       INT NOT NULL DEFAULT 30,
  closing_days         INT NOT NULL DEFAULT 60,
  notes                TEXT,
  status               TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'under_review', 'converted_to_deal', 'countered', 'declined')),
  converted_deal_id    TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_investor_lois_org ON app.investor_lois (org_id, created_at DESC);
ALTER TABLE app.investor_lois ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.investor_lois FORCE ROW LEVEL SECURITY;
CREATE POLICY investor_lois_isolation ON app.investor_lois
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY investor_lois_owner_manage ON app.investor_lois
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 7. SECURITY DEFINER Cross-Stakeholder Bridge Functions (strictly scoped, no direct cross-org table leaks)

CREATE OR REPLACE FUNCTION app.list_incoming_mandates(p_broker_org_id UUID)
RETURNS SETOF app.owner_mandates
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT * FROM app.owner_mandates
   WHERE broker_org_id = p_broker_org_id
   ORDER BY created_at DESC
   LIMIT 50;
$$;

CREATE OR REPLACE FUNCTION app.mark_mandate_accepted(p_mandate_id UUID, p_broker_org_id UUID)
RETURNS app.owner_mandates
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row app.owner_mandates;
BEGIN
  UPDATE app.owner_mandates
     SET status = 'accepted'
   WHERE id = p_mandate_id AND broker_org_id = p_broker_org_id
   RETURNING * INTO v_row;
  RETURN v_row;
END $$;

CREATE OR REPLACE FUNCTION app.submit_public_loi(
  p_broker_org_id UUID,
  p_id TEXT,
  p_listing_id TEXT,
  p_listing_slug TEXT,
  p_listing_name TEXT,
  p_parcel_record_id TEXT,
  p_investor_name TEXT,
  p_investor_firm TEXT,
  p_investor_email TEXT,
  p_offer_type TEXT,
  p_offer_price_cents BIGINT,
  p_earnest_money_cents BIGINT,
  p_financing_type TEXT,
  p_diligence_days INT,
  p_closing_days INT,
  p_notes TEXT
)
RETURNS app.investor_lois
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row app.investor_lois;
BEGIN
  INSERT INTO app.investor_lois (
    id, org_id, listing_id, listing_slug, listing_name, parcel_record_id,
    investor_name, investor_firm, investor_email, offer_type,
    offer_price_cents, earnest_money_cents, financing_type,
    diligence_days, closing_days, notes
  )
  VALUES (
    p_id, p_broker_org_id, p_listing_id, p_listing_slug, p_listing_name, p_parcel_record_id,
    left(btrim(p_investor_name), 160), left(btrim(p_investor_firm), 160), lower(btrim(p_investor_email)),
    CASE WHEN p_offer_type IN ('acquisition', 'lease') THEN p_offer_type ELSE 'acquisition' END,
    greatest(0, p_offer_price_cents), greatest(0, p_earnest_money_cents),
    left(coalesce(nullif(btrim(p_financing_type), ''), 'Senior Debt (65% LTV)'), 120),
    greatest(1, least(365, coalesce(p_diligence_days, 30))),
    greatest(1, least(365, coalesce(p_closing_days, 60))),
    left(btrim(coalesce(p_notes, '')), 2000)
  )
  RETURNING * INTO v_row;
  RETURN v_row;
END $$;

CREATE OR REPLACE FUNCTION app.get_custody_by_id_or_token(p_id TEXT, p_token TEXT)
RETURNS app.custody_exchanges
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT * FROM app.custody_exchanges
   WHERE (p_id IS NOT NULL AND id = p_id)
      OR (p_token IS NOT NULL AND share_token = p_token)
   LIMIT 1;
$$;

-- 8. Seed realistic starter cross-stakeholder records for the flagship Houston demo orgs (idempotent)
INSERT INTO app.custody_exchanges (
  id, org_id, property_id, property_name, parcel_record_id, kind, title,
  counterparty_name, counterparty_email, tenant_name, lease_record_id,
  facts, merkle_root, package_digest, share_token, status, reliances
)
VALUES (
  'pkg_demo_001',
  '00000000-0000-4000-8000-000000000002'::uuid,
  'prop_portway',
  'Portway Logistics Center — Bldg A',
  'par_GKAQ9YCGEMN95',
  'estoppel',
  'Tenant Estoppel & Certified Rent Roll — Portway Logistics Center',
  'Gulf Coast Freight Solutions LLC',
  'cre@gulfcoastfreight.example',
  'Gulf Coast Freight Solutions LLC',
  'lse_2M7K9P4Q8R1VW',
  '[
    {"predicate":"parcel.record_id","subject":"Portway Logistics Center — Bldg A","value":"par_GKAQ9YCGEMN95","as_of":"2026-12-05"},
    {"predicate":"lease.monthly_base_rent_cents","subject":"Gulf Coast Freight Solutions LLC (lse_2M7K9P4Q8R1VW)","value":5425000,"expiration":"2031-03-31","source":"Lease p.4 · Verified"},
    {"predicate":"lease.security_deposit_cents","subject":"Gulf Coast Freight Solutions LLC (lse_2M7K9P4Q8R1VW)","value":10850000,"as_of":"2026-12-05"},
    {"predicate":"lease.no_landlord_default","subject":"Gulf Coast Freight Solutions LLC (lse_2M7K9P4Q8R1VW)","value":true,"as_of":"2026-12-05"}
  ]'::jsonb,
  '5f84b2c1d7e04a8c3f6215e9d4a0b8c7e1f234567890abcdef1234567890abcd',
  'sha256:4a12e8f9c3b7105d8e2390a1f4c6b7e8d90123456789abcdef0123456789cdef',
  'tok_portway_estoppel_2026',
  'sent_to_counterparty',
  '[{"relier_name":"First Republic Commercial Debt Desk","relier_role":"lender","verified_at":"2026-12-04T16:10:00Z","merkle_verified":true,"decision":"rely","note":"Verified 2026 rent roll & HCAD par_GKAQ9YCGEMN95 for $11.7M senior refinancing"}]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.property_work_orders (
  id, org_id, property_id, property_name, lease_record_id, tenant_name,
  category, priority, title, description, estimated_cost_cents, status, created_by_role
)
VALUES
  (
    'wo_demo_001',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'prop_portway',
    'Portway Logistics Center — Bldg A',
    'lse_2M7K9P4Q8R1VW',
    'Gulf Coast Freight Solutions LLC',
    'dock_door',
    'high',
    'Dock Leveler #14 Hydraulic Seal Replacement',
    'Tenant reported slow lift pressure on Bay 14 hydraulic dock leveler; PM vendor quoted same-day seal replacement.',
    385000,
    'in_progress',
    'tenant'
  ),
  (
    'wo_demo_002',
    '00000000-0000-4000-8000-000000000002'::uuid,
    'prop_energy',
    'Energy Plaza West — Tower II',
    'lse_7T2Y5U8I1O4PL',
    'Lone Star Maritime Engineering',
    'coi_insurance',
    'normal',
    '2027 Annual Certificate of Insurance (COI) Renewal',
    'Automated 30-day COI expiration alert generated by FactLot PM desk; awaiting updated $5M umbrella endorsement.',
    0,
    'open',
    'pm'
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tax_protest_cases (
  id, org_id, property_id, property_name, parcel_record_id, tax_year, county,
  notice_delivered_date, protest_deadline, assessed_value_cents, proposed_value_cents,
  estimated_savings_cents, effective_tax_rate_pct, building_sf, status, arb_hearing_date, notes
)
VALUES (
  'tax_demo_001',
  '00000000-0000-4000-8000-000000000002'::uuid,
  'prop_portway',
  'Portway Logistics Center — Bldg A',
  'par_GKAQ9YCGEMN95',
  2026,
  'Harris',
  '2026-04-28',
  '2026-05-28',
  1680000000,
  1490000000,
  4446000,
  2.3400,
  100000,
  'evidence_ready',
  '2026-06-18',
  'Texas Tax Code §41.43(b)(3) unequal appraisal evidence grid assembled against 6 Ship Channel industrial peers.'
)
ON CONFLICT (id) DO NOTHING;

-- 9. Least-Privilege Grants
GRANT SELECT, INSERT, UPDATE, DELETE ON app.custody_exchanges, app.tax_protest_cases, app.property_work_orders, app.investor_lois TO platform_app_rw;
REVOKE ALL ON FUNCTION app.list_incoming_mandates(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.mark_mandate_accepted(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.submit_public_loi(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, BIGINT, TEXT, INT, INT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.get_custody_by_id_or_token(TEXT, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.list_incoming_mandates(UUID) TO platform_app_rw;
GRANT EXECUTE ON FUNCTION app.mark_mandate_accepted(UUID, UUID) TO platform_app_rw;
GRANT EXECUTE ON FUNCTION app.submit_public_loi(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, BIGINT, TEXT, INT, INT, TEXT) TO platform_app_rw, platform_site_ro;
GRANT EXECUTE ON FUNCTION app.get_custody_by_id_or_token(TEXT, TEXT) TO platform_app_rw, platform_site_ro;
