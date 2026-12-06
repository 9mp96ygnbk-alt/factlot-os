-- 0005: Complete Multi-Tenant Workspace Persistence, Cloud Storage Media Assets,
-- Agent Invites, Owner-Broker Mandates, Self-Serve Onboarding & Public Site Functions.

-- 1. Tenant-isolated structured workspace state (Broker OS / CMS / Owner OS)
CREATE TABLE app.workspace_state (
  org_id      UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  kind        TEXT NOT NULL CHECK (kind IN ('broker', 'owner')),
  state       JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, kind)
);

ALTER TABLE app.workspace_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.workspace_state FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_state_isolation ON app.workspace_state
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));

-- 2. Cloud Storage Media Assets (property photos, agent headshots, Offering Memorandum PDFs)
CREATE TABLE app.media_assets (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  gcs_key       TEXT NOT NULL UNIQUE,
  filename      TEXT NOT NULL CHECK (length(btrim(filename)) BETWEEN 1 AND 260),
  content_type  TEXT NOT NULL CHECK (length(btrim(content_type)) BETWEEN 3 AND 120),
  size_bytes    BIGINT NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 26214400),
  is_public     BOOLEAN NOT NULL DEFAULT true,
  uploaded_by   UUID REFERENCES app.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_media_assets_org ON app.media_assets (org_id, created_at DESC);
ALTER TABLE app.media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.media_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY media_assets_isolation ON app.media_assets
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));

-- 3. Brokerage Agent & Team Invites
CREATE TABLE app.agent_invites (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  email           TEXT NOT NULL CHECK (email = lower(email)),
  display_name    TEXT,
  role            TEXT NOT NULL DEFAULT 'agent' CHECK (role IN ('broker', 'agent', 'assistant', 'owner', 'pm')),
  title           TEXT,
  license_number  TEXT,
  invite_code     TEXT NOT NULL UNIQUE CHECK (length(invite_code) >= 8),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at     TIMESTAMPTZ
);

CREATE INDEX ix_agent_invites_org ON app.agent_invites (org_id, created_at DESC);
ALTER TABLE app.agent_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_invites FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_invites_isolation ON app.agent_invites
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));

-- 4. Owner -> Broker Mandate Handoffs (visible to both Owner org and Target Broker org)
CREATE TABLE app.owner_mandates (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  broker_org_id     UUID REFERENCES app.organizations(id) ON DELETE SET NULL,
  property_id       TEXT NOT NULL,
  property_name     TEXT NOT NULL,
  record_id         TEXT,
  mandate_type      TEXT NOT NULL DEFAULT 'leasing_exclusive',
  target_brokerage  TEXT NOT NULL,
  notes             TEXT,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'accepted', 'completed', 'cancelled')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_owner_mandates_org ON app.owner_mandates (org_id, created_at DESC);
CREATE INDEX ix_owner_mandates_broker ON app.owner_mandates (broker_org_id, created_at DESC);
ALTER TABLE app.owner_mandates ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.owner_mandates FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_mandates_isolation ON app.owner_mandates
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()));

-- Explicit table-owner (Cloud SQL postgres) policies so migrations & SECURITY DEFINER
-- onboarding/public_site functions work under FORCE ROW LEVEL SECURITY (Cloud SQL postgres lacks BYPASSRLS).
-- platform_app_rw remains 100% locked to app.current_org_id(); platform_site_ro retains zero direct app.* grants.
CREATE POLICY orgs_owner_manage ON app.organizations FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE POLICY domains_owner_manage ON app.tenant_domains FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE POLICY memberships_owner_manage ON app.org_memberships FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE POLICY leads_owner_manage ON app.leads FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE POLICY workspace_state_owner_manage ON app.workspace_state FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE POLICY media_assets_owner_manage ON app.media_assets FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE POLICY agent_invites_owner_manage ON app.agent_invites FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE POLICY owner_mandates_owner_manage ON app.owner_mandates FOR ALL TO postgres USING (true) WITH CHECK (true);

-- 5. SECURITY DEFINER Auth, Onboarding & Cross-Org Helper Functions (owned by postgres)

CREATE OR REPLACE FUNCTION app.list_user_orgs(p_firebase_uid TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user RECORD;
  v_orgs JSONB;
BEGIN
  SELECT id, firebase_uid, email, display_name, phone
    INTO v_user
    FROM app.users
   WHERE firebase_uid = p_firebase_uid AND active = true
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('user', NULL, 'orgs', '[]'::jsonb);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'org_id', o.id,
    'slug', o.slug,
    'name', o.name,
    'kind', o.kind,
    'role', m.role,
    'title', m.title,
    'license_number', m.license_number,
    'trec_broker_license', o.trec_broker_license,
    'site_theme', o.site_theme,
    'custom_domain', (
      SELECT d.hostname FROM app.tenant_domains d
       WHERE d.org_id = o.id
       ORDER BY d.is_primary DESC, d.created_at ASC
       LIMIT 1
    ),
    'domain_status', (
      SELECT d.verification_status FROM app.tenant_domains d
       WHERE d.org_id = o.id
       ORDER BY d.is_primary DESC, d.created_at ASC
       LIMIT 1
    )
  ) ORDER BY m.created_at ASC), '[]'::jsonb)
    INTO v_orgs
    FROM app.org_memberships m
    JOIN app.organizations o ON o.id = m.org_id AND o.active = true
   WHERE m.user_id = v_user.id AND m.active = true;

  RETURN jsonb_build_object(
    'user', jsonb_build_object(
      'id', v_user.id,
      'firebase_uid', v_user.firebase_uid,
      'email', v_user.email,
      'display_name', v_user.display_name
    ),
    'orgs', v_orgs
  );
END $$;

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

  -- Path A: Joining an existing organization via Invite Code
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

  -- Path B: Creating a brand-new Brokerage or Commercial Owner Organization
  v_org_name := btrim(coalesce(p_org_name, ''));
  IF length(v_org_name) < 2 THEN
    RAISE EXCEPTION 'Organization name is required';
  END IF;

  v_org_kind := CASE
    WHEN p_org_kind IN ('brokerage', 'owner_operator', 'property_manager', 'investor_fund') THEN p_org_kind
    ELSE 'brokerage'
  END;
  v_role := CASE WHEN v_org_kind = 'brokerage' THEN 'broker' ELSE 'owner' END;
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
    CASE WHEN v_role = 'broker' THEN 'Managing Principal' ELSE 'Managing Director' END,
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

CREATE OR REPLACE FUNCTION app.get_public_media(p_media_id UUID)
RETURNS TABLE(gcs_key TEXT, filename TEXT, content_type TEXT, size_bytes BIGINT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.gcs_key, m.filename, m.content_type, m.size_bytes
    FROM app.media_assets m
   WHERE m.id = p_media_id AND m.is_public = true
   LIMIT 1;
$$;

-- 6. Public Custom-Domain Brokerage Website Resolution & Lead Capture (callable by platform_site_ro & platform_app_rw)

CREATE OR REPLACE FUNCTION public_site.get_workspace_site(p_domain TEXT, p_slug TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_org RECORD;
  v_state JSONB;
  v_domain TEXT;
  v_domain_status TEXT;
  v_clean_domain TEXT;
  v_clean_slug TEXT;
BEGIN
  v_clean_domain := lower(regexp_replace(btrim(coalesce(p_domain, '')), ':\d+$', ''));
  v_clean_slug := lower(btrim(coalesce(p_slug, '')));

  -- 1. Try explicit slug match first
  IF v_clean_slug <> '' THEN
    SELECT o.id, o.slug, o.name, o.trec_broker_license, o.site_theme, o.require_listing_agreement
      INTO v_org
      FROM app.organizations o
     WHERE o.slug = v_clean_slug AND o.active = true
     LIMIT 1;
  END IF;

  -- 2. Try custom domain Host match
  IF v_org.id IS NULL AND v_clean_domain <> '' THEN
    SELECT o.id, o.slug, o.name, o.trec_broker_license, o.site_theme, o.require_listing_agreement,
           d.hostname, d.verification_status
      INTO v_org
      FROM app.tenant_domains d
      JOIN app.organizations o ON o.id = d.org_id AND o.active = true
     WHERE d.hostname = v_clean_domain AND d.verification_status <> 'disabled'
     LIMIT 1;
  END IF;

  -- 3. Fallback to flagship Bayou Commercial Partners demo brokerage
  IF v_org.id IS NULL THEN
    SELECT o.id, o.slug, o.name, o.trec_broker_license, o.site_theme, o.require_listing_agreement
      INTO v_org
      FROM app.organizations o
     WHERE o.id = '00000000-0000-4000-8000-000000000001'::uuid
     LIMIT 1;
  END IF;

  IF v_org.id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT d.hostname, d.verification_status
    INTO v_domain, v_domain_status
    FROM app.tenant_domains d
   WHERE d.org_id = v_org.id
   ORDER BY d.is_primary DESC, d.created_at ASC
   LIMIT 1;

  SELECT w.state INTO v_state
    FROM app.workspace_state w
   WHERE w.org_id = v_org.id AND w.kind = 'broker'
   LIMIT 1;

  RETURN jsonb_build_object(
    'org_id', v_org.id,
    'slug', v_org.slug,
    'name', v_org.name,
    'trec_broker_license', v_org.trec_broker_license,
    'site_theme', v_org.site_theme,
    'require_listing_agreement', v_org.require_listing_agreement,
    'custom_domain', v_domain,
    'domain_status', v_domain_status,
    'workspace_state', v_state
  );
END $$;

CREATE OR REPLACE FUNCTION public_site.submit_workspace_inquiry(p_org_id UUID, p_inquiry JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_org_ok BOOLEAN;
  v_state JSONB;
  v_inquiries JSONB;
  v_activity JSONB;
  v_new_activity JSONB;
BEGIN
  SELECT active INTO v_org_ok FROM app.organizations WHERE id = p_org_id;
  IF NOT coalesce(v_org_ok, false) THEN
    RAISE EXCEPTION 'Organization not found or inactive';
  END IF;

  -- Also persist normalized row into app.leads
  INSERT INTO app.leads (org_id, source, inquirer_name, inquirer_email, inquirer_phone, company_name, message)
  VALUES (
    p_org_id,
    'website',
    left(coalesce(nullif(btrim(p_inquiry->>'name'), ''), 'Website Visitor'), 160),
    nullif(lower(btrim(coalesce(p_inquiry->>'email', ''))), ''),
    nullif(btrim(coalesce(p_inquiry->>'phone', '')), ''),
    nullif(btrim(coalesce(p_inquiry->>'company', '')), ''),
    left(btrim(coalesce(p_inquiry->>'message', '')), 2000)
  );

  -- Atomically prepend to workspace_state inquiries + activity if state exists
  SELECT state INTO v_state
    FROM app.workspace_state
   WHERE org_id = p_org_id AND kind = 'broker'
   FOR UPDATE;

  IF v_state IS NOT NULL THEN
    v_inquiries := jsonb_build_array(p_inquiry) || coalesce(v_state->'inquiries', '[]'::jsonb);
    v_new_activity := jsonb_build_object(
      'ts', 'Just now',
      'text', 'New website inquiry from ' || coalesce(p_inquiry->>'name', 'Visitor') || ' (' || coalesce(p_inquiry->>'interest', 'Inquiry') || ')'
    );
    v_activity := (jsonb_build_array(v_new_activity) || coalesce(v_state->'activity', '[]'::jsonb));

    UPDATE app.workspace_state
       SET state = jsonb_set(jsonb_set(v_state, '{inquiries}', v_inquiries), '{activity}', v_activity),
           updated_at = now()
     WHERE org_id = p_org_id AND kind = 'broker';
  END IF;

  RETURN p_inquiry;
END $$;

-- 7. Seed Flagship Demo Organizations (idempotent)
INSERT INTO app.organizations (id, slug, name, kind, primary_market, state_code, trec_broker_license, site_theme, require_listing_agreement)
VALUES
  ('00000000-0000-4000-8000-000000000001'::uuid, 'bayou-commercial', 'Bayou Commercial Partners', 'brokerage', 'houston-tx', 'TX', 'TX #9011842', 'portfolio', true),
  ('00000000-0000-4000-8000-000000000002'::uuid, 'gulf-coast-industrial', 'Gulf Coast Industrial Holdings', 'owner_operator', 'houston-tx', 'TX', NULL, 'portfolio', false)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tenant_domains (org_id, hostname, is_primary, verification_status, verified_at)
VALUES ('00000000-0000-4000-8000-000000000001'::uuid, 'bayoucommercial.com', true, 'active', now())
ON CONFLICT (hostname) DO NOTHING;

-- 8. Least-Privilege Grants
GRANT SELECT, INSERT, UPDATE, DELETE ON app.workspace_state, app.media_assets, app.agent_invites, app.owner_mandates TO platform_app_rw;
REVOKE ALL ON FUNCTION app.list_user_orgs(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.onboard_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.get_public_media(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_user_orgs(TEXT) TO platform_app_rw;
GRANT EXECUTE ON FUNCTION app.onboard_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO platform_app_rw;
GRANT EXECUTE ON FUNCTION app.get_public_media(UUID) TO platform_app_rw;

REVOKE ALL ON FUNCTION public_site.get_workspace_site(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public_site.submit_workspace_inquiry(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_site.get_workspace_site(TEXT, TEXT) TO platform_site_ro, platform_app_rw;
GRANT EXECUTE ON FUNCTION public_site.submit_workspace_inquiry(UUID, JSONB) TO platform_site_ro, platform_app_rw;
