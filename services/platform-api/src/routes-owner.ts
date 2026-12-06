/**
 * Owner / Asset Manager OS + Integer-Cent Rent Ledger (0052) + Live CRE Platform Bridge.
 *
 * Connects Owner portfolios directly to:
 *  - Multi-tenant PostgreSQL 17 RLS (`app.properties`, `app.leases`, `app.tax_files`, `app.exchange_links`)
 *  - Live GCP Public Record Backbone (`cre-record-public`: 5-yr HCAD roll, taxing units, commercial tenants)
 *  - Deterministic `@factlot/calc` engines (`walt`, `camReconciliation`, `rules_tx_property_tax_protest_deadline`)
 *  - RFC 6962 Merkle-hashed FactLot Custody Packages (`cre-custody-exchange`)
 *  - Bidirectional Owner -> Broker Deal OS mandate handoff
 */
import { Hono } from "hono";
import type { DbPool } from "@factlot-platform/db";
import { withOrg } from "@factlot-platform/db";
import { hasPermission, mintRecordId, factlotDigest } from "@factlot-platform/contracts";
import { camReconciliation, walt } from "@factlot/calc";
import { runToolAsync, leafHash, merkleRoot } from "@factlot/tools";
import { STATUTORY_NOTICES } from "@factlot-platform/guardrails";
import type { AuthContext } from "./auth.ts";
import {
  DEMO_BROKER_ORG_ID,
  DEMO_OWNER_ORG_ID,
  loadWorkspaceState,
  resolveWorkspaceContext,
  saveWorkspaceState,
  type WorkspaceRequestContext,
} from "./workspace-store.ts";

export interface OwnerProperty {
  id: string;
  parcel_record_id: string;
  name: string;
  address: string;
  city: string;
  county: string;
  submarket: string;
  asset_class: string;
  building_sf: number;
  occupied_sf: number;
  market_value_cents: number;
  debt_balance_cents: number;
  annual_opex_cents: number;
  tax_rate_pct: number;
  tax_status: "Monitoring 2026" | "Notice Review" | "Protest Filed" | "Certified";
  hcad_live?: {
    apn: string | null;
    county_name: string | null;
    latest_value: number | null;
    taxing_unit_count: number;
    values: Array<{ tax_year: number; value_type: string; land: number | null; improvement: number | null; total: number | null }>;
  };
}

export interface OwnerLease {
  id: string;
  lease_record_id: string;
  property_id: string;
  tenant_name: string;
  suite_label: string;
  rentable_sf: number;
  lease_type: "NNN" | "FSG" | "Modified Gross";
  commencement_on: string;
  expiration_on: string;
  next_option_notice_on: string | null;
  base_rent_cents_mo: number;
  security_deposit_cents: number;
  billed_ytd_cents: number;
  collected_ytd_cents: number;
  pro_rata_share_bps: number;
  cam_cap_pct_bps: number;
  source_ref: string;
  status: "active" | "notice" | "expiring_soon";
}

export interface CertifiedCustodyItem {
  id: string;
  kind: "estoppel" | "rent_roll" | "expense_reconciliation";
  property_id: string;
  property_name: string;
  title: string;
  counterparty: string;
  merkle_root: string;
  package_digest: string;
  fact_count: number;
  status: "certified" | "sent_for_signature" | "relied";
  created_at: string;
}

export interface OwnerBrokerMandate {
  id: string;
  property_id: string;
  parcel_record_id: string;
  title: string;
  submarket: string;
  asset_class: string;
  mandate_type: "Leasing Exclusive" | "Investment Disposition" | "Refinance Advisory";
  volume: number;
  fee: number;
  noi_annual: number;
  walt_years: number;
  stage: "prospecting" | "touring" | "contract" | "closed";
  created_at: string;
}

interface WorkspaceState {
  orgName: string;
  properties: OwnerProperty[];
  leases: OwnerLease[];
  custody: CertifiedCustodyItem[];
  mandates: OwnerBrokerMandate[];
  hcadHydratedAt: number;
}

function createInitialWorkspace(): WorkspaceState {
  return {
    orgName: "Gulf Coast Institutional Holdings LLC",
    hcadHydratedAt: 0,
    properties: [
      {
        id: "prop_portway",
        parcel_record_id: "par_GKAQ9YCGEMN95",
        name: "Portway Logistics Center — Bldg A",
        address: "1000 Portway Blvd",
        city: "Houston, TX 77015",
        county: "Harris",
        submarket: "Port / Ship Channel",
        asset_class: "Industrial",
        building_sf: 100000,
        occupied_sf: 96000,
        market_value_cents: 1680000000, // $16.8M
        debt_balance_cents: 940000000, // $9.4M
        annual_opex_cents: 28500000, // $285k
        tax_rate_pct: 2.34,
        tax_status: "Monitoring 2026",
      },
      {
        id: "prop_energy",
        parcel_record_id: "par_Q106ZGVANQN68",
        name: "Energy Plaza West — Tower II",
        address: "14200 Katy Freeway",
        city: "Houston, TX 77079",
        county: "Harris",
        submarket: "Energy Corridor",
        asset_class: "Class-A Office",
        building_sf: 128000,
        occupied_sf: 112640,
        market_value_cents: 3420000000, // $34.2M
        debt_balance_cents: 1950000000, // $19.5M
        annual_opex_cents: 115200000, // $1.152M
        tax_rate_pct: 2.28,
        tax_status: "Notice Review",
      },
      {
        id: "prop_riveroaks",
        parcel_record_id: "par_GKAQ9YCGEMN95",
        name: "River Oaks Pavilion",
        address: "3815 Westheimer Rd",
        city: "Houston, TX 77027",
        county: "Harris",
        submarket: "River Oaks / Uptown",
        asset_class: "Luxury Retail",
        building_sf: 42500,
        occupied_sf: 40375,
        market_value_cents: 2450000000, // $24.5M
        debt_balance_cents: 1220000000, // $12.2M
        annual_opex_cents: 56000000, // $560k
        tax_rate_pct: 2.21,
        tax_status: "Protest Filed",
      },
    ],
    leases: [
      {
        id: "l_1",
        lease_record_id: "lse_7K4M9P2Q8R1VW",
        property_id: "prop_portway",
        tenant_name: "Sabine Intermodal Freight LLC",
        suite_label: "Bay 100–140",
        rentable_sf: 62000,
        lease_type: "NNN",
        commencement_on: "2023-03-01",
        expiration_on: "2030-02-28",
        next_option_notice_on: "2029-05-31",
        base_rent_cents_mo: 5683300,
        security_deposit_cents: 11366600,
        billed_ytd_cents: 68199600,
        collected_ytd_cents: 68199600,
        pro_rata_share_bps: 6200,
        cam_cap_pct_bps: 500,
        source_ref: "Master Lease p.4 · Rev 2",
        status: "active",
      },
      {
        id: "l_2",
        lease_record_id: "lse_9N2X5C8V4B7HJ",
        property_id: "prop_portway",
        tenant_name: "Gulf Industrial Supply Corp.",
        suite_label: "Bay 150–180",
        rentable_sf: 34000,
        lease_type: "NNN",
        commencement_on: "2024-01-01",
        expiration_on: "2028-12-31",
        next_option_notice_on: "2028-03-31",
        base_rent_cents_mo: 3066700,
        security_deposit_cents: 6133400,
        billed_ytd_cents: 36800400,
        collected_ytd_cents: 36800400,
        pro_rata_share_bps: 3400,
        cam_cap_pct_bps: 500,
        source_ref: "Lease Amend #1 p.2",
        status: "active",
      },
      {
        id: "l_3",
        lease_record_id: "lse_3D8F1G6H2J9KL",
        property_id: "prop_energy",
        tenant_name: "Permian Basin Midstream Partners",
        suite_label: "Floors 8–10",
        rentable_sf: 68500,
        lease_type: "FSG",
        commencement_on: "2022-06-01",
        expiration_on: "2029-05-31",
        next_option_notice_on: "2028-08-31",
        base_rent_cents_mo: 19408300,
        security_deposit_cents: 38816600,
        billed_ytd_cents: 232899600,
        collected_ytd_cents: 232899600,
        pro_rata_share_bps: 5352,
        cam_cap_pct_bps: 400,
        source_ref: "Office Lease p.7 · Rev 1",
        status: "active",
      },
      {
        id: "l_4",
        lease_record_id: "lse_6T1Y4U7I2O5PQ",
        property_id: "prop_energy",
        tenant_name: "Lone Star Maritime Engineering",
        suite_label: "Suite 500",
        rentable_sf: 44140,
        lease_type: "FSG",
        commencement_on: "2021-09-01",
        expiration_on: "2027-08-31",
        next_option_notice_on: "2026-11-30",
        base_rent_cents_mo: 11770700,
        security_deposit_cents: 23541400,
        billed_ytd_cents: 141248400,
        collected_ytd_cents: 135400000,
        pro_rata_share_bps: 3448,
        cam_cap_pct_bps: 500,
        source_ref: "Abstract p.3 · Verified",
        status: "expiring_soon",
      },
      {
        id: "l_5",
        lease_record_id: "lse_4W9E2R5T8Y1UI",
        property_id: "prop_riveroaks",
        tenant_name: "Atelier Westheimer Hospitality",
        suite_label: "Corner Pad A",
        rentable_sf: 18500,
        lease_type: "NNN",
        commencement_on: "2024-04-01",
        expiration_on: "2034-03-31",
        next_option_notice_on: "2033-06-30",
        base_rent_cents_mo: 8941700,
        security_deposit_cents: 17883400,
        billed_ytd_cents: 107300400,
        collected_ytd_cents: 107300400,
        pro_rata_share_bps: 4353,
        cam_cap_pct_bps: 500,
        source_ref: "Retail Lease p.5 · Rev 1",
        status: "active",
      },
      {
        id: "l_6",
        lease_record_id: "lse_8A3S6D9F2G5HJ",
        property_id: "prop_riveroaks",
        tenant_name: "Bayou Bespoke Atelier & Gallery",
        suite_label: "Suites 110–125",
        rentable_sf: 21875,
        lease_type: "NNN",
        commencement_on: "2023-07-01",
        expiration_on: "2031-06-30",
        next_option_notice_on: "2030-09-30",
        base_rent_cents_mo: 9843800,
        security_deposit_cents: 19687600,
        billed_ytd_cents: 118125600,
        collected_ytd_cents: 118125600,
        pro_rata_share_bps: 5147,
        cam_cap_pct_bps: 450,
        source_ref: "Retail Lease p.6 · Rev 1",
        status: "active",
      },
    ],
    custody: [
      {
        id: "pkg_demo_001",
        kind: "rent_roll",
        property_id: "prop_portway",
        property_name: "Portway Logistics Center — Bldg A",
        title: "Q4 2026 Certified Rent Roll — Portway Logistics",
        counterparty: "Senior Debt Lender / Title Desk",
        merkle_root: "sha256:9f84b2c1d7e04a8c3f6215e9d4a0b8c7e1f234567890abcdef1234567890abcd",
        package_digest: "sha256:4a12e8f9c3b7105d8e2390a1f4c6b7e8d90123456789abcdef0123456789cdef",
        fact_count: 14,
        status: "relied",
        created_at: "2026-12-01T15:30:00Z",
      },
    ],
    mandates: [],
  };
}

function createInitialOwnerWorkspaceForOrg(ctx: WorkspaceRequestContext): WorkspaceState {
  if (ctx.isDemo || !ctx.org || ctx.orgId === DEMO_OWNER_ORG_ID) {
    return createInitialWorkspace();
  }
  return {
    orgName: ctx.org.name,
    hcadHydratedAt: 0,
    properties: [],
    leases: [],
    custody: [],
    mandates: [],
  };
}

export function createOwnerRoutes(opts: {
  appPool: DbPool | null;
  custodyServiceUrl?: string;
  recordPublicUrl?: string;
  firebaseProjectId?: string;
  getAuth: (c: { req: { raw: Request } }) => Promise<AuthContext | null>;
}) {
  const r = new Hono();
  const custodyUrl = (
    opts.custodyServiceUrl ??
    process.env.CUSTODY_SERVICE_URL ??
    process.env.CUSTODY_API_URL ?? "https://factlot.com/custody"
  ).replace(/\/+$/, "");
  const recordUrl = (
    opts.recordPublicUrl ??
    process.env.RECORD_PUBLIC_URL ??
    process.env.RECORD_PUBLIC_API_URL ?? "https://factlot.com/app"
  ).replace(/\/+$/, "");

  async function loadOwnerWs(c: { req: { raw: Request } }) {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const workspace = await loadWorkspaceState(opts.appPool, ctx.orgId, "owner", () =>
      createInitialOwnerWorkspaceForOrg(ctx),
    );
    return { ctx, workspace };
  }

  async function fetchLiveHcadParcel(recordId: string) {
    try {
      const res = await fetch(`${recordUrl}/app?op=parcel&record_id=${encodeURIComponent(recordId)}`, {
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return null;
      const j = (await res.json()) as {
        result?: {
          parcel?: {
            record_id?: string;
            apn?: string;
            address?: string;
            city?: string;
            county_name?: string;
            property_type?: string;
            building_area_sf?: number;
          };
          values?: Array<{ tax_year: number; value_type: string; land: number | null; improvement: number | null; total: number | null }>;
          taxing_units?: { items?: unknown[] };
        };
      };
      const d = j.result;
      if (!d?.parcel) return null;
      const marketVals = (d.values ?? []).filter((v) => v.value_type === "market");
      const vals = (marketVals.length ? marketVals : d.values ?? []).slice(0, 5);
      return {
        parcel: d.parcel,
        hcad_live: {
          apn: d.parcel.apn ?? null,
          county_name: d.parcel.county_name ?? "Harris",
          latest_value: vals[0]?.total ?? null,
          taxing_unit_count: (d.taxing_units?.items ?? []).length,
          values: vals,
        },
      };
    } catch {
      return null;
    }
  }

  async function hydrateHcadIfStale(workspace: WorkspaceState) {
    if (Date.now() - workspace.hcadHydratedAt < 5 * 60 * 1000 && workspace.hcadHydratedAt > 0) return false;
    const uniqueRids = [...new Set(workspace.properties.map((p) => p.parcel_record_id).filter(Boolean))];
    if (!uniqueRids.length) {
      workspace.hcadHydratedAt = Date.now();
      return false;
    }
    const fetched = await Promise.all(uniqueRids.map(async (rid) => [rid, await fetchLiveHcadParcel(rid)] as const));
    const map = new Map(fetched);
    for (const p of workspace.properties) {
      const hit = map.get(p.parcel_record_id);
      if (hit?.hcad_live) p.hcad_live = hit.hcad_live;
    }
    workspace.hcadHydratedAt = Date.now();
    return true;
  }

  function buildWorkspaceResponse(workspace: WorkspaceState, ctx?: WorkspaceRequestContext) {
    const asOf = new Date().toISOString().slice(0, 10);
    const totalSf = workspace.properties.reduce((s, p) => s + p.building_sf, 0);
    const occupiedSf = workspace.properties.reduce((s, p) => s + p.occupied_sf, 0);
    const totalValueCents = workspace.properties.reduce((s, p) => s + p.market_value_cents, 0);
    const totalDebtCents = workspace.properties.reduce((s, p) => s + p.debt_balance_cents, 0);
    const monthlyRentCents = workspace.leases.reduce((s, l) => s + l.base_rent_cents_mo, 0);
    const annualRentCents = monthlyRentCents * 12;
    const annualOpexCents = workspace.properties.reduce((s, p) => s + p.annual_opex_cents, 0);
    const nnnRecoveriesCents = Math.round(annualOpexCents * 0.62);
    const annualNoiCents = annualRentCents + nnnRecoveriesCents - annualOpexCents;
    const billedYtdCents = workspace.leases.reduce((s, l) => s + l.billed_ytd_cents, 0);
    const collectedYtdCents = workspace.leases.reduce((s, l) => s + l.collected_ytd_cents, 0);

    // Deterministic WALT via @factlot/calc
    let waltAreaYears = 0;
    let waltRentYears = 0;
    let waltFormula = "calc.walt@1";
    if (workspace.leases.length > 0) {
      const leaseInputs = workspace.leases.map((l) => ({
        id: l.lease_record_id,
        expiration_date: l.expiration_on,
        area_sf: Math.max(1, l.rentable_sf),
        annual_rent: Math.max(1, (l.base_rent_cents_mo * 12) / 100),
      }));
      const wArea = walt({ as_of: asOf, weight_by: "area", leases: leaseInputs });
      const wRent = walt({ as_of: asOf, weight_by: "rent", leases: leaseInputs });
      waltAreaYears = wArea.value.walt_years;
      waltRentYears = wRent.value.walt_years;
      waltFormula = `${wArea.formula.id}@${wArea.formula.version}`;
    }

    // Lease Expiration Rollover Ladder by Year
    const rolloverMap = new Map<number, { year: number; sf: number; annual_rent_cents: number; lease_count: number }>();
    for (const l of workspace.leases) {
      const yr = Number(l.expiration_on.slice(0, 4)) || 2027;
      const entry = rolloverMap.get(yr) ?? { year: yr, sf: 0, annual_rent_cents: 0, lease_count: 0 };
      entry.sf += l.rentable_sf;
      entry.annual_rent_cents += l.base_rent_cents_mo * 12;
      entry.lease_count += 1;
      rolloverMap.set(yr, entry);
    }
    const rollover = [...rolloverMap.values()].sort((a, b) => a.year - b.year);

    // Enrich each property with live lease rollups
    const properties = workspace.properties.map((p) => {
      const pLeases = workspace.leases.filter((l) => l.property_id === p.id);
      const leasedSf = pLeases.reduce((s, l) => s + l.rentable_sf, 0);
      const effectiveOccupied = Math.min(p.building_sf, Math.max(p.occupied_sf, leasedSf));
      const pMonthlyRent = pLeases.reduce((s, l) => s + l.base_rent_cents_mo, 0);
      const pAnnualNoi = pMonthlyRent * 12 - Math.round(p.annual_opex_cents * 0.38);
      const ltvPct = p.market_value_cents > 0 ? Number(((p.debt_balance_cents / p.market_value_cents) * 100).toFixed(1)) : 0;
      const capRatePct = p.market_value_cents > 0 ? Number(((pAnnualNoi / p.market_value_cents) * 100).toFixed(2)) : 0;
      return {
        ...p,
        occupied_sf: effectiveOccupied,
        occupancy_pct: p.building_sf > 0 ? Number(((effectiveOccupied / p.building_sf) * 100).toFixed(1)) : 0,
        active_leases: pLeases.length,
        monthly_base_rent_cents: pMonthlyRent,
        annual_noi_cents: pAnnualNoi,
        ltv_pct: ltvPct,
        implied_cap_rate_pct: capRatePct,
      };
    });

    return {
      ok: true,
      org_id: ctx?.orgId ?? DEMO_OWNER_ORG_ID,
      is_demo: ctx?.isDemo ?? true,
      persisted: Boolean(opts.appPool),
      org_name: workspace.orgName,
      as_of: asOf,
      backbone_connected: true,
      summary: {
        property_count: workspace.properties.length,
        lease_count: workspace.leases.length,
        total_sf: totalSf,
        occupied_sf: occupiedSf,
        occupancy_pct: totalSf > 0 ? Number(((occupiedSf / totalSf) * 100).toFixed(1)) : 0,
        total_market_value_cents: totalValueCents,
        total_debt_cents: totalDebtCents,
        portfolio_ltv_pct: totalValueCents > 0 ? Number(((totalDebtCents / totalValueCents) * 100).toFixed(1)) : 0,
        monthly_base_rent_cents: monthlyRentCents,
        annual_noi_cents: annualNoiCents,
        implied_cap_rate_pct: totalValueCents > 0 ? Number(((annualNoiCents / totalValueCents) * 100).toFixed(2)) : 0,
        collection_rate_pct: billedYtdCents > 0 ? Number(((collectedYtdCents / billedYtdCents) * 100).toFixed(2)) : 100,
        delinquency_cents: Math.max(0, billedYtdCents - collectedYtdCents),
        walt_area_years: Number(waltAreaYears.toFixed(2)),
        walt_rent_years: Number(waltRentYears.toFixed(2)),
        walt_formula: waltFormula,
      },
      properties,
      leases: workspace.leases,
      rollover,
      custody_packages: workspace.custody,
      shared_mandates: workspace.mandates,
    };
  }

  async function requireAuth(c: { req: { raw: Request }; json: (b: unknown, s?: number) => Response }) {
    const auth = await opts.getAuth(c);
    if (!auth) return { error: c.json({ ok: false, error: "Unauthorized" }, 401) as Response };
    if (!opts.appPool) return { error: c.json({ ok: false, error: "Platform database not configured" }, 503) as Response };
    return { auth, pool: opts.appPool };
  }

  // =========================================================================
  // LIVE CONNECTED OWNER WORKSPACE API (Bridges GCP Public Records, Calc,
  // Custody Exchange & Broker Deal OS)
  // =========================================================================

  r.get("/workspace", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const updated = await hydrateHcadIfStale(workspace);
    if (updated) await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);
    return c.json(buildWorkspaceResponse(workspace, ctx));
  });

  r.post("/workspace/claim", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const b = (await c.req.json().catch(() => ({}))) as {
      record_id?: string;
      name?: string;
      address?: string;
      asset_class?: string;
      building_sf?: number;
      market_value_dollars?: number;
    };
    const rid = (b.record_id ?? "").trim();
    if (!rid) return c.json({ ok: false, error: "record_id is required" }, 400);

    const existing = workspace.properties.find((p) => p.parcel_record_id === rid && p.address === b.address);
    if (existing) return c.json({ ok: true, already_claimed: true, workspace: buildWorkspaceResponse(workspace, ctx) });

    const live = await fetchLiveHcadParcel(rid);
    const liveP = live?.parcel;
    const latestRoll = live?.hcad_live?.latest_value ?? b.market_value_dollars ?? 8500000;
    const sf = Number(liveP?.building_area_sf || b.building_sf || 45000);
    const newProp: OwnerProperty = {
      id: `prop_${Date.now()}`,
      parcel_record_id: rid,
      name: b.name || liveP?.address || `Claimed Asset (${rid})`,
      address: b.address || liveP?.address || rid,
      city: liveP?.city ? `${liveP.city}, TX` : "Houston, TX",
      county: liveP?.county_name || "Harris",
      submarket: `${liveP?.county_name || "Harris"} County`,
      asset_class: (b.asset_class || liveP?.property_type || "Commercial").replace(/_/g, " "),
      building_sf: Math.max(1000, sf),
      occupied_sf: Math.round(Math.max(1000, sf) * 0.92),
      market_value_cents: Math.round(Number(latestRoll) * 100),
      debt_balance_cents: Math.round(Number(latestRoll) * 55),
      annual_opex_cents: Math.round(Math.max(1000, sf) * 425),
      tax_rate_pct: 2.31,
      tax_status: "Monitoring 2026",
      hcad_live: live?.hcad_live,
    };
    workspace.properties.unshift(newProp);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);
    return c.json({ ok: true, claimed_property: newProp, workspace: buildWorkspaceResponse(workspace, ctx) }, 201);
  });

  r.post("/workspace/leases", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const b = (await c.req.json().catch(() => ({}))) as {
      property_id?: string;
      tenant_name?: string;
      suite_label?: string;
      rentable_sf?: number;
      lease_type?: "NNN" | "FSG" | "Modified Gross";
      commencement_on?: string;
      expiration_on?: string;
      monthly_rent_dollars?: number;
      cam_cap_pct?: number;
    };
    const prop = workspace.properties.find((p) => p.id === b.property_id) ?? workspace.properties[0];
    if (!prop) return c.json({ ok: false, error: "Claim or add a property first" }, 400);
    const tenant = (b.tenant_name ?? "").trim();
    if (!tenant) return c.json({ ok: false, error: "tenant_name is required" }, 400);

    const sf = Math.max(500, Number(b.rentable_sf || 12000));
    const monthlyCents = Math.round(Math.max(500, Number(b.monthly_rent_dollars || 24000)) * 100);
    const newLease: OwnerLease = {
      id: `l_${Date.now()}`,
      lease_record_id: mintRecordId("lease"),
      property_id: prop.id,
      tenant_name: tenant,
      suite_label: (b.suite_label || "Suite 200").trim(),
      rentable_sf: sf,
      lease_type: b.lease_type || "NNN",
      commencement_on: b.commencement_on || "2026-01-01",
      expiration_on: b.expiration_on || "2031-12-31",
      next_option_notice_on: "2031-03-31",
      base_rent_cents_mo: monthlyCents,
      security_deposit_cents: monthlyCents * 2,
      billed_ytd_cents: monthlyCents * 12,
      collected_ytd_cents: monthlyCents * 12,
      pro_rata_share_bps: Math.min(10000, Math.round((sf / Math.max(1, prop.building_sf)) * 10000)),
      cam_cap_pct_bps: Math.round(Number(b.cam_cap_pct ?? 5) * 100),
      source_ref: "Owner OS Entry · Verified",
      status: "active",
    };
    workspace.leases.unshift(newLease);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);
    return c.json({ ok: true, lease: newLease, workspace: buildWorkspaceResponse(workspace, ctx) }, 201);
  });

  r.post("/workspace/payments", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const b = (await c.req.json().catch(() => ({}))) as { lease_id?: string; amount_cents?: number };
    const lease = workspace.leases.find((l) => l.id === b.lease_id || l.lease_record_id === b.lease_id);
    if (!lease) return c.json({ ok: false, error: "Lease not found" }, 404);
    const amt = Math.max(0, Math.round(Number(b.amount_cents || 0)));
    lease.collected_ytd_cents += amt;
    if (lease.collected_ytd_cents > lease.billed_ytd_cents) {
      lease.billed_ytd_cents = lease.collected_ytd_cents;
    }
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);
    return c.json({ ok: true, lease, workspace: buildWorkspaceResponse(workspace, ctx) });
  });

  // ---- Deterministic CAM / NNN Reconciliation Engine (@factlot/calc) ----
  r.post("/cam/reconcile", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as {
      year?: number;
      pro_rata_share?: number;
      actual_occupancy?: number;
      cap_rate?: number;
      prior_year_controllable_share?: number;
      admin_fee_rate?: number;
      estimates_paid?: number;
      expenses?: {
        taxes?: number;
        insurance?: number;
        utilities?: number;
        janitorial?: number;
        repairs?: number;
        management?: number;
      };
    };
    const ex = b.expenses ?? {};
    const share = Math.min(1, Math.max(0.001, Number(b.pro_rata_share ?? 0.34)));
    const actualOcc = Math.min(1, Math.max(0.5, Number(b.actual_occupancy ?? 0.88)));
    const capRate = Math.max(0, Number(b.cap_rate ?? 0.05));
    const adminRate = Math.max(0, Number(b.admin_fee_rate ?? 0.1));
    const estimates = Math.max(0, Number(b.estimates_paid ?? 92000));

    const calc = camReconciliation({
      year: Number(b.year ?? 2026),
      pro_rata_share: share,
      expenses: [
        { category: "Property Taxes", amount: Number(ex.taxes ?? 145000), controllable: false, recoverable: true, variable: false, admin_fee_applies: false },
        { category: "Property Insurance", amount: Number(ex.insurance ?? 48000), controllable: false, recoverable: true, variable: false, admin_fee_applies: false },
        { category: "Utilities", amount: Number(ex.utilities ?? 62000), controllable: false, recoverable: true, variable: true, admin_fee_applies: true },
        { category: "Janitorial & Porter", amount: Number(ex.janitorial ?? 54000), controllable: true, recoverable: true, variable: true, admin_fee_applies: true },
        { category: "Repairs, HVAC & Landscaping", amount: Number(ex.repairs ?? 72000), controllable: true, recoverable: true, variable: false, admin_fee_applies: true },
        { category: "Property Management", amount: Number(ex.management ?? 42000), controllable: true, recoverable: true, variable: true, admin_fee_applies: false },
      ],
      gross_up: { actual_occupancy: actualOcc, target_occupancy: 0.95 },
      structure: { type: "net" },
      cap: {
        method: "year_over_year",
        rate: capRate,
        reference_amount: Number(b.prior_year_controllable_share ?? Math.round(share * 155000)),
      },
      admin_fee: { rate: adminRate, applied: "after_cap", capped: false },
      estimates_paid: estimates,
    });

    return c.json({
      ok: true,
      formula: `${calc.formula.id}@${calc.formula.version}`,
      result: calc.value,
      steps: calc.steps,
      warnings: calc.warnings,
    });
  });

  // ---- Texas Statutory Protest & Equity Readiness Check ----
  r.post("/tax/protest-check", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as {
      tax_year?: number;
      notice_delivered_date?: string;
      assessed_value?: number;
      effective_tax_rate_pct?: number;
      peer_median_psf?: number;
      building_sf?: number;
    };
    const taxYear = Number(b.tax_year ?? 2026);
    const noticeDate = b.notice_delivered_date || "2026-04-28";
    const outcome = await runToolAsync("rules_tx_property_tax_protest_deadline", {
      tax_year: taxYear,
      notice_delivered_date: noticeDate,
    });
    const assessed = Number(b.assessed_value ?? 16800000);
    const taxRate = Number(b.effective_tax_rate_pct ?? 2.34) / 100;
    const estAnnualTax = Math.round(assessed * taxRate);
    const peerTarget = b.peer_median_psf && b.building_sf ? Math.round(b.peer_median_psf * b.building_sf) : null;
    const potentialTaxDelta = peerTarget && assessed > peerTarget ? Math.round((assessed - peerTarget) * taxRate) : null;

    return c.json({
      ok: true,
      deadline: outcome.ok ? outcome.result : null,
      estimated_annual_tax: estAnnualTax,
      peer_implied_value: peerTarget,
      potential_annual_tax_delta: potentialTaxDelta,
      notice: STATUTORY_NOTICES.texasTaxProtest,
    });
  });

  // ---- Certify RFC 6962 Merkle Custody Package from Owner Rent Roll / Estoppel ----
  r.post("/exchanges/certify", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const b = (await c.req.json().catch(() => ({}))) as {
      property_id?: string;
      kind?: "estoppel" | "rent_roll" | "expense_reconciliation";
      counterparty?: string;
    };
    const prop = workspace.properties.find((p) => p.id === b.property_id) ?? workspace.properties[0];
    if (!prop) return c.json({ ok: false, error: "Property not found" }, 404);
    const propLeases = workspace.leases.filter((l) => l.property_id === prop.id);
    const kind = b.kind || "rent_roll";
    const counterparty = (b.counterparty || "Buyer / Senior Lender Diligence Desk").trim();
    const asOf = new Date().toISOString().slice(0, 10);

    const facts = [
      { predicate: "parcel.record_id", subject: prop.name, value: prop.parcel_record_id, as_of: asOf },
      { predicate: "building.area_sf", subject: prop.name, value: prop.building_sf, as_of: asOf },
      { predicate: "portfolio.occupancy_sf", subject: prop.name, value: prop.occupied_sf, as_of: asOf },
      ...propLeases.map((l) => ({
        predicate: "lease.monthly_base_rent_cents",
        subject: `${l.tenant_name} (${l.lease_record_id})`,
        value: l.base_rent_cents_mo,
        expiration: l.expiration_on,
        source: l.source_ref,
      })),
    ];

    const leaves = facts.map((f) => leafHash(f));
    const root = merkleRoot(leaves);
    const digest = factlotDigest("factPackage", {
      kind,
      property_id: prop.id,
      parcel_record_id: prop.parcel_record_id,
      as_of: asOf,
      merkle_root: root,
      fact_count: facts.length,
    });

    const item: CertifiedCustodyItem = {
      id: `pkg_${Date.now().toString(36)}`,
      kind,
      property_id: prop.id,
      property_name: prop.name,
      title: `${kind === "estoppel" ? "Tenant Estoppel" : kind === "expense_reconciliation" ? "CAM Reconciliation" : "Certified Rent Roll"} — ${prop.name}`,
      counterparty,
      merkle_root: root,
      package_digest: digest,
      fact_count: facts.length,
      status: "certified",
      created_at: new Date().toISOString(),
    };
    workspace.custody.unshift(item);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);

    // Also persist to cross-stakeholder app.custody_exchanges so Tenant, Lender, Investor & Attorney desks can verify & rely live!
    const shareToken = `tok_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        await db.query(
          `INSERT INTO app.custody_exchanges
            (id, org_id, property_id, property_name, parcel_record_id, kind, title,
             counterparty_name, tenant_name, lease_record_id, facts, merkle_root,
             package_digest, share_token, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,'sent_to_counterparty')
           ON CONFLICT (id) DO NOTHING`,
          [
            item.id,
            ctx.orgId,
            prop.id,
            prop.name,
            prop.parcel_record_id,
            kind,
            item.title,
            counterparty,
            propLeases[0]?.tenant_name ?? counterparty,
            propLeases[0]?.lease_record_id ?? null,
            JSON.stringify(facts),
            root,
            digest,
            shareToken,
          ],
        );
      }).catch(() => {});
    }

    return c.json({ ok: true, custody_package: { ...item, share_token: shareToken }, facts, workspace: buildWorkspaceResponse(workspace, ctx) }, 201);
  });

  // ---- Cross-Stakeholder Bridge: Owner OS -> Broker Deal OS Mandate ----
  r.get("/mandates", async (c) => {
    const { workspace } = await loadOwnerWs(c);
    return c.json({ ok: true, mandates: workspace.mandates });
  });

  r.post("/mandates/publish", async (c) => {
    const { ctx, workspace } = await loadOwnerWs(c);
    const b = (await c.req.json().catch(() => ({}))) as {
      property_id?: string;
      mandate_type?: "Leasing Exclusive" | "Investment Disposition" | "Refinance Advisory";
      target_volume?: number;
      fee_pct?: number;
      target_brokerage?: string;
      notes?: string;
    };
    const prop = workspace.properties.find((p) => p.id === b.property_id) ?? workspace.properties[0];
    if (!prop) return c.json({ ok: false, error: "Property not found" }, 404);

    const ws = buildWorkspaceResponse(workspace, ctx);
    const enriched = ws.properties.find((p) => p.id === prop.id)!;
    const mandateType = b.mandate_type || "Investment Disposition";
    const volume = Number(b.target_volume || Math.round(prop.market_value_cents / 100));
    const feePct = Number(b.fee_pct ?? (mandateType === "Leasing Exclusive" ? 4.0 : 2.0));
    const mandate: OwnerBrokerMandate = {
      id: `mnd_${Date.now()}`,
      property_id: prop.id,
      parcel_record_id: prop.parcel_record_id,
      title: `${prop.name} — ${mandateType}`,
      submarket: prop.submarket,
      asset_class: prop.asset_class,
      mandate_type: mandateType,
      volume,
      fee: Math.round((volume * feePct) / 100),
      noi_annual: Math.round(enriched.annual_noi_cents / 100),
      walt_years: ws.summary.walt_area_years,
      stage: "prospecting",
      created_at: new Date().toISOString(),
    };
    workspace.mandates.unshift(mandate);
    await saveWorkspaceState(opts.appPool, ctx.orgId, "owner", workspace);

    if (opts.appPool) {
      const explicitBrokerOrgId =
        typeof (b as Record<string, unknown>).broker_org_id === "string" &&
        /^[0-9a-f-]{36}$/i.test(String((b as Record<string, unknown>).broker_org_id))
          ? String((b as Record<string, unknown>).broker_org_id)
          : ctx.isDemo
            ? DEMO_BROKER_ORG_ID
            : null;
      await withOrg(opts.appPool, ctx.orgId, async (client) => {
        await client.query(
          `INSERT INTO app.owner_mandates
            (org_id, broker_org_id, property_id, property_name, record_id, mandate_type, target_brokerage,
             title, submarket, asset_class, owner_org_name, volume_cents, fee_cents, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            ctx.orgId,
            explicitBrokerOrgId,
            prop.id,
            prop.name,
            prop.parcel_record_id,
            mandateType,
            b.target_brokerage || "Bayou Commercial Partners",
            mandate.title,
            prop.submarket,
            prop.asset_class,
            workspace.orgName,
            Math.round(mandate.volume * 100),
            Math.round(mandate.fee * 100),
            b.notes || null,
          ],
        );
      }).catch(() => {});
    }

    return c.json({ ok: true, mandate, workspace: buildWorkspaceResponse(workspace, ctx) }, 201);
  });

  // =========================================================================
  // AUTHENTICATED POSTGRESQL 17 RLS ROUTES (Production Multi-Tenant Persistence)
  // =========================================================================

  r.get("/portfolio", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "owner.portfolio.read")) return c.json({ ok: false, error: "Forbidden" }, 403);

    const data = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const props = await db.query(
        `SELECT p.*,
                (SELECT count(*)::int FROM app.leases l WHERE l.property_id = p.id AND l.status = 'active' AND l.archived_at IS NULL) AS active_leases,
                (SELECT coalesce(sum(l.base_rent_cents_mo), 0)::bigint FROM app.leases l WHERE l.property_id = p.id AND l.status = 'active' AND l.archived_at IS NULL) AS monthly_base_rent_cents,
                (SELECT coalesce(sum(ch.amount_cents), 0)::bigint FROM app.lease_charges ch JOIN app.leases l ON l.id = ch.lease_id WHERE l.property_id = p.id AND ch.archived_at IS NULL) AS total_billed_cents,
                (SELECT coalesce(sum(pm.amount_cents), 0)::bigint FROM app.lease_payments pm JOIN app.leases l ON l.id = pm.lease_id WHERE l.property_id = p.id AND pm.archived_at IS NULL) AS total_collected_cents
           FROM app.properties p
          WHERE p.archived_at IS NULL
          ORDER BY p.created_at DESC LIMIT 100`,
      );
      return props.rows;
    });
    return c.json({ ok: true, portfolio: data });
  });

  r.post("/leases", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "owner.rent_ledger.write")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const b = (await c.req.json()) as Record<string, unknown>;
    const leaseRid = mintRecordId("lease");
    const lease = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `INSERT INTO app.leases
          (org_id, lease_record_id, property_id, space_id, tenant_name, suite_label, rentable_sf, lease_type, commencement_on, expiration_on, base_rent_cents_mo, security_deposit_cents, pro_rata_share_bps, cam_cap_pct_bps, cam_cap_kind, source_document_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         RETURNING *`,
        [
          ctx.auth.orgId,
          leaseRid,
          b.property_id,
          b.space_id ?? null,
          b.tenant_name,
          b.suite_label ?? null,
          b.rentable_sf ?? null,
          b.lease_type ?? "nnn",
          b.commencement_on,
          b.expiration_on,
          b.base_rent_cents_mo,
          b.security_deposit_cents ?? 0,
          b.pro_rata_share_bps ?? null,
          b.cam_cap_pct_bps ?? null,
          b.cam_cap_kind ?? null,
          b.source_document_id ?? null,
          ctx.auth.userId,
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, lease }, 201);
  });

  r.get("/leases/:id/ledger", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "owner.rent_ledger.read")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const leaseId = c.req.param("id");
    const ledger = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const lease = (await db.query("SELECT * FROM app.leases WHERE id = $1 AND archived_at IS NULL", [leaseId])).rows[0];
      if (!lease) return null;
      const [steps, charges, payments] = await Promise.all([
        db.query("SELECT * FROM app.lease_rent_steps WHERE lease_id = $1 AND archived_at IS NULL ORDER BY starts_on", [leaseId]),
        db.query("SELECT * FROM app.lease_charges WHERE lease_id = $1 AND archived_at IS NULL ORDER BY due_date DESC", [leaseId]),
        db.query("SELECT * FROM app.lease_payments WHERE lease_id = $1 AND archived_at IS NULL ORDER BY received_on DESC", [leaseId]),
      ]);
      const billed = charges.rows.reduce((s, x) => s + Number(x.amount_cents), 0);
      const paid = payments.rows.reduce((s, x) => s + Number(x.amount_cents), 0);
      return {
        lease,
        rent_steps: steps.rows,
        charges: charges.rows,
        payments: payments.rows,
        balance_cents: billed - paid,
        billed_cents: billed,
        paid_cents: paid,
      };
    });
    if (!ledger) return c.json({ ok: false, error: "Lease not found" }, 404);
    return c.json({ ok: true, ledger });
  });

  r.post("/tax-files", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "owner.portfolio.write")) return c.json({ ok: false, error: "Forbidden" }, 403);
    const b = (await c.req.json()) as {
      property_id: string;
      parcel_record_id?: string;
      tax_year: number;
      notice_value_cents?: number;
      notice_date?: string;
      comp_record_ids?: string[];
    };

    let protestDeadline: string | null = null;
    if (b.notice_date) {
      const outcome = await runToolAsync("rules_tx_property_tax_protest_deadline", {
        tax_year: b.tax_year,
        notice_delivered_date: b.notice_date,
      });
      if (outcome.ok) {
        const val = outcome.result as { value?: { deadline?: string } };
        protestDeadline = val?.value?.deadline ?? null;
      }
    }

    const tf = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `INSERT INTO app.tax_files (org_id, property_id, parcel_record_id, tax_year, notice_value_cents, notice_date, protest_deadline_on, comp_record_ids, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (org_id, property_id, tax_year) DO UPDATE
           SET notice_value_cents = EXCLUDED.notice_value_cents,
               notice_date = EXCLUDED.notice_date,
               protest_deadline_on = EXCLUDED.protest_deadline_on,
               comp_record_ids = EXCLUDED.comp_record_ids,
               updated_at = now()
         RETURNING *`,
        [
          ctx.auth.orgId,
          b.property_id,
          b.parcel_record_id ?? null,
          b.tax_year,
          b.notice_value_cents ?? null,
          b.notice_date ?? null,
          protestDeadline,
          b.comp_record_ids ?? [],
          ctx.auth.userId,
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, tax_file: tf, notice: STATUTORY_NOTICES.texasTaxProtest }, 201);
  });

  r.post("/exchanges/send", async (c) => {
    const ctx = await requireAuth(c);
    if ("error" in ctx) return ctx.error;
    if (!hasPermission(ctx.auth.role, "exchange.send")) {
      return c.json({ ok: false, error: "Your role may prepare exchanges but cannot send certified packages" }, 403);
    }
    const b = (await c.req.json()) as {
      kind: "estoppel" | "rent_roll" | "expense_reconciliation" | "fact_confirmation";
      property_id?: string;
      lease_id?: string;
      deal_id?: string;
      title: string;
      counterparty_label: string;
      as_of: string;
      facts: unknown[];
      documents?: unknown[];
    };

    const pkgOutcome = await runToolAsync("fact_package_create", {
      title: b.title,
      as_of: b.as_of,
      facts: b.facts,
      documents: b.documents ?? [],
    });
    if (!pkgOutcome.ok) {
      return c.json({ ok: false, error: `Invalid fact package: ${pkgOutcome.error.message}` }, 400);
    }
    const pkgResult = pkgOutcome.result as { package?: Record<string, unknown>; digest?: string };
    const pkg = pkgResult.package ?? pkgResult;
    const digest = String((pkg as { digest?: string }).digest ?? pkgResult.digest ?? factlotDigest("factPackage", pkg));

    const exRes = await fetch(`${custodyUrl}/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "send",
        kind: b.kind,
        title: b.title,
        counterparty: b.counterparty_label,
        package: pkg,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const exBody = (await exRes.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { id?: string; counterparty_url?: string; relier_url?: string };
      error?: string;
    };
    if (!exRes.ok || !exBody.ok || !exBody.result?.id) {
      return c.json(
        { ok: false, error: `Custody exchange refused package: ${exBody.error ?? `HTTP ${exRes.status}`}` },
        502,
      );
    }

    const link = await withOrg(ctx.pool, ctx.auth.orgId, async (db) => {
      const res = await db.query(
        `INSERT INTO app.exchange_links
          (org_id, property_id, lease_id, deal_id, kind, custody_package_id, package_digest, counterparty_label, status, counterparty_url_path, relier_url_path, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'sent',$9,$10,$11)
         RETURNING *`,
        [
          ctx.auth.orgId,
          b.property_id ?? null,
          b.lease_id ?? null,
          b.deal_id ?? null,
          b.kind,
          exBody.result!.id,
          digest,
          b.counterparty_label,
          exBody.result!.counterparty_url ?? null,
          exBody.result!.relier_url ?? null,
          ctx.auth.userId,
        ],
      );
      await db.query(
        `INSERT INTO app.activity_log (org_id, actor_type, actor_user_id, entity_kind, entity_id, action, after_json, event_digest)
         VALUES ($1,'user',$2,'exchange',$3,'exchange.sent',$4,$5)`,
        [
          ctx.auth.orgId,
          ctx.auth.userId,
          res.rows[0]!.id,
          JSON.stringify({ custody_package_id: exBody.result!.id, kind: b.kind }),
          factlotDigest("auditEvent", { action: "exchange.sent", package_id: exBody.result!.id }),
        ],
      );
      return res.rows[0];
    });

    return c.json({ ok: true, exchange_link: link, custody: exBody.result }, 201);
  });

  return r;
}
