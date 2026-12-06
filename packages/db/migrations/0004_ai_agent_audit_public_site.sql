-- 0004: AI Agent Draft Approval Queue, Tasks, Immutable Audit Log,
-- and Physically Isolated `public_site` Views & Lead Intake (solves W-4).

CREATE TABLE app.tasks (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  entity_kind        TEXT CHECK (entity_kind IS NULL OR entity_kind IN ('deal', 'property', 'lease', 'listing', 'tax_file', 'lead')),
  entity_id          UUID,
  title              TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  due_on             DATE,
  assignee_user_id   UUID REFERENCES app.users(id) ON DELETE RESTRICT,
  completed_at       TIMESTAMPTZ,
  created_by         UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_tasks_org_due ON app.tasks (org_id, due_on) WHERE completed_at IS NULL;
CREATE INDEX ix_tasks_assignee ON app.tasks (assignee_user_id);
ALTER TABLE app.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY tasks_isolation ON app.tasks FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- AI Agent Draft Queue (Draft-First Autonomy: AI inserts pending; human approves)
CREATE TABLE app.agent_drafts (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  requested_by_user_id UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  draft_kind           TEXT NOT NULL CHECK (draft_kind IN (
    'new_deal', 'next_action', 'followup_email', 'listing_kit',
    'tax_packet', 'estoppel_package', 'rent_roll_package', 'lease_abstract', 'task'
  )),
  title                TEXT NOT NULL,
  payload_json         JSONB NOT NULL,
  flags_json           JSONB NOT NULL DEFAULT '[]'::jsonb,
  guard_issues_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
  citations_json       JSONB NOT NULL DEFAULT '[]'::jsonb,
  status               TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'applied', 'rejected', 'expired')),
  flags_acknowledged   BOOLEAN NOT NULL DEFAULT false,
  decided_by_user_id   UUID REFERENCES app.users(id) ON DELETE RESTRICT,
  decided_at           TIMESTAMPTZ,
  applied_resource_id  UUID,
  expires_at           TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '7 days'),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_agent_drafts_org_status ON app.agent_drafts (org_id, status, created_at DESC);
CREATE INDEX ix_agent_drafts_user ON app.agent_drafts (requested_by_user_id);
ALTER TABLE app.agent_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_drafts_isolation ON app.agent_drafts FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

CREATE TABLE app.agent_runs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  user_id         UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  role            TEXT NOT NULL,
  model           TEXT NOT NULL,
  prompt_summary  TEXT NOT NULL,
  tool_calls_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  latency_ms      INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'ok',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_agent_runs_org ON app.agent_runs (org_id, created_at DESC);
ALTER TABLE app.agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_runs_isolation ON app.agent_runs FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Immutable Append-Only Activity & Audit Log (hash-chained per CONTRACTS.md)
CREATE TABLE app.activity_log (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  actor_type     TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'system', 'webhook')),
  actor_user_id  UUID REFERENCES app.users(id) ON DELETE RESTRICT,
  entity_kind    TEXT NOT NULL,
  entity_id      UUID,
  action         TEXT NOT NULL,
  before_json    JSONB,
  after_json     JSONB,
  event_digest   TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_activity_log_org ON app.activity_log (org_id, created_at DESC);
CREATE INDEX ix_activity_log_entity ON app.activity_log (org_id, entity_kind, entity_id);
ALTER TABLE app.activity_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.activity_log FORCE ROW LEVEL SECURITY;
CREATE POLICY activity_log_isolation ON app.activity_log FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

CREATE OR REPLACE FUNCTION app.forbid_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only and immutable', TG_TABLE_NAME;
END $$;

CREATE TRIGGER trg_activity_log_immutable
  BEFORE UPDATE OR DELETE ON app.activity_log
  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- ============================================================================
-- PHYSICALLY ISOLATED PUBLIC SITE VIEWS (Solves W-4 Trust Boundary)
-- `platform_site_ro` can ONLY read these views and call `public_site.submit_lead`.
-- It has ZERO privileges on app.deals, app.documents, app.leases, app.contacts, etc.
-- ============================================================================

CREATE OR REPLACE VIEW public_site.active_domains AS
  SELECT
    d.hostname,
    d.is_primary,
    o.id AS org_id,
    o.slug AS org_slug,
    o.name AS org_name,
    o.kind AS org_kind,
    o.primary_market,
    o.state_code,
    o.site_theme,
    o.brand_config,
    o.trec_broker_license,
    o.trec_iabs_url,
    o.trec_cpn_url
  FROM app.tenant_domains d
  JOIN app.organizations o ON o.id = d.org_id
  WHERE d.verification_status = 'active' AND o.active = true;

CREATE OR REPLACE VIEW public_site.published_listings AS
  SELECT
    l.id,
    l.org_id,
    l.slug,
    l.listing_type,
    l.headline,
    l.summary,
    l.asking_price_cents,
    l.asking_rent_psf_cents,
    l.nnn_psf_cents,
    l.available_sf,
    l.photos_json,
    l.facts_proof_json,
    l.published_at,
    p.parcel_record_id,
    p.building_record_id,
    p.name AS property_name,
    p.address_line,
    p.city,
    p.state_code,
    p.postal_code,
    p.submarket,
    p.asset_class,
    p.building_sf,
    p.land_sf,
    p.year_built,
    p.lat,
    p.lng,
    u.display_name AS broker_name,
    m.title AS broker_title,
    m.license_number AS broker_license,
    m.public_slug AS broker_slug
  FROM app.listings l
  JOIN app.properties p ON p.id = l.property_id AND p.archived_at IS NULL
  JOIN app.organizations o ON o.id = l.org_id AND o.active = true
  JOIN app.users u ON u.id = l.lead_broker_user_id
  LEFT JOIN app.org_memberships m ON m.org_id = l.org_id AND m.user_id = l.lead_broker_user_id AND m.active = true
  WHERE l.status = 'published';

CREATE OR REPLACE VIEW public_site.published_team AS
  SELECT
    m.org_id,
    u.display_name,
    m.role,
    m.title,
    m.license_number,
    m.license_type,
    m.public_slug,
    m.public_bio,
    m.public_photo_key
  FROM app.org_memberships m
  JOIN app.users u ON u.id = m.user_id AND u.active = true
  JOIN app.organizations o ON o.id = m.org_id AND o.active = true
  WHERE m.active = true AND m.show_on_site = true;

-- Safe SECURITY DEFINER public lead intake (only writes to app.leads for an active org)
CREATE OR REPLACE FUNCTION public_site.submit_lead(
  p_org_id UUID,
  p_listing_id UUID,
  p_source TEXT,
  p_name TEXT,
  p_email TEXT,
  p_phone TEXT,
  p_company TEXT,
  p_message TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id UUID;
  v_org_ok BOOLEAN;
BEGIN
  SELECT active INTO v_org_ok FROM app.organizations WHERE id = p_org_id;
  IF NOT coalesce(v_org_ok, false) THEN
    RAISE EXCEPTION 'Organization not found or inactive';
  END IF;
  IF length(btrim(coalesce(p_name, ''))) < 1 OR length(p_name) > 160 THEN
    RAISE EXCEPTION 'Invalid inquirer name';
  END IF;
  INSERT INTO app.leads (org_id, listing_id, source, inquirer_name, inquirer_email, inquirer_phone, company_name, message)
  VALUES (
    p_org_id,
    p_listing_id,
    CASE WHEN p_source IN ('website', 'qr_sign') THEN p_source ELSE 'website' END,
    btrim(p_name),
    nullif(lower(btrim(coalesce(p_email, ''))), ''),
    nullif(btrim(coalesce(p_phone, '')), ''),
    nullif(btrim(coalesce(p_company, '')), ''),
    left(btrim(coalesce(p_message, '')), 2000)
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Strict least-privilege grants
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
REVOKE ALL ON SCHEMA public_site FROM PUBLIC;

GRANT USAGE ON SCHEMA app TO platform_app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO platform_app_rw;
GRANT EXECUTE ON FUNCTION app.current_org_id(), app.valid_record_id(TEXT) TO platform_app_rw;
REVOKE UPDATE, DELETE ON app.activity_log FROM platform_app_rw;

-- Allow view-owner SELECT for public_site views (platform_site_ro still has ZERO direct grants on app.*)
CREATE POLICY orgs_view_owner_read ON app.organizations FOR SELECT TO postgres USING (true);
CREATE POLICY domains_view_owner_read ON app.tenant_domains FOR SELECT TO postgres USING (true);
CREATE POLICY memberships_view_owner_read ON app.org_memberships FOR SELECT TO postgres USING (true);
CREATE POLICY properties_view_owner_read ON app.properties FOR SELECT TO postgres USING (true);
CREATE POLICY listings_view_owner_read ON app.listings FOR SELECT TO postgres USING (true);

GRANT USAGE ON SCHEMA public_site TO platform_site_ro;
GRANT SELECT ON public_site.active_domains, public_site.published_listings, public_site.published_team TO platform_site_ro;
REVOKE ALL ON FUNCTION public_site.submit_lead(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_site.submit_lead(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO platform_site_ro;
