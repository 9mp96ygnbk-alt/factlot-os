-- ============================================================================
-- Migration 0013: Sealed FactLot Packets, Honest Data Model, 4-Year Record
--                 Retention (22 TAC §535.2(h)), and Complete Houston CRE
--                 Broker Transaction Workflows
-- ============================================================================

-- 1. Immutability & Append-Only Trigger Function (enforced even against table owner / admin)
CREATE OR REPLACE FUNCTION app.forbid_immutable_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Immutable FactLot record on %.%: sealed versions and append-only events cannot be updated or deleted',
    TG_TABLE_SCHEMA, TG_TABLE_NAME;
END;
$$;

-- 2. 4-Year Transaction Record Retention Columns (22 TAC §535.2(h) — Archive, Don't Hard-Delete)
ALTER TABLE app.custody_exchanges
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

ALTER TABLE app.tax_protest_cases
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

ALTER TABLE app.property_work_orders
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

ALTER TABLE app.investor_lois
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

ALTER TABLE app.owner_approval_items
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

ALTER TABLE app.expense_disputes
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

ALTER TABLE app.tenant_space_requirements
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

ALTER TABLE app.broker_om_releases
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by TEXT,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

ALTER TABLE app.owner_mandates
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS commission_schedule_json JSONB,
  ADD COLUMN IF NOT EXISTS term_months INT,
  ADD COLUMN IF NOT EXISTS starts_on DATE,
  ADD COLUMN IF NOT EXISTS expires_on DATE,
  ADD COLUMN IF NOT EXISTS signed_by_name TEXT,
  ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ;

ALTER TABLE app.listings
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT,
  ADD COLUMN IF NOT EXISTS retention_until TIMESTAMPTZ;

ALTER TABLE app.leads
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

-- 3. Remove Invented LOI Defaults + Add Lease LOI, Feasibility Period (TXR-1801) & Cooperating Broker Fields (F9, F14, T35)
ALTER TABLE app.investor_lois
  ALTER COLUMN investor_firm DROP NOT NULL,
  ALTER COLUMN earnest_money_cents DROP NOT NULL,
  ALTER COLUMN earnest_money_cents DROP DEFAULT,
  ALTER COLUMN financing_type DROP NOT NULL,
  ALTER COLUMN financing_type DROP DEFAULT,
  ALTER COLUMN diligence_days DROP NOT NULL,
  ALTER COLUMN diligence_days DROP DEFAULT,
  ALTER COLUMN closing_days DROP NOT NULL,
  ALTER COLUMN closing_days DROP DEFAULT,
  ADD COLUMN IF NOT EXISTS feasibility_days INT,
  ADD COLUMN IF NOT EXISTS proposed_rent_psf_cents BIGINT,
  ADD COLUMN IF NOT EXISTS rent_basis TEXT,
  ADD COLUMN IF NOT EXISTS lease_term_months INT,
  ADD COLUMN IF NOT EXISTS rentable_sf INT,
  ADD COLUMN IF NOT EXISTS ti_allowance_psf_cents BIGINT,
  ADD COLUMN IF NOT EXISTS free_rent_months NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS cooperating_broker_firm TEXT,
  ADD COLUMN IF NOT EXISTS cooperating_broker_name TEXT,
  ADD COLUMN IF NOT EXISTS cooperating_broker_license TEXT,
  ADD COLUMN IF NOT EXISTS cooperating_broker_email TEXT,
  ADD COLUMN IF NOT EXISTS packet_id TEXT,
  ADD COLUMN IF NOT EXISTS packet_version INT;

ALTER TABLE app.organizations
  ALTER COLUMN require_listing_agreement SET DEFAULT true;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT oid::regprocedure AS sig
      FROM pg_proc
     WHERE proname = 'submit_public_loi'
       AND pronamespace = 'app'::regnamespace
  LOOP
    EXECUTE 'DROP FUNCTION ' || r.sig;
  END LOOP;

  FOR r IN
    SELECT oid::regprocedure AS sig
      FROM pg_proc
     WHERE proname = 'get_custody_by_id_or_token'
       AND pronamespace = 'app'::regnamespace
  LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || r.sig || ' FROM platform_site_ro';
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION app.submit_public_loi_v2(
  p_broker_org_id UUID,
  p_payload JSONB
)
RETURNS app.investor_lois
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row app.investor_lois;
  v_offer_type TEXT := CASE WHEN (p_payload->>'offer_type') = 'lease' THEN 'lease' ELSE 'acquisition' END;
  v_feas_days INT := NULLIF(p_payload->>'feasibility_days', '')::INT;
  v_dil_days INT := COALESCE(v_feas_days, NULLIF(p_payload->>'diligence_days', '')::INT);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.organizations WHERE id = p_broker_org_id AND active = true) THEN
    RAISE EXCEPTION 'Target brokerage organization not found or inactive';
  END IF;
  INSERT INTO app.investor_lois (
    id, org_id, listing_id, listing_slug, listing_name, parcel_record_id,
    investor_name, investor_firm, investor_email, offer_type,
    offer_price_cents, earnest_money_cents, financing_type,
    diligence_days, feasibility_days, closing_days,
    proposed_rent_psf_cents, rent_basis, lease_term_months, rentable_sf,
    ti_allowance_psf_cents, free_rent_months,
    cooperating_broker_firm, cooperating_broker_name, cooperating_broker_license, cooperating_broker_email,
    packet_id, packet_version, notes
  )
  VALUES (
    coalesce(nullif(btrim(p_payload->>'id'), ''), 'loi_' || substr(md5(gen_random_uuid()::text), 1, 12)),
    p_broker_org_id,
    nullif(btrim(coalesce(p_payload->>'listing_id', '')), ''),
    nullif(btrim(coalesce(p_payload->>'listing_slug', '')), ''),
    left(btrim(coalesce(p_payload->>'listing_name', '')), 200),
    nullif(btrim(coalesce(p_payload->>'parcel_record_id', '')), ''),
    left(btrim(coalesce(p_payload->>'investor_name', '')), 160),
    nullif(left(btrim(coalesce(p_payload->>'investor_firm', '')), 160), ''),
    lower(btrim(coalesce(p_payload->>'investor_email', ''))),
    v_offer_type,
    greatest(0, coalesce(NULLIF(p_payload->>'offer_price_cents', '')::BIGINT, 0)),
    CASE WHEN NULLIF(p_payload->>'earnest_money_cents', '') IS NOT NULL
      THEN greatest(0, (p_payload->>'earnest_money_cents')::BIGINT) ELSE NULL END,
    nullif(left(btrim(coalesce(p_payload->>'financing_type', '')), 120), ''),
    v_dil_days,
    COALESCE(v_feas_days, v_dil_days),
    NULLIF(p_payload->>'closing_days', '')::INT,
    NULLIF(p_payload->>'proposed_rent_psf_cents', '')::BIGINT,
    nullif(left(btrim(coalesce(p_payload->>'rent_basis', '')), 60), ''),
    NULLIF(p_payload->>'lease_term_months', '')::INT,
    NULLIF(p_payload->>'rentable_sf', '')::INT,
    NULLIF(p_payload->>'ti_allowance_psf_cents', '')::BIGINT,
    NULLIF(p_payload->>'free_rent_months', '')::NUMERIC(5,2),
    nullif(left(btrim(coalesce(p_payload->>'cooperating_broker_firm', '')), 160), ''),
    nullif(left(btrim(coalesce(p_payload->>'cooperating_broker_name', '')), 160), ''),
    nullif(left(btrim(coalesce(p_payload->>'cooperating_broker_license', '')), 60), ''),
    nullif(lower(btrim(coalesce(p_payload->>'cooperating_broker_email', ''))), ''),
    nullif(btrim(coalesce(p_payload->>'packet_id', '')), ''),
    NULLIF(p_payload->>'packet_version', '')::INT,
    nullif(left(btrim(coalesce(p_payload->>'notes', '')), 2000), '')
  )
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION app.submit_public_loi_v2(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_public_loi_v2(UUID, JSONB) TO platform_app_rw;

-- 4. Enrich Lease & Deal Schemas for Complete Houston CRE Transaction Lifecycles (F6–F22, T25, T34, T36)
ALTER TABLE app.leases
  ADD COLUMN IF NOT EXISTS rent_commencement_on DATE,
  ADD COLUMN IF NOT EXISTS occupancy_on DATE,
  ADD COLUMN IF NOT EXISTS area_basis TEXT CHECK (area_basis IN ('rentable', 'usable', 'gross')),
  ADD COLUMN IF NOT EXISTS renewal_options_json JSONB,
  ADD COLUMN IF NOT EXISTS termination_option_json JSONB,
  ADD COLUMN IF NOT EXISTS opex_base_year INT,
  ADD COLUMN IF NOT EXISTS expense_stop_psf_cents BIGINT,
  ADD COLUMN IF NOT EXISTS guarantor_name TEXT,
  ADD COLUMN IF NOT EXISTS letter_of_credit_cents BIGINT,
  ADD COLUMN IF NOT EXISTS tenant_email TEXT,
  ADD COLUMN IF NOT EXISTS provenance_method TEXT NOT NULL DEFAULT 'reported'
    CHECK (provenance_method IN ('reported', 'checked_by_person', 'extracted')),
  ADD COLUMN IF NOT EXISTS checked_by_name TEXT,
  ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS post_signing_milestones_json JSONB;

ALTER TABLE app.deals
  ADD COLUMN IF NOT EXISTS intermediary_active BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS intermediary_consent_on DATE,
  ADD COLUMN IF NOT EXISTS intermediary_appointments_notice_on DATE,
  ADD COLUMN IF NOT EXISTS representation_agreement_json JSONB,
  ADD COLUMN IF NOT EXISTS iabs_delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cooperating_broker_json JSONB,
  ADD COLUMN IF NOT EXISTS contract_dates_json JSONB,
  ADD COLUMN IF NOT EXISTS escrow_party_json JSONB,
  ADD COLUMN IF NOT EXISTS diligence_checklist_json JSONB,
  ADD COLUMN IF NOT EXISTS commission_schedule_json JSONB,
  ADD COLUMN IF NOT EXISTS exchange_1031_json JSONB;

-- 5. Houston Sale & Lease Comparables Vault (F16 & T37: Texas non-disclosure -> sale prices NEVER public_record!)
CREATE TABLE IF NOT EXISTS app.broker_comparables (
  id                       TEXT PRIMARY KEY,
  org_id                   UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  comp_kind                TEXT NOT NULL CHECK (comp_kind IN ('sale', 'lease')),
  parcel_record_id         TEXT,
  property_name            TEXT NOT NULL,
  address                  TEXT NOT NULL,
  submarket                TEXT NOT NULL,
  county                   TEXT NOT NULL DEFAULT 'Harris',
  asset_class              TEXT NOT NULL,
  area_sf                  INT CHECK (area_sf IS NULL OR area_sf > 0),
  area_basis               TEXT CHECK (area_basis IN ('rentable', 'usable', 'gross')),
  transaction_date         DATE,
  sale_price_cents         BIGINT,
  price_psf_cents          BIGINT,
  cap_rate_bps             INT,
  annual_rent_psf_cents    BIGINT,
  rent_basis               TEXT,
  ti_allowance_psf_cents   BIGINT,
  free_rent_months         NUMERIC(5,2),
  term_months              INT,
  buyer_or_tenant          TEXT,
  seller_or_landlord       TEXT,
  provenance_label         TEXT NOT NULL DEFAULT 'reported'
    CHECK (provenance_label IN ('reported', 'checked_by_person', 'extracted')),
  source_citation          TEXT NOT NULL,
  checked_by_name          TEXT,
  notes                    TEXT,
  archived_at              TIMESTAMPTZ,
  created_by               UUID,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT tx_nondisclosure_sale_never_public_record CHECK (provenance_label <> 'public_record')
);

CREATE INDEX IF NOT EXISTS ix_broker_comparables_org ON app.broker_comparables (org_id, comp_kind, created_at DESC) WHERE archived_at IS NULL;
ALTER TABLE app.broker_comparables ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.broker_comparables FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS broker_comparables_isolation ON app.broker_comparables;
CREATE POLICY broker_comparables_isolation ON app.broker_comparables
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
DROP POLICY IF EXISTS broker_comparables_owner_manage ON app.broker_comparables;
CREATE POLICY broker_comparables_owner_manage ON app.broker_comparables
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- ============================================================================
-- 6. THE SEALED FACTLOT PACKET ENGINE (Decision 1, Section 3, Section 7 D1-A)
-- ============================================================================

-- 6a. app.packets (Packet Thread)
CREATE TABLE IF NOT EXISTS app.packets (
  id                     TEXT PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  org_name               TEXT NOT NULL,
  packet_type            TEXT NOT NULL CHECK (packet_type IN (
    'listing_pitch',
    'tenant_comparison',
    'owner_review_portfolio',
    'owner_review_tax',
    'offering_package',
    'estoppel',
    'rent_roll',
    'rent_statement',
    'cam_reconciliation',
    'tax_evidence'
  )),
  title                  TEXT NOT NULL,
  subject_id             TEXT NOT NULL,
  parcel_record_id       TEXT,
  property_id            TEXT,
  listing_id             TEXT,
  deal_id                TEXT,
  lease_id               TEXT,
  status                 TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft',
    'in_review',
    'sealed',
    'sent',
    'opened',
    'verified',
    'confirmed',
    'disputed',
    'relied',
    'acted',
    'declined',
    'updated',
    'recalled',
    'expired',
    'archived'
  )),
  current_version        INT NOT NULL DEFAULT 0,
  approved_version       INT NOT NULL DEFAULT 0,
  draft_payload_json     JSONB,
  forwarding_allowed     BOOLEAN NOT NULL DEFAULT true,
  requires_approval      BOOLEAN NOT NULL DEFAULT false,
  approved_by_user_id    UUID,
  approved_by_name       TEXT,
  approved_at            TIMESTAMPTZ,
  recall_reason          TEXT,
  recalled_by_name       TEXT,
  recalled_at            TIMESTAMPTZ,
  created_by_user_id     UUID,
  created_by_name        TEXT NOT NULL,
  created_by_role        TEXT NOT NULL,
  archived_at            TIMESTAMPTZ,
  retention_until        TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_packets_org_created ON app.packets (org_id, created_at DESC) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_packets_org_subject ON app.packets (org_id, subject_id, packet_type);
ALTER TABLE app.packets ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.packets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS packets_isolation ON app.packets;
CREATE POLICY packets_isolation ON app.packets
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
DROP POLICY IF EXISTS packets_owner_manage ON app.packets;
CREATE POLICY packets_owner_manage ON app.packets
  FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 6b. app.packet_versions (Immutable Sealed Versions — protected by DB trigger)
CREATE TABLE IF NOT EXISTS app.packet_versions (
  id                     TEXT PRIMARY KEY,
  packet_id              TEXT NOT NULL REFERENCES app.packets(id) ON DELETE RESTRICT,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  version                INT NOT NULL CHECK (version >= 1),
  purpose_code           TEXT NOT NULL,
  purpose_text           TEXT NOT NULL,
  as_of_date             DATE NOT NULL,
  note                   TEXT NOT NULL DEFAULT '',
  attestation            TEXT NOT NULL,
  facts_json             JSONB NOT NULL,
  fact_labels_json       JSONB NOT NULL,
  calc_receipts_json     JSONB NOT NULL DEFAULT '[]'::jsonb,
  label_summary_json     JSONB NOT NULL,
  conflicts_json         JSONB NOT NULL DEFAULT '[]'::jsonb,
  change_summary_json    JSONB,
  fact_package_json      JSONB NOT NULL,
  merkle_root            TEXT NOT NULL,
  package_digest         TEXT NOT NULL,
  envelope_json          JSONB NOT NULL,
  envelope_digest        TEXT NOT NULL,
  signature_json         JSONB,
  sealed_by_user_id      UUID,
  sealed_by_name         TEXT NOT NULL,
  sealed_by_role         TEXT NOT NULL,
  sealed_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (packet_id, version)
);

CREATE INDEX IF NOT EXISTS ix_packet_versions_pkt ON app.packet_versions (packet_id, version DESC);
ALTER TABLE app.packet_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.packet_versions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS packet_versions_isolation ON app.packet_versions;
CREATE POLICY packet_versions_isolation ON app.packet_versions
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
DROP POLICY IF EXISTS packet_versions_owner_manage ON app.packet_versions;
CREATE POLICY packet_versions_owner_manage ON app.packet_versions
  FOR ALL TO postgres USING (true) WITH CHECK (true);

DROP TRIGGER IF EXISTS trg_packet_versions_immutable ON app.packet_versions;
CREATE TRIGGER trg_packet_versions_immutable
  BEFORE UPDATE OR DELETE ON app.packet_versions
  FOR EACH ROW
  EXECUTE FUNCTION app.forbid_immutable_mutation();

-- 6c. app.packet_recipients (SHA-256 hashed link tokens + dual-org Inbox RLS)
CREATE TABLE IF NOT EXISTS app.packet_recipients (
  id                           TEXT PRIMARY KEY,
  packet_id                    TEXT NOT NULL REFERENCES app.packets(id) ON DELETE RESTRICT,
  org_id                       UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  recipient_org_id             UUID REFERENCES app.organizations(id) ON DELETE SET NULL,
  recipient_name               TEXT NOT NULL,
  recipient_email              TEXT NOT NULL,
  recipient_role               TEXT NOT NULL CHECK (recipient_role IN (
    'broker','agent','assistant','owner','pm','tenant','lender','tax_consultant','attorney','investor'
  )),
  recipient_firm               TEXT,
  token_hash                   TEXT NOT NULL UNIQUE,
  email_otp_hash               TEXT,
  email_otp_expires_at         TIMESTAMPTZ,
  email_otp_attempts           INT NOT NULL DEFAULT 0,
  email_verified_at            TIMESTAMPTZ,
  expires_at                   TIMESTAMPTZ NOT NULL,
  nda_required                 BOOLEAN NOT NULL DEFAULT false,
  nda_accepted_at              TIMESTAMPTZ,
  nda_signer_name              TEXT,
  forwarded_from_recipient_id  TEXT REFERENCES app.packet_recipients(id) ON DELETE SET NULL,
  status                       TEXT NOT NULL DEFAULT 'sent' CHECK (status IN (
    'sent',
    'opened',
    'verified',
    'confirmed',
    'disputed',
    'relied',
    'acted',
    'declined',
    'revoked'
  )),
  sent_version                 INT NOT NULL DEFAULT 1,
  last_version_seen            INT,
  confirmed_version            INT,
  relied_version               INT,
  response_json                JSONB,
  claimed_at                   TIMESTAMPTZ,
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_packet_recipients_pkt ON app.packet_recipients (packet_id, created_at ASC);
CREATE INDEX IF NOT EXISTS ix_packet_recipients_inbox_org ON app.packet_recipients (recipient_org_id, created_at DESC) WHERE recipient_org_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_packet_recipients_email ON app.packet_recipients (lower(recipient_email));
ALTER TABLE app.packet_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.packet_recipients FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS packet_recipients_select ON app.packet_recipients;
CREATE POLICY packet_recipients_select ON app.packet_recipients
  FOR SELECT TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR recipient_org_id = (SELECT app.current_org_id()));
DROP POLICY IF EXISTS packet_recipients_insert ON app.packet_recipients;
CREATE POLICY packet_recipients_insert ON app.packet_recipients
  FOR INSERT TO platform_app_rw
  WITH CHECK (org_id = (SELECT app.current_org_id()));
DROP POLICY IF EXISTS packet_recipients_update ON app.packet_recipients;
CREATE POLICY packet_recipients_update ON app.packet_recipients
  FOR UPDATE TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
DROP POLICY IF EXISTS packet_recipients_delete ON app.packet_recipients;
DROP POLICY IF EXISTS packet_recipients_owner_manage ON app.packet_recipients;
CREATE POLICY packet_recipients_owner_manage ON app.packet_recipients
  FOR ALL TO postgres USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION app.guard_packet_recipient_sender_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Direct table updates by platform_app_rw (sender org) can only revoke/expire links, never spoof counterparty receipts!
  IF SESSION_USER = 'platform_app_rw' AND CURRENT_USER = 'platform_app_rw' THEN
    IF NEW.nda_accepted_at IS DISTINCT FROM OLD.nda_accepted_at
       OR NEW.nda_signer_name IS DISTINCT FROM OLD.nda_signer_name
       OR NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at
       OR NEW.confirmed_version IS DISTINCT FROM OLD.confirmed_version
       OR NEW.relied_version IS DISTINCT FROM OLD.relied_version
       OR NEW.response_json IS DISTINCT FROM OLD.response_json
       OR NEW.recipient_org_id IS DISTINCT FROM OLD.recipient_org_id THEN
      RAISE EXCEPTION 'Counterparty acceptance, confirmation, and reliance fields can only be updated by recipient token actions';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_packet_recipient_sender_update ON app.packet_recipients;
CREATE TRIGGER trg_guard_packet_recipient_sender_update
  BEFORE UPDATE ON app.packet_recipients
  FOR EACH ROW
  EXECUTE FUNCTION app.guard_packet_recipient_sender_update();

-- 6d. app.packet_events (Append-only Audit & Thread Log — protected by DB trigger)
CREATE TABLE IF NOT EXISTS app.packet_events (
  id                     TEXT PRIMARY KEY,
  packet_id              TEXT NOT NULL REFERENCES app.packets(id) ON DELETE RESTRICT,
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  recipient_id           TEXT REFERENCES app.packet_recipients(id) ON DELETE SET NULL,
  version                INT,
  event_kind             TEXT NOT NULL CHECK (event_kind IN (
    'created',
    'sealed',
    'approved',
    'sent',
    'opened',
    'nda_accepted',
    'email_verified',
    'verified',
    'asked',
    'answered',
    'forwarded',
    'downloaded',
    'confirmed',
    'disputed',
    'relied',
    'acted',
    'declined',
    'updated',
    'recalled',
    'claimed',
    'conflict_acknowledged'
  )),
  actor_name             TEXT NOT NULL,
  actor_email            TEXT,
  actor_role             TEXT,
  fact_index             INT,
  detail_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
  billable               BOOLEAN NOT NULL DEFAULT false,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_packet_events_pkt ON app.packet_events (packet_id, created_at ASC);
ALTER TABLE app.packet_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.packet_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS packet_events_isolation ON app.packet_events;
CREATE POLICY packet_events_isolation ON app.packet_events
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
DROP POLICY IF EXISTS packet_events_owner_manage ON app.packet_events;
CREATE POLICY packet_events_owner_manage ON app.packet_events
  FOR ALL TO postgres USING (true) WITH CHECK (true);

DROP TRIGGER IF EXISTS trg_packet_events_immutable ON app.packet_events;
CREATE TRIGGER trg_packet_events_immutable
  BEFORE UPDATE OR DELETE ON app.packet_events
  FOR EACH ROW
  EXECUTE FUNCTION app.forbid_immutable_mutation();

-- ============================================================================
-- 7. ZERO-ACCOUNT RECIPIENT & CROSS-FIRM INBOX SECURITY DEFINER FUNCTIONS
-- ============================================================================

/**
 * Resolves a single Packet Recipient link by SHA-256 token hash.
 * Enforces:
 *  - Expiry, revocation & recall checks
 *  - Mandatory NDA gate before revealing facts, notes, or calculation receipts
 *  - Strict bidder/recipient isolation (never reveals other recipients or their questions)
 *  - Exposes Tenant Estoppel Confirmation receipt to Lender/Buyer reliers on the same estoppel packet
 */
CREATE OR REPLACE FUNCTION app.resolve_packet_by_token_hash(p_token_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rcp app.packet_recipients;
  v_pkt app.packets;
  v_ver app.packet_versions;
  v_nda_locked BOOLEAN;
  v_versions_meta JSONB;
  v_thread_events JSONB;
  v_tenant_confirmations JSONB;
BEGIN
  IF length(btrim(coalesce(p_token_hash, ''))) <> 64 THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_rcp
    FROM app.packet_recipients
   WHERE token_hash = p_token_hash
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_pkt
    FROM app.packets
   WHERE id = v_rcp.packet_id
   LIMIT 1;

  IF NOT FOUND OR v_pkt.archived_at IS NOT NULL OR v_pkt.approved_version < 1 THEN
    RETURN NULL;
  END IF;

  IF v_rcp.status = 'revoked' THEN
    RETURN jsonb_build_object('error', 'revoked', 'title', v_pkt.title, 'org_name', v_pkt.org_name);
  END IF;

  IF v_rcp.expires_at < now() THEN
    RETURN jsonb_build_object(
      'error', 'expired',
      'title', v_pkt.title,
      'org_name', v_pkt.org_name,
      'expired_at', v_rcp.expires_at
    );
  END IF;

  SELECT * INTO v_ver
    FROM app.packet_versions
   WHERE packet_id = v_pkt.id
     AND version = v_pkt.approved_version
   LIMIT 1;

  v_nda_locked := (v_rcp.nda_required = true AND v_rcp.nda_accepted_at IS NULL);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'version', pv.version,
    'as_of_date', pv.as_of_date,
    'merkle_root', pv.merkle_root,
    'package_digest', pv.package_digest,
    'envelope_digest', pv.envelope_digest,
    'sealed_by_name', pv.sealed_by_name,
    'sealed_at', pv.sealed_at,
    'change_summary', CASE WHEN v_nda_locked THEN NULL ELSE pv.change_summary_json END
  ) ORDER BY pv.version DESC), '[]'::jsonb)
    INTO v_versions_meta
    FROM app.packet_versions pv
   WHERE pv.packet_id = v_pkt.id
     AND pv.version <= v_pkt.approved_version;

  -- Scoped event timeline: approved version seals/recalls + ONLY this recipient's own events + tenant estoppel confirmations (for reliers)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', pe.id,
    'version', pe.version,
    'event_kind', pe.event_kind,
    'actor_name', pe.actor_name,
    'actor_role', pe.actor_role,
    'fact_index', pe.fact_index,
    'detail', CASE WHEN v_nda_locked THEN '{}'::jsonb ELSE pe.detail_json END,
    'created_at', pe.created_at
  ) ORDER BY pe.created_at ASC), '[]'::jsonb)
    INTO v_thread_events
    FROM app.packet_events pe
   WHERE pe.packet_id = v_pkt.id
     AND (pe.version IS NULL OR pe.version <= v_pkt.approved_version)
     AND (
       pe.recipient_id = v_rcp.id
       OR pe.event_kind IN ('sealed', 'updated', 'recalled')
       OR (v_pkt.packet_type = 'estoppel' AND pe.event_kind IN ('confirmed', 'disputed'))
     );

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'version', pe.version,
    'event_kind', pe.event_kind,
    'actor_name', pe.actor_name,
    'fact_index', pe.fact_index,
    'detail', pe.detail_json,
    'created_at', pe.created_at
  ) ORDER BY pe.created_at DESC), '[]'::jsonb)
    INTO v_tenant_confirmations
    FROM app.packet_events pe
   WHERE pe.packet_id = v_pkt.id
     AND v_pkt.packet_type = 'estoppel'
     AND (pe.version IS NULL OR pe.version <= v_pkt.approved_version)
     AND pe.event_kind IN ('confirmed', 'disputed');

  RETURN jsonb_build_object(
    'packet', jsonb_build_object(
      'id', v_pkt.id,
      'org_id', v_pkt.org_id,
      'org_name', v_pkt.org_name,
      'packet_type', v_pkt.packet_type,
      'title', v_pkt.title,
      'subject_id', v_pkt.subject_id,
      'parcel_record_id', v_pkt.parcel_record_id,
      'status', CASE WHEN v_pkt.status = 'recalled' THEN 'recalled' ELSE 'sent' END,
      'current_version', v_pkt.approved_version,
      'forwarding_allowed', v_pkt.forwarding_allowed AND NOT v_rcp.nda_required,
      'recall_reason', v_pkt.recall_reason,
      'recalled_by_name', v_pkt.recalled_by_name,
      'recalled_at', v_pkt.recalled_at
    ),
    'recipient', jsonb_build_object(
      'id', v_rcp.id,
      'recipient_name', v_rcp.recipient_name,
      'recipient_email_masked', regexp_replace(v_rcp.recipient_email, '(^.).*(@.*$)', '\1***\2'),
      'recipient_role', v_rcp.recipient_role,
      'recipient_firm', v_rcp.recipient_firm,
      'nda_required', v_rcp.nda_required,
      'nda_accepted_at', v_rcp.nda_accepted_at,
      'nda_signer_name', v_rcp.nda_signer_name,
      'email_verified', (v_rcp.email_verified_at IS NOT NULL),
      'expires_at', v_rcp.expires_at,
      'status', v_rcp.status,
      'sent_version', v_rcp.sent_version,
      'last_version_seen', v_rcp.last_version_seen,
      'confirmed_version', v_rcp.confirmed_version,
      'relied_version', v_rcp.relied_version,
      'updated_since_last_open', (v_rcp.last_version_seen IS NOT NULL AND v_pkt.approved_version > v_rcp.last_version_seen),
      'reliance_superseded', (v_rcp.relied_version IS NOT NULL AND v_pkt.approved_version > v_rcp.relied_version),
      'response', v_rcp.response_json
    ),
    'nda_locked', v_nda_locked,
    'version', jsonb_build_object(
      'version', v_ver.version,
      'purpose_code', v_ver.purpose_code,
      'purpose_text', v_ver.purpose_text,
      'as_of_date', v_ver.as_of_date,
      'merkle_root', v_ver.merkle_root,
      'package_digest', v_ver.package_digest,
      'envelope_digest', v_ver.envelope_digest,
      'signature', v_ver.signature_json,
      'label_summary', v_ver.label_summary_json,
      'sealed_by_name', v_ver.sealed_by_name,
      'sealed_by_role', v_ver.sealed_by_role,
      'sealed_at', v_ver.sealed_at,
      'note', CASE WHEN v_nda_locked THEN NULL ELSE v_ver.note END,
      'attestation', CASE WHEN v_nda_locked THEN NULL ELSE v_ver.attestation END,
      'facts', CASE WHEN v_nda_locked THEN NULL ELSE v_ver.facts_json END,
      'fact_labels', CASE WHEN v_nda_locked THEN NULL ELSE v_ver.fact_labels_json END,
      'calc_receipts', CASE WHEN v_nda_locked THEN NULL ELSE v_ver.calc_receipts_json END,
      'change_summary', CASE WHEN v_nda_locked THEN NULL ELSE v_ver.change_summary_json END,
      'fact_package', CASE WHEN v_nda_locked THEN NULL ELSE v_ver.fact_package_json END,
      'envelope', CASE WHEN v_nda_locked THEN NULL ELSE v_ver.envelope_json END
    ),
    'versions_history', v_versions_meta,
    'events', v_thread_events,
    'tenant_confirmations', CASE WHEN v_nda_locked THEN '[]'::jsonb ELSE v_tenant_confirmations END
  );
END;
$$;
REVOKE ALL ON FUNCTION app.resolve_packet_by_token_hash(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_packet_by_token_hash(TEXT) TO platform_app_rw;

/**
 * Records a recipient open, NDA acceptance, email verification, cryptographic check,
 * per-fact question, confirmation, dispute, reliance, forward, or business decision.
 */
CREATE OR REPLACE FUNCTION app.record_packet_token_action(
  p_token_hash TEXT,
  p_event_id TEXT,
  p_event_kind TEXT,
  p_actor_name TEXT,
  p_actor_role TEXT,
  p_fact_index INT,
  p_detail JSONB,
  p_billable BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rcp app.packet_recipients;
  v_pkt app.packets;
  v_next_rcp_status TEXT;
  v_next_pkt_status TEXT;
BEGIN
  IF length(btrim(coalesce(p_token_hash, ''))) <> 64 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Invalid recipient token hash');
  END IF;

  IF p_event_kind NOT IN ('opened','nda_accepted','email_verified','verified','asked','confirmed','disputed','relied','acted','declined') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Unsupported recipient event kind');
  END IF;

  SELECT * INTO v_rcp
    FROM app.packet_recipients
   WHERE token_hash = p_token_hash
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recipient link not found');
  END IF;

  SELECT * INTO v_pkt
    FROM app.packets
   WHERE id = v_rcp.packet_id
   FOR UPDATE;

  IF NOT FOUND OR v_pkt.archived_at IS NOT NULL OR v_pkt.approved_version < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Packet not found or awaiting approval');
  END IF;

  IF v_rcp.status = 'revoked' OR v_rcp.expires_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recipient link has expired or been revoked');
  END IF;

  IF v_pkt.status = 'recalled' AND p_event_kind NOT IN ('opened', 'verified') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This packet was recalled by the sender and cannot accept new actions');
  END IF;

  IF v_rcp.nda_required AND v_rcp.nda_accepted_at IS NULL AND p_event_kind NOT IN ('nda_accepted', 'email_verified') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Confidentiality / NDA terms must be accepted before viewing or acting on this packet');
  END IF;

  IF v_pkt.packet_type = 'estoppel' AND p_event_kind IN ('confirmed', 'disputed') AND v_rcp.recipient_role <> 'tenant' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only a tenant recipient may confirm or dispute an estoppel packet');
  END IF;

  IF p_event_kind = 'relied' AND v_rcp.recipient_role NOT IN ('lender', 'investor', 'attorney', 'owner', 'broker') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recipient role cannot record institutional reliance on this packet');
  END IF;

  v_next_rcp_status := CASE p_event_kind
    WHEN 'opened' THEN CASE WHEN v_rcp.status = 'sent' THEN 'opened' ELSE v_rcp.status END
    WHEN 'verified' THEN CASE WHEN v_rcp.status IN ('sent', 'opened') THEN 'verified' ELSE v_rcp.status END
    WHEN 'confirmed' THEN 'confirmed'
    WHEN 'disputed' THEN 'disputed'
    WHEN 'relied' THEN 'relied'
    WHEN 'acted' THEN 'acted'
    WHEN 'declined' THEN 'declined'
    ELSE v_rcp.status
  END;

  UPDATE app.packet_recipients
     SET status = v_next_rcp_status,
         last_version_seen = v_pkt.approved_version,
         nda_accepted_at = CASE WHEN p_event_kind = 'nda_accepted' THEN COALESCE(nda_accepted_at, now()) ELSE nda_accepted_at END,
         nda_signer_name = CASE WHEN p_event_kind = 'nda_accepted' THEN COALESCE(nda_signer_name, left(btrim(p_actor_name), 160)) ELSE nda_signer_name END,
         email_verified_at = CASE WHEN p_event_kind IN ('email_verified', 'nda_accepted') AND COALESCE((p_detail->>'email_verified')::boolean, false)
           THEN COALESCE(email_verified_at, now()) ELSE email_verified_at END,
         confirmed_version = CASE WHEN p_event_kind = 'confirmed' THEN v_pkt.approved_version ELSE confirmed_version END,
         relied_version = CASE WHEN p_event_kind = 'relied' THEN v_pkt.approved_version ELSE relied_version END,
         response_json = CASE WHEN p_event_kind IN ('confirmed', 'disputed', 'relied', 'acted', 'declined')
           THEN COALESCE(p_detail, '{}'::jsonb) || jsonb_build_object('version', v_pkt.approved_version, 'recorded_at', now())
           ELSE response_json END,
         updated_at = now()
   WHERE id = v_rcp.id;

  v_next_pkt_status := CASE p_event_kind
    WHEN 'opened' THEN CASE WHEN v_pkt.status IN ('sent', 'updated') THEN 'opened' ELSE v_pkt.status END
    WHEN 'verified' THEN CASE WHEN v_pkt.status IN ('sent', 'updated', 'opened') THEN 'verified' ELSE v_pkt.status END
    WHEN 'confirmed' THEN 'confirmed'
    WHEN 'disputed' THEN 'disputed'
    WHEN 'relied' THEN 'relied'
    WHEN 'acted' THEN 'acted'
    WHEN 'declined' THEN CASE WHEN v_pkt.status IN ('sent', 'opened', 'verified') THEN 'declined' ELSE v_pkt.status END
    ELSE v_pkt.status
  END;

  IF v_next_pkt_status IS DISTINCT FROM v_pkt.status AND v_pkt.status <> 'recalled' THEN
    UPDATE app.packets
       SET status = v_next_pkt_status,
           updated_at = now()
     WHERE id = v_pkt.id;
  END IF;

  INSERT INTO app.packet_events (
    id, packet_id, org_id, recipient_id, version, event_kind,
    actor_name, actor_email, actor_role, fact_index, detail_json, billable
  )
  VALUES (
    p_event_id,
    v_pkt.id,
    v_pkt.org_id,
    v_rcp.id,
    v_pkt.approved_version,
    p_event_kind,
    left(btrim(coalesce(nullif(p_actor_name, ''), v_rcp.recipient_name)), 160),
    v_rcp.recipient_email,
    coalesce(nullif(p_actor_role, ''), v_rcp.recipient_role),
    p_fact_index,
    coalesce(p_detail, '{}'::jsonb),
    coalesce(p_billable, false)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'packet_id', v_pkt.id,
    'packet_type', v_pkt.packet_type,
    'sender_org_id', v_pkt.org_id,
    'recipient_id', v_rcp.id,
    'version', v_pkt.approved_version,
    'recipient_status', v_next_rcp_status,
    'packet_status', v_next_pkt_status
  );
END;
$$;
REVOKE ALL ON FUNCTION app.record_packet_token_action(TEXT, TEXT, TEXT, TEXT, TEXT, INT, JSONB, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_packet_token_action(TEXT, TEXT, TEXT, TEXT, TEXT, INT, JSONB, BOOLEAN) TO platform_app_rw;

/**
 * Stores or checks a 6-digit email verification code hash on a Packet Recipient (Assurance Level D8).
 */
CREATE OR REPLACE FUNCTION app.set_packet_recipient_otp(
  p_token_hash TEXT,
  p_otp_hash TEXT,
  p_ttl_minutes INT DEFAULT 15
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rcp app.packet_recipients;
BEGIN
  UPDATE app.packet_recipients
     SET email_otp_hash = p_otp_hash,
         email_otp_attempts = 0,
         email_otp_expires_at = now() + (greatest(1, least(60, coalesce(p_ttl_minutes, 15)))::text || ' minutes')::interval,
         updated_at = now()
   WHERE token_hash = p_token_hash
     AND status <> 'revoked'
     AND expires_at > now()
   RETURNING * INTO v_rcp;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recipient link not found or expired');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'recipient_email', v_rcp.recipient_email,
    'recipient_email_masked', regexp_replace(v_rcp.recipient_email, '(^.).*(@.*$)', '\1***\2')
  );
END;
$$;
REVOKE ALL ON FUNCTION app.set_packet_recipient_otp(TEXT, TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_packet_recipient_otp(TEXT, TEXT, INT) TO platform_app_rw;

CREATE OR REPLACE FUNCTION app.verify_packet_recipient_otp(
  p_token_hash TEXT,
  p_otp_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rcp app.packet_recipients;
BEGIN
  SELECT * INTO v_rcp
    FROM app.packet_recipients
   WHERE token_hash = p_token_hash
     AND status <> 'revoked'
     AND expires_at > now()
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_rcp.email_verified_at IS NOT NULL THEN
    RETURN true;
  END IF;

  IF v_rcp.email_otp_hash IS NOT NULL
     AND v_rcp.email_otp_attempts < 5
     AND v_rcp.email_otp_hash = p_otp_hash
     AND v_rcp.email_otp_expires_at > now() THEN
    UPDATE app.packet_recipients
       SET email_verified_at = now(),
           email_otp_hash = NULL,
           email_otp_attempts = 0,
           updated_at = now()
     WHERE id = v_rcp.id;
    RETURN true;
  END IF;

  IF v_rcp.email_otp_hash IS NOT NULL THEN
    UPDATE app.packet_recipients
       SET email_otp_attempts = email_otp_attempts + 1,
           email_otp_hash = CASE WHEN email_otp_attempts + 1 >= 5 THEN NULL ELSE email_otp_hash END,
           updated_at = now()
     WHERE id = v_rcp.id;
  END IF;

  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION app.verify_packet_recipient_otp(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.verify_packet_recipient_otp(TEXT, TEXT) TO platform_app_rw;

/**
 * Forwards a Packet link to an advisor/colleague when `forwarding_allowed = true` and `nda_required = false`.
 */
CREATE OR REPLACE FUNCTION app.forward_packet_by_token_hash(
  p_source_token_hash TEXT,
  p_new_recipient_id TEXT,
  p_new_token_hash TEXT,
  p_name TEXT,
  p_email TEXT,
  p_role TEXT,
  p_firm TEXT,
  p_event_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_src app.packet_recipients;
  v_pkt app.packets;
BEGIN
  SELECT * INTO v_src
    FROM app.packet_recipients
   WHERE token_hash = p_source_token_hash
     AND status <> 'revoked'
     AND expires_at > now()
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recipient link invalid or expired');
  END IF;

  SELECT * INTO v_pkt
    FROM app.packets
   WHERE id = v_src.packet_id
   LIMIT 1;

  IF NOT FOUND OR v_pkt.archived_at IS NOT NULL OR v_pkt.status = 'recalled' OR v_pkt.approved_version < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Packet was recalled and cannot be forwarded');
  END IF;

  IF NOT v_pkt.forwarding_allowed OR v_src.nda_required THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Forwarding is disabled on this confidential packet');
  END IF;

  INSERT INTO app.packet_recipients (
    id, packet_id, org_id, recipient_name, recipient_email, recipient_role, recipient_firm,
    token_hash, expires_at, nda_required, forwarded_from_recipient_id, status, sent_version
  )
  VALUES (
    p_new_recipient_id,
    v_pkt.id,
    v_pkt.org_id,
    left(btrim(p_name), 160),
    lower(btrim(p_email)),
    CASE WHEN btrim(coalesce(p_role, '')) IN ('broker','agent','assistant','owner','pm','tenant','lender','tax_consultant','attorney','investor')
      THEN btrim(p_role) ELSE 'attorney' END,
    nullif(left(btrim(coalesce(p_firm, '')), 160), ''),
    p_new_token_hash,
    v_src.expires_at,
    false,
    v_src.id,
    'sent',
    v_pkt.approved_version
  );

  INSERT INTO app.packet_events (
    id, packet_id, org_id, recipient_id, version, event_kind,
    actor_name, actor_email, actor_role, detail_json
  )
  VALUES (
    p_event_id,
    v_pkt.id,
    v_pkt.org_id,
    v_src.id,
    v_pkt.approved_version,
    'forwarded',
    v_src.recipient_name,
    v_src.recipient_email,
    v_src.recipient_role,
    jsonb_build_object('forwarded_to_name', p_name, 'forwarded_to_role', p_role, 'forwarded_to_firm', p_firm)
  );

  RETURN jsonb_build_object('ok', true, 'recipient_id', p_new_recipient_id, 'expires_at', v_src.expires_at);
END;
$$;
REVOKE ALL ON FUNCTION app.forward_packet_by_token_hash(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.forward_packet_by_token_hash(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO platform_app_rw;

/**
 * Lists received Packets in a Firm's Packet Inbox (strictly enforces caller org context,
 * zero visibility into sender's internal workspace or other recipients!).
 */
CREATE OR REPLACE FUNCTION app.list_packet_inbox(
  p_caller_org_id UUID,
  p_caller_user_id UUID,
  p_caller_email TEXT,
  p_email_verified BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_items JSONB;
  v_allow_email_match BOOLEAN := false;
BEGIN
  IF p_caller_org_id IS DISTINCT FROM app.current_org_id() THEN
    RAISE EXCEPTION 'Org context mismatch on list_packet_inbox';
  END IF;

  IF COALESCE(p_email_verified, false) = true
     AND p_caller_user_id IS NOT NULL
     AND length(btrim(coalesce(p_caller_email, ''))) >= 3 THEN
    SELECT EXISTS (
      SELECT 1
        FROM app.users u
        JOIN app.org_memberships m ON m.user_id = u.id
       WHERE u.id = p_caller_user_id
         AND m.org_id = p_caller_org_id
         AND u.active = true
         AND m.active = true
         AND lower(u.email) = lower(btrim(p_caller_email))
    ) INTO v_allow_email_match;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'recipient_id', r.id,
    'packet_id', p.id,
    'sender_org_name', p.org_name,
    'packet_type', p.packet_type,
    'title', p.title,
    'subject_id', p.subject_id,
    'parcel_record_id', p.parcel_record_id,
    'current_version', p.approved_version,
    'packet_status', CASE WHEN p.status = 'recalled' THEN 'recalled' ELSE 'sent' END,
    'recipient_name', r.recipient_name,
    'recipient_role', r.recipient_role,
    'recipient_status', r.status,
    'nda_required', r.nda_required,
    'nda_accepted_at', r.nda_accepted_at,
    'confirmed_version', r.confirmed_version,
    'relied_version', r.relied_version,
    'reliance_superseded', (r.relied_version IS NOT NULL AND p.approved_version > r.relied_version),
    'purpose_text', pv.purpose_text,
    'as_of_date', pv.as_of_date,
    'merkle_root', pv.merkle_root,
    'envelope_digest', pv.envelope_digest,
    'label_summary', pv.label_summary_json,
    'expires_at', r.expires_at,
    'received_at', r.created_at
  ) ORDER BY r.created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM app.packet_recipients r
    JOIN app.packets p ON p.id = r.packet_id
    LEFT JOIN app.packet_versions pv ON pv.packet_id = p.id AND pv.version = p.approved_version
   WHERE r.status <> 'revoked'
     AND p.archived_at IS NULL
     AND p.approved_version >= 1
     AND (
       r.recipient_org_id = p_caller_org_id
       OR (v_allow_email_match AND lower(r.recipient_email) = lower(btrim(p_caller_email)))
     );

  RETURN v_items;
END;
$$;
REVOKE ALL ON FUNCTION app.list_packet_inbox(UUID, UUID, TEXT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_packet_inbox(UUID, UUID, TEXT, BOOLEAN) TO platform_app_rw;

/**
 * Claims packets sent to a verified signed-in user's email into their active FactLot firm Inbox (D8).
 */
CREATE OR REPLACE FUNCTION app.claim_packets_by_verified_email(
  p_caller_org_id UUID,
  p_caller_user_id UUID,
  p_verified_email TEXT,
  p_email_verified BOOLEAN
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cnt INT := 0;
  v_member_ok BOOLEAN := false;
BEGIN
  IF p_caller_org_id IS DISTINCT FROM app.current_org_id() THEN
    RAISE EXCEPTION 'Org context mismatch on claim_packets_by_verified_email';
  END IF;
  IF COALESCE(p_email_verified, false) <> true
     OR p_caller_user_id IS NULL
     OR length(btrim(coalesce(p_verified_email, ''))) < 3 THEN
    RETURN 0;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM app.users u
      JOIN app.org_memberships m ON m.user_id = u.id
     WHERE u.id = p_caller_user_id
       AND m.org_id = p_caller_org_id
       AND u.active = true
       AND m.active = true
       AND lower(u.email) = lower(btrim(p_verified_email))
  ) INTO v_member_ok;

  IF NOT v_member_ok THEN
    RETURN 0;
  END IF;

  UPDATE app.packet_recipients
     SET recipient_org_id = p_caller_org_id,
         email_verified_at = COALESCE(email_verified_at, now()),
         claimed_at = COALESCE(claimed_at, now()),
         updated_at = now()
   WHERE lower(recipient_email) = lower(btrim(p_verified_email))
     AND recipient_org_id IS NULL
     AND status <> 'revoked';
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt;
END;
$$;
REVOKE ALL ON FUNCTION app.claim_packets_by_verified_email(UUID, UUID, TEXT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_packets_by_verified_email(UUID, UUID, TEXT, BOOLEAN) TO platform_app_rw;

GRANT SELECT, INSERT, UPDATE ON app.broker_comparables, app.packets, app.packet_recipients TO platform_app_rw;
GRANT SELECT, INSERT ON app.packet_versions, app.packet_events TO platform_app_rw;
