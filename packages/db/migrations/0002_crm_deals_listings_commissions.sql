-- 0002: Multi-tenant Properties (anchored to cre_record par_* IDs), Spaces,
-- CRM Parties/Contacts, Deals, Tenant-Rep Shortlists/Proposals, Listings,
-- Marketing Kits, Leads, Documents/E-Sign, and Commission Plans/Controls (0058).

CREATE TABLE app.properties (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  parcel_record_id     TEXT CHECK (parcel_record_id IS NULL OR parcel_record_id ~ '^par_[0-9A-HJKMNP-TV-Z]{13}$'),
  building_record_id   TEXT UNIQUE CHECK (building_record_id IS NULL OR building_record_id ~ '^bld_[0-9A-HJKMNP-TV-Z]{13}$'),
  state_fips           TEXT NOT NULL DEFAULT '48' CHECK (state_fips ~ '^[0-9]{2}$'),
  county_fips          TEXT CHECK (county_fips IS NULL OR county_fips ~ '^[0-9]{3}$'),
  apn                  TEXT,
  name                 TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  address_line         TEXT NOT NULL,
  city                 TEXT NOT NULL DEFAULT 'Houston',
  state_code           TEXT NOT NULL DEFAULT 'TX',
  postal_code          TEXT,
  submarket            TEXT,
  asset_class          TEXT NOT NULL CHECK (asset_class IN (
    'industrial', 'retail', 'office', 'multifamily', 'medical_office',
    'flex', 'mixed_use', 'land', 'hotel', 'self_storage', 'special_purpose', 'commercial'
  )),
  building_sf          INTEGER CHECK (building_sf IS NULL OR building_sf >= 0),
  land_sf              INTEGER CHECK (land_sf IS NULL OR land_sf >= 0),
  year_built           SMALLINT CHECK (year_built IS NULL OR year_built BETWEEN 1800 AND 2100),
  lat                  DOUBLE PRECISION,
  lng                  DOUBLE PRECISION,
  ownership_mode       TEXT NOT NULL DEFAULT 'tracked' CHECK (ownership_mode IN ('owned', 'managed', 'listed', 'tracked')),
  created_by           UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_properties_org ON app.properties (org_id) WHERE archived_at IS NULL;
CREATE INDEX ix_properties_org_parcel ON app.properties (org_id, parcel_record_id) WHERE parcel_record_id IS NOT NULL;
CREATE INDEX ix_properties_created_by ON app.properties (created_by);
ALTER TABLE app.properties ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.properties FORCE ROW LEVEL SECURITY;
CREATE POLICY properties_isolation ON app.properties FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

CREATE TABLE app.spaces (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  property_id        UUID NOT NULL REFERENCES app.properties(id) ON DELETE RESTRICT,
  space_record_id    TEXT UNIQUE CHECK (space_record_id IS NULL OR space_record_id ~ '^spc_[0-9A-HJKMNP-TV-Z]{13}$'),
  suite_label        TEXT NOT NULL,
  floor_label        TEXT,
  rentable_sf        INTEGER CHECK (rentable_sf IS NULL OR rentable_sf >= 0),
  status             TEXT NOT NULL DEFAULT 'vacant' CHECK (status IN ('vacant', 'occupied', 'available_soon', 'owner_occupied', 'under_construction')),
  asking_rent_cents  BIGINT CHECK (asking_rent_cents IS NULL OR asking_rent_cents >= 0),
  asking_rent_unit   TEXT CHECK (asking_rent_unit IS NULL OR asking_rent_unit IN ('psf_yr', 'psf_mo', 'monthly_total', 'nnn_psf_yr')),
  archived_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_spaces_org_prop ON app.spaces (org_id, property_id);
CREATE INDEX ix_spaces_property ON app.spaces (property_id);
ALTER TABLE app.spaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.spaces FORCE ROW LEVEL SECURITY;
CREATE POLICY spaces_isolation ON app.spaces FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Companies / Legal Entities
CREATE TABLE app.parties (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  entity_record_id  TEXT CHECK (entity_record_id IS NULL OR entity_record_id ~ '^ent_[0-9A-HJKMNP-TV-Z]{13}$'),
  name              TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 220),
  kind              TEXT NOT NULL DEFAULT 'company' CHECK (kind IN ('owner', 'tenant', 'buyer', 'seller', 'lender', 'brokerage', 'vendor', 'law_firm', 'company')),
  website           TEXT,
  notes             TEXT,
  created_by        UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_parties_org ON app.parties (org_id) WHERE archived_at IS NULL;
CREATE INDEX ix_parties_created_by ON app.parties (created_by);
ALTER TABLE app.parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.parties FORCE ROW LEVEL SECURITY;
CREATE POLICY parties_isolation ON app.parties FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- People / Contacts
CREATE TABLE app.contacts (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  party_id       UUID REFERENCES app.parties(id) ON DELETE RESTRICT,
  full_name      TEXT NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 180),
  email          TEXT,
  phone          TEXT,
  title          TEXT,
  tags           TEXT[] NOT NULL DEFAULT '{}',
  created_by     UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_contacts_org ON app.contacts (org_id) WHERE archived_at IS NULL;
CREATE INDEX ix_contacts_party ON app.contacts (party_id);
CREATE INDEX ix_contacts_created_by ON app.contacts (created_by);
ALTER TABLE app.contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.contacts FORCE ROW LEVEL SECURITY;
CREATE POLICY contacts_isolation ON app.contacts FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Documents (GCS tenant media bucket; SHA-256 integrity; sensitive flag)
CREATE TABLE app.documents (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  document_record_id  TEXT UNIQUE CHECK (document_record_id IS NULL OR document_record_id ~ '^doc_[0-9A-HJKMNP-TV-Z]{13}$'),
  property_id         UUID REFERENCES app.properties(id) ON DELETE RESTRICT,
  doc_kind            TEXT NOT NULL CHECK (doc_kind IN (
    'lease', 'amendment', 'listing_agreement', 'loi', 'psa', 'estoppel',
    'rent_roll', 'operating_statement', 'cam_statement', 'tax_notice',
    'om', 'flyer', 'closing_checklist', 'other'
  )),
  title               TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  gcs_object_key      TEXT NOT NULL,
  mime_type           TEXT NOT NULL DEFAULT 'application/pdf',
  byte_size           BIGINT NOT NULL CHECK (byte_size >= 0),
  sha256              TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  sensitive           BOOLEAN NOT NULL DEFAULT false,
  esign_provider      TEXT CHECK (esign_provider IS NULL OR esign_provider IN ('signwell', 'docusign', 'factlot_exchange')),
  esign_envelope_id   TEXT,
  esign_status        TEXT CHECK (esign_status IS NULL OR esign_status IN ('draft', 'sent', 'viewed', 'signed', 'declined', 'voided')),
  uploaded_by         UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_documents_org ON app.documents (org_id) WHERE archived_at IS NULL;
CREATE INDEX ix_documents_property ON app.documents (property_id);
CREATE INDEX ix_documents_uploaded_by ON app.documents (uploaded_by);
ALTER TABLE app.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.documents FORCE ROW LEVEL SECURITY;
CREATE POLICY documents_isolation ON app.documents FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Deals (Sale & Lease Pipeline + TREC Intermediary Appointments from 0058)
CREATE TABLE app.deals (
  id                            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                        UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  property_id                   UUID REFERENCES app.properties(id) ON DELETE RESTRICT,
  space_id                      UUID REFERENCES app.spaces(id) ON DELETE RESTRICT,
  title                         TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 220),
  deal_type                     TEXT NOT NULL CHECK (deal_type IN ('lease_landlord', 'lease_tenant', 'sale_seller', 'sale_buyer', 'intermediary')),
  stage                         TEXT NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead', 'prospect', 'active', 'under_contract', 'closed', 'dead')),
  lead_user_id                  UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  supervising_broker_user_id    UUID REFERENCES app.users(id) ON DELETE RESTRICT,
  appointed_owner_side_user_id  UUID REFERENCES app.users(id) ON DELETE RESTRICT,
  appointed_other_side_user_id  UUID REFERENCES app.users(id) ON DELETE RESTRICT,
  intermediary_consent_on       DATE,
  appointments_notice_on        DATE,
  consideration_cents           BIGINT CHECK (consideration_cents IS NULL OR consideration_cents >= 0),
  commission_amount_cents       BIGINT CHECK (commission_amount_cents IS NULL OR commission_amount_cents >= 0),
  commission_variance_note      TEXT,
  target_close_on               DATE,
  closed_on                     DATE,
  next_action                   TEXT,
  next_action_due_on            DATE,
  created_by                    UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at                   TIMESTAMPTZ,
  created_at                    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_deals_org_stage ON app.deals (org_id, stage) WHERE archived_at IS NULL;
CREATE INDEX ix_deals_property ON app.deals (property_id);
CREATE INDEX ix_deals_space ON app.deals (space_id);
CREATE INDEX ix_deals_lead_user ON app.deals (lead_user_id);
CREATE INDEX ix_deals_supervising ON app.deals (supervising_broker_user_id);
CREATE INDEX ix_deals_created_by ON app.deals (created_by);
ALTER TABLE app.deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.deals FORCE ROW LEVEL SECURITY;
CREATE POLICY deals_isolation ON app.deals FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Tenant-Rep Shortlist Candidates & Proposals
CREATE TABLE app.deal_candidates (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  deal_id              UUID NOT NULL REFERENCES app.deals(id) ON DELETE CASCADE,
  property_id          UUID REFERENCES app.properties(id) ON DELETE RESTRICT,
  parcel_record_id     TEXT CHECK (parcel_record_id IS NULL OR parcel_record_id ~ '^par_[0-9A-HJKMNP-TV-Z]{13}$'),
  label                TEXT NOT NULL,
  sf                   INTEGER CHECK (sf IS NULL OR sf >= 0),
  asking_psf_cents     BIGINT CHECK (asking_psf_cents IS NULL OR asking_psf_cents >= 0),
  nnn_psf_cents        BIGINT CHECK (nnn_psf_cents IS NULL OR nnn_psf_cents >= 0),
  ti_psf_cents         BIGINT CHECK (ti_psf_cents IS NULL OR ti_psf_cents >= 0),
  free_rent_months     SMALLINT CHECK (free_rent_months IS NULL OR free_rent_months >= 0),
  term_months          SMALLINT CHECK (term_months IS NULL OR term_months > 0),
  status               TEXT NOT NULL DEFAULT 'shortlisted' CHECK (status IN ('shortlisted', 'toured', 'proposal', 'selected', 'rejected')),
  tour_notes           TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_deal_candidates_org_deal ON app.deal_candidates (org_id, deal_id);
CREATE INDEX ix_deal_candidates_property ON app.deal_candidates (property_id);
ALTER TABLE app.deal_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.deal_candidates FORCE ROW LEVEL SECURITY;
CREATE POLICY deal_candidates_isolation ON app.deal_candidates FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Commission Plans & Fee Controls (from migration 0058; immutable plans, partial payments)
CREATE TABLE app.commission_plans (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  user_id             UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  agent_pct_bps       INTEGER NOT NULL CHECK (agent_pct_bps BETWEEN 0 AND 10000),
  cap_cents           BIGINT CHECK (cap_cents IS NULL OR cap_cents > 0),
  after_cap_pct_bps   INTEGER CHECK (after_cap_pct_bps IS NULL OR after_cap_pct_bps BETWEEN 0 AND 10000),
  effective_from      DATE NOT NULL,
  ended_at            TIMESTAMPTZ,
  end_reason          TEXT,
  note                TEXT,
  created_by          UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((cap_cents IS NULL) = (after_cap_pct_bps IS NULL)),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);

CREATE INDEX ix_commission_plans_org_user ON app.commission_plans (org_id, user_id, effective_from);
CREATE INDEX ix_commission_plans_user ON app.commission_plans (user_id);
ALTER TABLE app.commission_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.commission_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY commission_plans_isolation ON app.commission_plans FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Fee lines (ON DELETE CASCADE on deal_id fixes Audit High #4 retention purge FK blocker)
CREATE TABLE app.deal_fee_lines (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  deal_id               UUID NOT NULL REFERENCES app.deals(id) ON DELETE CASCADE,
  line_kind             TEXT NOT NULL CHECK (line_kind IN ('installment', 'house_share', 'agent_share', 'coop_share')),
  payee_user_id         UUID REFERENCES app.users(id) ON DELETE RESTRICT,
  payee_label           TEXT,
  amount_cents          BIGINT NOT NULL CHECK (amount_cents > 0),
  due_on                DATE,
  from_plan             BOOLEAN NOT NULL DEFAULT false,
  paid_at               TIMESTAMPTZ,
  paid_override_reason  TEXT,
  created_by            UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_deal_fee_lines_org_deal ON app.deal_fee_lines (org_id, deal_id);
CREATE INDEX ix_deal_fee_lines_payee ON app.deal_fee_lines (payee_user_id);
ALTER TABLE app.deal_fee_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.deal_fee_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY deal_fee_lines_isolation ON app.deal_fee_lines FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

CREATE TABLE app.fee_payments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  line_id         UUID NOT NULL REFERENCES app.deal_fee_lines(id) ON DELETE CASCADE,
  deal_id         UUID NOT NULL REFERENCES app.deals(id) ON DELETE CASCADE,
  paid_on         DATE NOT NULL,
  amount_cents    BIGINT NOT NULL CHECK (amount_cents > 0),
  reference       TEXT,
  note            TEXT,
  voided_at       TIMESTAMPTZ,
  void_reason     TEXT,
  created_by      UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((voided_at IS NULL) = (void_reason IS NULL))
);

CREATE INDEX ix_fee_payments_org_deal ON app.fee_payments (org_id, deal_id);
CREATE INDEX ix_fee_payments_line ON app.fee_payments (line_id);
ALTER TABLE app.fee_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.fee_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY fee_payments_isolation ON app.fee_payments FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Public Listings (feeds Custom-Domain Brokerage Sites via public_site views)
CREATE TABLE app.listings (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                    UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  property_id               UUID NOT NULL REFERENCES app.properties(id) ON DELETE RESTRICT,
  space_id                  UUID REFERENCES app.spaces(id) ON DELETE RESTRICT,
  slug                      TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,100}$'),
  listing_type              TEXT NOT NULL CHECK (listing_type IN ('for_lease', 'for_sale', 'for_sale_or_lease', 'sublease')),
  status                    TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'published', 'under_contract', 'leased_or_sold', 'archived')),
  headline                  TEXT NOT NULL CHECK (length(btrim(headline)) BETWEEN 1 AND 200),
  summary                   TEXT,
  asking_price_cents        BIGINT CHECK (asking_price_cents IS NULL OR asking_price_cents >= 0),
  asking_rent_psf_cents     BIGINT CHECK (asking_rent_psf_cents IS NULL OR asking_rent_psf_cents >= 0),
  nnn_psf_cents             BIGINT CHECK (nnn_psf_cents IS NULL OR nnn_psf_cents >= 0),
  available_sf              INTEGER CHECK (available_sf IS NULL OR available_sf >= 0),
  lead_broker_user_id       UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  agreement_document_id     UUID REFERENCES app.documents(id) ON DELETE RESTRICT,
  agreement_starts_on       DATE,
  agreement_expires_on      DATE,
  publish_override_reason   TEXT,
  photos_json               JSONB NOT NULL DEFAULT '[]'::jsonb,
  facts_proof_json          JSONB NOT NULL DEFAULT '[]'::jsonb,
  published_at              TIMESTAMPTZ,
  created_by                UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, slug)
);

CREATE INDEX ix_listings_org_status ON app.listings (org_id, status);
CREATE INDEX ix_listings_property ON app.listings (property_id);
CREATE INDEX ix_listings_broker ON app.listings (lead_broker_user_id);
CREATE INDEX ix_listings_published ON app.listings (org_id, published_at DESC) WHERE status = 'published';
ALTER TABLE app.listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.listings FORCE ROW LEVEL SECURITY;
CREATE POLICY listings_isolation ON app.listings FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Listing Marketing Kits (OM / Flyer / Email / Web backed by live cre_record + public data)
CREATE TABLE app.listing_kits (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  listing_id         UUID NOT NULL REFERENCES app.listings(id) ON DELETE CASCADE,
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'stale', 'archived')),
  public_facts_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
  copy_json          JSONB NOT NULL DEFAULT '{}'::jsonb,
  approved_by        UUID REFERENCES app.users(id) ON DELETE RESTRICT,
  approved_at        TIMESTAMPTZ,
  created_by         UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_listing_kits_org_listing ON app.listing_kits (org_id, listing_id);
ALTER TABLE app.listing_kits ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.listing_kits FORCE ROW LEVEL SECURITY;
CREATE POLICY listing_kits_isolation ON app.listing_kits FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Website & Inbound Leads
CREATE TABLE app.leads (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  listing_id        UUID REFERENCES app.listings(id) ON DELETE SET NULL,
  source            TEXT NOT NULL DEFAULT 'website' CHECK (source IN ('website', 'qr_sign', 'manual', 'referral', 'ai_agent')),
  status            TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'qualified', 'converted', 'archived')),
  inquirer_name     TEXT NOT NULL,
  inquirer_email    TEXT,
  inquirer_phone    TEXT,
  company_name      TEXT,
  message           TEXT,
  assigned_user_id  UUID REFERENCES app.users(id) ON DELETE RESTRICT,
  converted_deal_id UUID REFERENCES app.deals(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_leads_org_status ON app.leads (org_id, status, created_at DESC);
CREATE INDEX ix_leads_listing ON app.leads (listing_id);
CREATE INDEX ix_leads_assigned ON app.leads (assigned_user_id);
ALTER TABLE app.leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.leads FORCE ROW LEVEL SECURITY;
CREATE POLICY leads_isolation ON app.leads FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));
