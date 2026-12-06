-- 0001: Multi-tenant organizations, custom brokerage domains, Firebase users,
-- 10-stakeholder memberships, least-privilege roles, and RLS helpers.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS app;
CREATE SCHEMA IF NOT EXISTS public_site;

-- Least-privilege roles (idempotent; passwords set via GCP Secret Manager / Cloud SQL)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_app_rw') THEN
    CREATE ROLE platform_app_rw NOINHERIT LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_site_ro') THEN
    CREATE ROLE platform_site_ro NOINHERIT LOGIN;
  END IF;
END $$;

-- Migration tracker
CREATE TABLE IF NOT EXISTS app.schema_migrations (
  version     TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Helper function: current tenant org_id (fail-closed: returns NULL if unset)
CREATE OR REPLACE FUNCTION app.current_org_id()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
  SELECT nullif(current_setting('app.org_id', true), '')::uuid;
$$;

-- Helper function: validate FactLot Record ID syntax (Crockford base-32, 13 chars)
CREATE OR REPLACE FUNCTION app.valid_record_id(v TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT v ~ '^(par|bld|spc|lse|ent|doc)_[0-9A-HJKMNP-TV-Z]{13}$';
$$;

-- Organizations (brokerages, owner operators, PMs, lenders, etc.)
CREATE TABLE app.organizations (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id                  TEXT UNIQUE CHECK (record_id IS NULL OR app.valid_record_id(record_id)),
  slug                       TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name                       TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 180),
  kind                       TEXT NOT NULL CHECK (kind IN (
    'brokerage', 'owner_operator', 'property_manager', 'tenant_org',
    'lender', 'tax_firm', 'law_firm', 'investor_fund'
  )),
  primary_market             TEXT NOT NULL DEFAULT 'houston-tx',
  state_code                 TEXT NOT NULL DEFAULT 'TX' CHECK (state_code ~ '^[A-Z]{2}$'),
  timezone                   TEXT NOT NULL DEFAULT 'America/Chicago',
  trec_broker_license        TEXT,
  trec_iabs_url              TEXT,
  trec_cpn_url               TEXT,
  site_theme                 TEXT NOT NULL DEFAULT 'portfolio' CHECK (site_theme IN ('portfolio', 'gallery', 'index', 'principal')),
  brand_config               JSONB NOT NULL DEFAULT '{}'::jsonb,
  require_listing_agreement  BOOLEAN NOT NULL DEFAULT false,
  active                     BOOLEAN NOT NULL DEFAULT true,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE app.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.organizations FORCE ROW LEVEL SECURITY;

CREATE POLICY organizations_tenant_isolation ON app.organizations
  FOR ALL
  TO platform_app_rw
  USING (id = (SELECT app.current_org_id()))
  WITH CHECK (id = (SELECT app.current_org_id()));

-- Custom Domains for Brokerages & Agents (Host-header resolution via Cloudflare for SaaS)
CREATE TABLE app.tenant_domains (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  hostname             TEXT NOT NULL UNIQUE CHECK (hostname = lower(hostname) AND hostname ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  is_primary           BOOLEAN NOT NULL DEFAULT false,
  cf_hostname_id       TEXT,
  verification_status  TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'active', 'failed', 'disabled')),
  verified_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_tenant_domains_org ON app.tenant_domains (org_id);
ALTER TABLE app.tenant_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tenant_domains FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_domains_isolation ON app.tenant_domains
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Global Users (Firebase Auth UID anchored; never public Record IDs per CONTRACTS.md)
CREATE TABLE app.users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  firebase_uid    TEXT NOT NULL UNIQUE,
  email           TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  display_name    TEXT NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 160),
  phone           TEXT,
  active          BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Organization Memberships (10-stakeholder RBAC + TREC license metadata)
CREATE TABLE app.org_memberships (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  user_id              UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  role                 TEXT NOT NULL CHECK (role IN (
    'broker', 'agent', 'assistant', 'owner', 'pm',
    'tenant', 'lender', 'tax_consultant', 'attorney', 'investor'
  )),
  title                TEXT,
  license_number       TEXT,
  license_type         TEXT CHECK (license_type IS NULL OR license_type IN ('broker', 'sales_agent', 'attorney', 'appraiser', 'tax_consultant')),
  license_expires_on   DATE,
  public_slug          TEXT,
  public_bio           TEXT,
  public_photo_key     TEXT,
  show_on_site         BOOLEAN NOT NULL DEFAULT false,
  active               BOOLEAN NOT NULL DEFAULT true,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id)
);

CREATE INDEX ix_org_memberships_org ON app.org_memberships (org_id);
CREATE INDEX ix_org_memberships_user ON app.org_memberships (user_id);
CREATE UNIQUE INDEX ux_org_memberships_public_slug
  ON app.org_memberships (org_id, public_slug)
  WHERE public_slug IS NOT NULL;

ALTER TABLE app.org_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.org_memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY org_memberships_isolation ON app.org_memberships
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Cross-Organization Stakeholder Grants (Phase 5 Consent model: time-bounded revocable read grants)
CREATE TABLE app.stakeholder_grants (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  grantee_org_id   UUID REFERENCES app.organizations(id) ON DELETE RESTRICT,
  grantee_email    TEXT,
  resource_kind    TEXT NOT NULL CHECK (resource_kind IN ('property', 'lease', 'deal', 'exchange_package', 'rent_roll', 'tax_packet')),
  resource_id      UUID NOT NULL,
  scope            TEXT NOT NULL CHECK (scope IN ('read', 'respond', 'rely')),
  expires_at       TIMESTAMPTZ NOT NULL,
  revoked_at       TIMESTAMPTZ,
  granted_by       UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_stakeholder_grants_org ON app.stakeholder_grants (org_id);
CREATE INDEX ix_stakeholder_grants_grantee_org ON app.stakeholder_grants (grantee_org_id);
CREATE INDEX ix_stakeholder_grants_resource ON app.stakeholder_grants (resource_kind, resource_id);

ALTER TABLE app.stakeholder_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.stakeholder_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY stakeholder_grants_isolation ON app.stakeholder_grants
  FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id()) OR grantee_org_id = (SELECT app.current_org_id()))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
