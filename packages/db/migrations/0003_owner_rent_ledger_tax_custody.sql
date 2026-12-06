-- 0003: Owner Asset OS — Leases, Integer-Cent Lease Rent Ledger (0052 with
-- counterparty confirmation seam), Property Expenses, Texas Tax Files, and
-- Live Custody Exchange Package Links (bridged to cre-custody-pg).

CREATE TABLE app.leases (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  lease_record_id        TEXT UNIQUE CHECK (lease_record_id IS NULL OR lease_record_id ~ '^lse_[0-9A-HJKMNP-TV-Z]{13}$'),
  property_id            UUID NOT NULL REFERENCES app.properties(id) ON DELETE RESTRICT,
  space_id               UUID REFERENCES app.spaces(id) ON DELETE RESTRICT,
  tenant_party_id        UUID REFERENCES app.parties(id) ON DELETE RESTRICT,
  tenant_name            TEXT NOT NULL,
  suite_label            TEXT,
  rentable_sf            INTEGER CHECK (rentable_sf IS NULL OR rentable_sf >= 0),
  lease_type             TEXT NOT NULL DEFAULT 'nnn' CHECK (lease_type IN ('nnn', 'gross', 'modified_gross', 'industrial_gross', 'ground', 'percentage')),
  commencement_on        DATE NOT NULL,
  expiration_on          DATE NOT NULL,
  base_rent_cents_mo     BIGINT NOT NULL CHECK (base_rent_cents_mo >= 0),
  security_deposit_cents BIGINT NOT NULL DEFAULT 0 CHECK (security_deposit_cents >= 0),
  pro_rata_share_bps     INTEGER CHECK (pro_rata_share_bps IS NULL OR pro_rata_share_bps BETWEEN 0 AND 10000),
  cam_cap_pct_bps        INTEGER CHECK (cam_cap_pct_bps IS NULL OR cam_cap_pct_bps BETWEEN 0 AND 10000),
  cam_cap_kind           TEXT CHECK (cam_cap_kind IS NULL OR cam_cap_kind IN ('cumulative', 'non_cumulative')),
  source_document_id     UUID REFERENCES app.documents(id) ON DELETE RESTRICT,
  abstract_facts_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
  status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'holdover', 'expired', 'terminated')),
  created_by             UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at            TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (expiration_on >= commencement_on)
);

CREATE INDEX ix_leases_org_prop ON app.leases (org_id, property_id) WHERE archived_at IS NULL;
CREATE INDEX ix_leases_org_exp ON app.leases (org_id, expiration_on) WHERE status = 'active' AND archived_at IS NULL;
CREATE INDEX ix_leases_space ON app.leases (space_id);
CREATE INDEX ix_leases_tenant ON app.leases (tenant_party_id);
CREATE INDEX ix_leases_doc ON app.leases (source_document_id);
ALTER TABLE app.leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.leases FORCE ROW LEVEL SECURITY;
CREATE POLICY leases_isolation ON app.leases FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Integer-cent Lease Rent Ledger (0052) with (id, revision) confirmation seam
CREATE TABLE app.lease_rent_steps (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  lease_id            UUID NOT NULL REFERENCES app.leases(id) ON DELETE RESTRICT,
  starts_on           DATE NOT NULL,
  ends_on             DATE,
  amount_cents        BIGINT NOT NULL CHECK (amount_cents >= 0),
  period              TEXT NOT NULL CHECK (period IN ('month', 'year')),
  psf_cents           BIGINT CHECK (psf_cents IS NULL OR psf_cents >= 0),
  psf_period          TEXT CHECK (psf_period IS NULL OR psf_period IN ('month', 'year')),
  note                TEXT,
  source_document_id  UUID REFERENCES app.documents(id) ON DELETE SET NULL,
  source_page         INTEGER CHECK (source_page IS NULL OR source_page >= 1),
  revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by          UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK ((psf_cents IS NULL) = (psf_period IS NULL))
);

CREATE INDEX ix_lease_rent_steps_org_lease ON app.lease_rent_steps (org_id, lease_id, starts_on);
CREATE UNIQUE INDEX ux_lease_rent_steps_start ON app.lease_rent_steps (lease_id, starts_on) WHERE archived_at IS NULL;
ALTER TABLE app.lease_rent_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.lease_rent_steps FORCE ROW LEVEL SECURITY;
CREATE POLICY lease_rent_steps_isolation ON app.lease_rent_steps FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

CREATE TABLE app.lease_charges (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  lease_id            UUID NOT NULL REFERENCES app.leases(id) ON DELETE RESTRICT,
  charge_date         DATE NOT NULL,
  due_date            DATE NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('base_rent', 'operating_expenses', 'taxes', 'insurance', 'utilities', 'late_fee', 'other')),
  amount_cents        BIGINT NOT NULL CHECK (amount_cents > 0),
  period_start        DATE,
  period_end          DATE,
  note                TEXT,
  rent_step_id        UUID REFERENCES app.lease_rent_steps(id) ON DELETE RESTRICT,
  source_document_id  UUID REFERENCES app.documents(id) ON DELETE SET NULL,
  source_page         INTEGER CHECK (source_page IS NULL OR source_page >= 1),
  revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by          UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((period_start IS NULL) = (period_end IS NULL)),
  CHECK (period_end IS NULL OR period_end >= period_start),
  CHECK (kind <> 'base_rent' OR period_start IS NOT NULL)
);

CREATE INDEX ix_lease_charges_org_lease ON app.lease_charges (org_id, lease_id, due_date);
CREATE UNIQUE INDEX ux_lease_charges_base_rent ON app.lease_charges (lease_id, period_start)
  WHERE kind = 'base_rent' AND archived_at IS NULL;
ALTER TABLE app.lease_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.lease_charges FORCE ROW LEVEL SECURITY;
CREATE POLICY lease_charges_isolation ON app.lease_charges FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

CREATE TABLE app.lease_payments (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  lease_id            UUID NOT NULL REFERENCES app.leases(id) ON DELETE RESTRICT,
  received_on         DATE NOT NULL,
  amount_cents        BIGINT NOT NULL CHECK (amount_cents > 0),
  method              TEXT,
  reference           TEXT,
  note                TEXT,
  source_document_id  UUID REFERENCES app.documents(id) ON DELETE SET NULL,
  source_page         INTEGER CHECK (source_page IS NULL OR source_page >= 1),
  revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by          UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_lease_payments_org_lease ON app.lease_payments (org_id, lease_id, received_on);
ALTER TABLE app.lease_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.lease_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY lease_payments_isolation ON app.lease_payments FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

CREATE TABLE app.lease_payment_allocations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  payment_id      UUID NOT NULL REFERENCES app.lease_payments(id) ON DELETE RESTRICT,
  charge_id       UUID NOT NULL REFERENCES app.lease_charges(id) ON DELETE RESTRICT,
  amount_cents    BIGINT NOT NULL CHECK (amount_cents > 0),
  created_by      UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_lease_alloc_org ON app.lease_payment_allocations (org_id);
CREATE INDEX ix_lease_alloc_payment ON app.lease_payment_allocations (payment_id);
CREATE INDEX ix_lease_alloc_charge ON app.lease_payment_allocations (charge_id);
CREATE UNIQUE INDEX ux_lease_alloc_pair ON app.lease_payment_allocations (payment_id, charge_id) WHERE archived_at IS NULL;
ALTER TABLE app.lease_payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.lease_payment_allocations FORCE ROW LEVEL SECURITY;
CREATE POLICY lease_alloc_isolation ON app.lease_payment_allocations FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Enforce same-lease integrity on payment allocations
CREATE OR REPLACE FUNCTION app.check_alloc_same_lease()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE p_lease UUID; c_lease UUID;
BEGIN
  SELECT lease_id INTO p_lease FROM app.lease_payments WHERE id = NEW.payment_id;
  SELECT lease_id INTO c_lease FROM app.lease_charges WHERE id = NEW.charge_id;
  IF p_lease IS DISTINCT FROM c_lease THEN
    RAISE EXCEPTION 'Payment allocation must reference a payment and charge on the same lease';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_alloc_same_lease
  BEFORE INSERT ON app.lease_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION app.check_alloc_same_lease();

-- Property Expenses (for CAM reconciliation & owner NOI tracking)
CREATE TABLE app.property_expenses (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  property_id         UUID NOT NULL REFERENCES app.properties(id) ON DELETE RESTRICT,
  expense_year        SMALLINT NOT NULL CHECK (expense_year BETWEEN 2000 AND 2100),
  category            TEXT NOT NULL CHECK (category IN ('cam_controllable', 'taxes', 'insurance', 'utilities', 'management_fee', 'capex', 'excluded', 'other')),
  description         TEXT NOT NULL,
  amount_cents        BIGINT NOT NULL CHECK (amount_cents >= 0),
  recoverable         BOOLEAN NOT NULL DEFAULT true,
  source_document_id  UUID REFERENCES app.documents(id) ON DELETE SET NULL,
  created_by          UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_property_expenses_org_prop ON app.property_expenses (org_id, property_id, expense_year);
ALTER TABLE app.property_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.property_expenses FORCE ROW LEVEL SECURITY;
CREATE POLICY property_expenses_isolation ON app.property_expenses FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Texas Property Tax Files (links directly to cre_record par_* IDs; no HCAD duplication)
CREATE TABLE app.tax_files (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                   UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  property_id              UUID NOT NULL REFERENCES app.properties(id) ON DELETE RESTRICT,
  parcel_record_id         TEXT CHECK (parcel_record_id IS NULL OR parcel_record_id ~ '^par_[0-9A-HJKMNP-TV-Z]{13}$'),
  tax_year                 SMALLINT NOT NULL CHECK (tax_year BETWEEN 2015 AND 2100),
  notice_value_cents       BIGINT CHECK (notice_value_cents IS NULL OR notice_value_cents >= 0),
  notice_date              DATE,
  protest_deadline_on      DATE,
  status                   TEXT NOT NULL DEFAULT 'monitoring' CHECK (status IN ('monitoring', 'evidence_ready', 'protest_filed', 'informal_settled', 'arb_order', 'closed')),
  comp_record_ids          TEXT[] NOT NULL DEFAULT '{}',
  packet_document_id       UUID REFERENCES app.documents(id) ON DELETE SET NULL,
  created_by               UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  archived_at              TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, property_id, tax_year)
);

CREATE INDEX ix_tax_files_org_year ON app.tax_files (org_id, tax_year);
CREATE INDEX ix_tax_files_property ON app.tax_files (property_id);
ALTER TABLE app.tax_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tax_files FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_files_isolation ON app.tax_files FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));

-- Links tenant records directly to live cre-custody-exchange packages (cre-custody-pg)
CREATE TABLE app.exchange_links (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                   UUID NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  property_id              UUID REFERENCES app.properties(id) ON DELETE RESTRICT,
  lease_id                 UUID REFERENCES app.leases(id) ON DELETE RESTRICT,
  deal_id                  UUID REFERENCES app.deals(id) ON DELETE SET NULL,
  kind                     TEXT NOT NULL CHECK (kind IN ('estoppel', 'rent_roll', 'expense_reconciliation', 'fact_confirmation')),
  custody_package_id       UUID NOT NULL,
  package_digest           TEXT NOT NULL,
  counterparty_label       TEXT,
  status                   TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'responded', 'disputed', 'signed', 'relied')),
  counterparty_url_path    TEXT,
  relier_url_path          TEXT,
  reliance_count           INTEGER NOT NULL DEFAULT 0,
  created_by               UUID NOT NULL REFERENCES app.users(id) ON DELETE RESTRICT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ix_exchange_links_org ON app.exchange_links (org_id, created_at DESC);
CREATE INDEX ix_exchange_links_property ON app.exchange_links (property_id);
CREATE INDEX ix_exchange_links_lease ON app.exchange_links (lease_id);
ALTER TABLE app.exchange_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.exchange_links FORCE ROW LEVEL SECURITY;
CREATE POLICY exchange_links_isolation ON app.exchange_links FOR ALL TO platform_app_rw
  USING (org_id = (SELECT app.current_org_id())) WITH CHECK (org_id = (SELECT app.current_org_id()));
