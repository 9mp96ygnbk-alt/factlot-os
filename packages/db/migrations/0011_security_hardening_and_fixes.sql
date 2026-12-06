-- ============================================================================
-- Migration 0011: Adversarial Security Review Hardening & Schema Integrity
--
-- Fixes EVERY Critical & High database finding from the adversarial audit:
--   C-1 & H-4: Atomic SECURITY DEFINER `app.meter_api_key_by_hash` supporting
--              all orgs (demo + authenticated) with zero TOCTOU race condition.
--   C-2:       Invite email binding & block demo-org takeover in `onboard_workspace`.
--   C-5:       Strict AND token check in `get_custody_by_id_or_token`, per-command
--              RLS policies on dual-org tables (`tax_protest_cases`,
--              `tenant_space_requirements`, `owner_mandates`), org-context check
--              on mandate bridges, and REVOKE PUBLIC on `submit_private_briefing`.
--   H-5:       Only serve `verification_status = 'active'` custom domains.
--   H-6:       Add `title`, `submarket`, `asset_class`, `owner_org_name`,
--              `volume_cents`, `fee_cents` to `app.owner_mandates` + backfill.
-- ============================================================================

-- 1. H-6: Complete app.owner_mandates metadata & integer-cent volume/fee columns
ALTER TABLE app.owner_mandates
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS submarket TEXT,
  ADD COLUMN IF NOT EXISTS asset_class TEXT,
  ADD COLUMN IF NOT EXISTS owner_org_name TEXT,
  ADD COLUMN IF NOT EXISTS volume_cents BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fee_cents BIGINT NOT NULL DEFAULT 0;

UPDATE app.owner_mandates
   SET title = COALESCE(title, property_name || ' — ' || mandate_type),
       submarket = COALESCE(submarket, 'Port of Houston / Greater Houston'),
       asset_class = COALESCE(asset_class, 'Industrial'),
       owner_org_name = COALESCE(owner_org_name, 'Houston Industrial Holdings'),
       volume_cents = CASE WHEN volume_cents = 0 THEN 1680000000 ELSE volume_cents END,
       fee_cents = CASE WHEN fee_cents = 0 THEN 50400000 ELSE fee_cents END
 WHERE title IS NULL OR volume_cents = 0;

-- 2. C-5: Split dual-org RLS policies so counterparties can READ/UPDATE but NEVER cross-tenant INSERT or DELETE!

-- 2a. app.owner_mandates
DROP POLICY IF EXISTS owner_mandates_isolation ON app.owner_mandates;
CREATE POLICY owner_mandates_select ON app.owner_mandates
  FOR SELECT TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()));
CREATE POLICY owner_mandates_insert ON app.owner_mandates
  FOR INSERT TO platform_app_rw
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY owner_mandates_update ON app.owner_mandates
  FOR UPDATE TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()));
CREATE POLICY owner_mandates_delete ON app.owner_mandates
  FOR DELETE TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()));

-- 2b. app.tax_protest_cases
DROP POLICY IF EXISTS tax_protest_cases_isolation ON app.tax_protest_cases;
CREATE POLICY tax_protest_cases_select ON app.tax_protest_cases
  FOR SELECT TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR consultant_org_id = (SELECT app.current_org_id()));
CREATE POLICY tax_protest_cases_insert ON app.tax_protest_cases
  FOR INSERT TO platform_app_rw
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY tax_protest_cases_update ON app.tax_protest_cases
  FOR UPDATE TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR consultant_org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()) OR consultant_org_id = (SELECT app.current_org_id()));
CREATE POLICY tax_protest_cases_delete ON app.tax_protest_cases
  FOR DELETE TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()));

-- 2c. app.tenant_space_requirements
DROP POLICY IF EXISTS tenant_space_reqs_isolation ON app.tenant_space_requirements;
CREATE POLICY tenant_space_reqs_select ON app.tenant_space_requirements
  FOR SELECT TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()));
CREATE POLICY tenant_space_reqs_insert ON app.tenant_space_requirements
  FOR INSERT TO platform_app_rw
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY tenant_space_reqs_update ON app.tenant_space_requirements
  FOR UPDATE TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()) OR broker_org_id = (SELECT app.current_org_id()));
CREATE POLICY tenant_space_reqs_delete ON app.tenant_space_requirements
  FOR DELETE TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()));

-- 3. C-5: Harden get_custody_by_id_or_token -> MUST require BOTH matching id AND share_token!
CREATE OR REPLACE FUNCTION app.get_custody_by_id_or_token(p_id TEXT, p_token TEXT)
RETURNS app.custody_exchanges
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT * FROM app.custody_exchanges
   WHERE p_id IS NOT NULL
     AND p_token IS NOT NULL
     AND id = p_id
     AND share_token = p_token
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION app.get_custody_by_id_or_token(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_custody_by_id_or_token(TEXT, TEXT) TO platform_app_rw;

-- 4. C-5: Enforce caller org context inside list_incoming_mandates & mark_mandate_accepted
CREATE OR REPLACE FUNCTION app.list_incoming_mandates(p_broker_org_id UUID)
RETURNS SETOF app.owner_mandates
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_broker_org_id IS DISTINCT FROM app.current_org_id() THEN
    RAISE EXCEPTION 'Org context mismatch on list_incoming_mandates';
  END IF;
  RETURN QUERY
    SELECT * FROM app.owner_mandates
     WHERE broker_org_id = p_broker_org_id
     ORDER BY created_at DESC
     LIMIT 50;
END;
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
  IF p_broker_org_id IS DISTINCT FROM app.current_org_id() THEN
    RAISE EXCEPTION 'Org context mismatch on mark_mandate_accepted';
  END IF;
  UPDATE app.owner_mandates
     SET status = 'accepted'
   WHERE id = p_mandate_id
     AND broker_org_id = p_broker_org_id
     AND status <> 'accepted'
   RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

-- 5. C-5: Revoke PUBLIC execute on submit_private_briefing
REVOKE ALL ON FUNCTION app.submit_private_briefing(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INT, TEXT, BIGINT, TEXT, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_private_briefing(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INT, TEXT, BIGINT, TEXT, TEXT
) TO platform_app_rw;

-- 6. C-2: Tighten app.onboard_workspace (exact 10-arg JSONB signature from 0005):
--         bind invite email, forbid demo-org takeover, prevent privilege overwrite via DO NOTHING!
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
  IF length(btrim(coalesce(p_email, ''))) < 3 THEN
    RAISE EXCEPTION 'Invalid email';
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

  -- Path A: Joining an existing organization via Invite Code (email-bound & non-demo!)
  IF length(btrim(coalesce(p_invite_code, ''))) >= 8 THEN
    SELECT i.*, o.slug AS org_slug, o.name AS org_name, o.kind AS org_kind
      INTO v_inv
      FROM app.agent_invites i
      JOIN app.organizations o ON o.id = i.org_id AND o.active = true
     WHERE i.invite_code = btrim(p_invite_code)
       AND i.status = 'pending'
       AND lower(i.email) = lower(btrim(p_email))
       AND i.org_id NOT IN (
         '00000000-0000-4000-8000-000000000001'::uuid,
         '00000000-0000-4000-8000-000000000002'::uuid
       )
     LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invite code is invalid, already used, or does not match your email';
    END IF;

    INSERT INTO app.org_memberships (org_id, user_id, role, title, license_number, show_on_site)
    VALUES (v_inv.org_id, v_user_id, v_inv.role, v_inv.title, v_inv.license_number, v_inv.role IN ('broker', 'agent'))
    ON CONFLICT (org_id, user_id) DO NOTHING;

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
    WHEN p_org_kind IN ('brokerage', 'owner_operator', 'property_manager', 'tenant_org', 'lender', 'tax_firm', 'law_firm', 'investor_fund')
      THEN p_org_kind
    ELSE 'brokerage'
  END;
  v_role := CASE v_org_kind
    WHEN 'brokerage'        THEN 'broker'
    WHEN 'owner_operator'   THEN 'owner'
    WHEN 'property_manager' THEN 'pm'
    WHEN 'tenant_org'       THEN 'tenant'
    WHEN 'lender'           THEN 'lender'
    WHEN 'tax_firm'         THEN 'tax_consultant'
    WHEN 'law_firm'         THEN 'attorney'
    WHEN 'investor_fund'    THEN 'investor'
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
REVOKE ALL ON FUNCTION app.onboard_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.onboard_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO platform_app_rw;

-- 7. C-1 & H-4: Atomic Cross-Org SECURITY DEFINER API-Key Metering (Eliminates TOCTOU Race & Non-Demo 401!)
CREATE OR REPLACE FUNCTION app.meter_api_key_by_hash(
  p_key_hash TEXT,
  p_event_kind TEXT,
  p_tool_name TEXT,
  p_units INT DEFAULT 1
)
RETURNS TABLE(
  outcome TEXT,
  key_id TEXT,
  org_id UUID,
  label TEXT,
  key_prefix TEXT,
  owner_email TEXT,
  tier TEXT,
  monthly_call_limit INT,
  calls_this_month INT,
  circuit_breaker_tripped BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key app.api_keys;
  v_upd app.api_keys;
  v_dom TEXT;
  v_units INT := GREATEST(1, LEAST(500, COALESCE(p_units, 1)));
BEGIN
  SELECT * INTO v_key
    FROM app.api_keys
   WHERE key_hash = p_key_hash
     AND active = true
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, false;
    RETURN;
  END IF;

  -- Single atomic UPDATE with quota guard (zero TOCTOU race condition!)
  UPDATE app.api_keys
     SET calls_this_month = app.api_keys.calls_this_month + v_units,
         circuit_breaker_tripped = false,
         last_used_at = now()
   WHERE id = v_key.id
     AND active = true
     AND app.api_keys.calls_this_month + v_units <= app.api_keys.monthly_call_limit
   RETURNING * INTO v_upd;

  IF NOT FOUND THEN
    UPDATE app.api_keys
       SET circuit_breaker_tripped = true, last_used_at = now()
     WHERE id = v_key.id
     RETURNING * INTO v_upd;

    RETURN QUERY SELECT
      'quota_exceeded'::TEXT, v_upd.id, v_upd.org_id, v_upd.label, v_upd.key_prefix,
      v_upd.owner_email, v_upd.tier, v_upd.monthly_call_limit, v_upd.calls_this_month, true;
    RETURN;
  END IF;

  INSERT INTO app.usage_events (id, org_id, api_key_id, actor_email, event_kind, tool_name, cost_units, estimated_cost_cents)
  VALUES (
    'usg_' || substr(md5(gen_random_uuid()::text), 1, 14),
    v_upd.org_id,
    v_upd.id,
    v_upd.owner_email,
    CASE WHEN p_event_kind IN ('mcp_tool_call','parcel_dossier','calc_pdf_report','ai_concierge_turn','a2a_task','custody_certify')
      THEN p_event_kind ELSE 'mcp_tool_call' END,
    COALESCE(NULLIF(btrim(p_tool_name), ''), 'mcp_tool'),
    v_units,
    v_units * 2
  );

  v_dom := lower(split_part(v_upd.owner_email, '@', 2));
  IF v_dom <> '' THEN
    UPDATE app.brokerage_pql_signals
       SET monthly_tool_calls = app.brokerage_pql_signals.monthly_tool_calls + v_units,
           updated_at = now()
     WHERE app.brokerage_pql_signals.org_id = v_upd.org_id
       AND app.brokerage_pql_signals.corporate_domain = v_dom;
  END IF;

  RETURN QUERY SELECT
    'ok'::TEXT, v_upd.id, v_upd.org_id, v_upd.label, v_upd.key_prefix,
    v_upd.owner_email, v_upd.tier, v_upd.monthly_call_limit, v_upd.calls_this_month, false;
END;
$$;
REVOKE ALL ON FUNCTION app.meter_api_key_by_hash(TEXT, TEXT, TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.meter_api_key_by_hash(TEXT, TEXT, TEXT, INT) TO platform_app_rw;

-- 8. H-5: Only serve verified `active` custom domains (exact JSONB signature from 0006)
CREATE OR REPLACE FUNCTION public_site.get_workspace_site(p_domain TEXT, p_slug TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_org_id UUID := NULL;
  v_slug TEXT := NULL;
  v_name TEXT := NULL;
  v_trec TEXT := NULL;
  v_theme TEXT := 'portfolio';
  v_req_agr BOOLEAN := true;
  v_state JSONB := NULL;
  v_domain TEXT := NULL;
  v_domain_status TEXT := 'active';
  v_clean_domain TEXT;
  v_clean_slug TEXT;
BEGIN
  v_clean_domain := lower(regexp_replace(btrim(coalesce(p_domain, '')), ':\d+$', ''));
  v_clean_slug := lower(btrim(coalesce(p_slug, '')));

  -- 1. Try explicit slug match first
  IF v_clean_slug <> '' THEN
    SELECT o.id, o.slug, o.name, o.trec_broker_license, o.site_theme, o.require_listing_agreement
      INTO v_org_id, v_slug, v_name, v_trec, v_theme, v_req_agr
      FROM app.organizations o
     WHERE o.slug = v_clean_slug AND o.active = true
     LIMIT 1;
  END IF;

  -- 2. Try verified active custom domain Host match ONLY (blocks pending domain hijacking)
  IF v_org_id IS NULL AND v_clean_domain <> '' THEN
    SELECT o.id, o.slug, o.name, o.trec_broker_license, o.site_theme, o.require_listing_agreement,
           d.hostname, d.verification_status
      INTO v_org_id, v_slug, v_name, v_trec, v_theme, v_req_agr, v_domain, v_domain_status
      FROM app.tenant_domains d
      JOIN app.organizations o ON o.id = d.org_id AND o.active = true
     WHERE d.hostname = v_clean_domain
       AND d.verification_status = 'active'
     LIMIT 1;
  END IF;

  -- 3. Fallback to flagship Bayou Commercial Partners demo brokerage
  IF v_org_id IS NULL THEN
    SELECT o.id, o.slug, o.name, o.trec_broker_license, o.site_theme, o.require_listing_agreement
      INTO v_org_id, v_slug, v_name, v_trec, v_theme, v_req_agr
      FROM app.organizations o
     WHERE o.id = '00000000-0000-4000-8000-000000000001'::uuid
     LIMIT 1;
  END IF;

  IF v_org_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_domain IS NULL THEN
    SELECT d.hostname, d.verification_status
      INTO v_domain, v_domain_status
      FROM app.tenant_domains d
     WHERE d.org_id = v_org_id
       AND d.verification_status = 'active'
     ORDER BY d.is_primary DESC, d.created_at ASC
     LIMIT 1;
  END IF;

  SELECT w.state INTO v_state
    FROM app.workspace_state w
   WHERE w.org_id = v_org_id AND w.kind = 'broker'
   LIMIT 1;

  RETURN jsonb_build_object(
    'org_id', v_org_id,
    'slug', v_slug,
    'name', v_name,
    'trec_broker_license', v_trec,
    'site_theme', v_theme,
    'require_listing_agreement', v_req_agr,
    'custom_domain', v_domain,
    'domain_status', coalesce(v_domain_status, 'active'),
    'workspace_state', v_state
  );
END $$;
REVOKE ALL ON FUNCTION public_site.get_workspace_site(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_site.get_workspace_site(TEXT, TEXT) TO platform_site_ro, platform_app_rw;
