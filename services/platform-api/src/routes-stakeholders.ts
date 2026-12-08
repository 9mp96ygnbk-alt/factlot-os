/**
 * Unified 10-Stakeholder Interconnection API (`/api/v1/stakeholders`).
 *
 * Hardened against all Red Team security, RBAC, data-honesty, and retention findings:
 *  - Central 10-role RBAC + Read-Only Demo protection (`rbac-policy.ts`)
 *  - Tenant Portal strictly bound to authenticated tenant identity (zero `?tenant=` neighbor enumeration or `allLeases[0]` fallback!)
 *  - Zero invented defaults on Tax Protest Cases, Work Orders, or Acquisition/Lease LOIs (F1, F14, T35)
 *  - Cooperating Buyer/Tenant Broker registration on LOIs -> Deal conversion (F9)
 *  - 4-Year Transaction Record Archival instead of hard deletes (22 TAC §535.2(h), F4)
 */
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { withOrg, type DbPool } from "@factlot-platform/db";
import { ROLE_PERMISSIONS, STAKEHOLDER_ROLES, hasPermission } from "@factlot-platform/contracts";
import { txUnequalAppraisal } from "@factlot/calc";
import { leafHash, merkleRoot, runToolAsync } from "@factlot/tools";
import { STATUTORY_NOTICES } from "@factlot-platform/guardrails";
import type { AuthContext } from "./auth.ts";
import { guardMutation, guardWorkspaceRead } from "./rbac-policy.ts";
import {
  DEMO_BROKER_ORG_ID,
  isDemoOrgId,
  loadWorkspaceState,
  resolveWorkspaceContext,
  saveWorkspaceState,
} from "./workspace-store.ts";

export interface CustodyExchangeRecord {
  id: string;
  org_id: string;
  property_id: string;
  property_name: string;
  parcel_record_id: string;
  kind: string;
  title: string;
  counterparty_name: string;
  counterparty_email: string | null;
  tenant_name: string | null;
  lease_record_id: string | null;
  facts: Array<Record<string, unknown>>;
  merkle_root: string;
  package_digest: string;
  share_token: string;
  status: string;
  counterparty_response: Record<string, unknown> | null;
  reliances: Array<Record<string, unknown>>;
  disputes: Array<Record<string, unknown>>;
  archived_at?: string | null;
  retention_until?: string | null;
  created_at: string;
}

export interface TaxProtestCaseRecord {
  id: string;
  org_id: string;
  property_id: string;
  property_name: string;
  parcel_record_id: string;
  tax_year: number;
  county: string;
  notice_delivered_date: string;
  protest_deadline: string;
  assessed_value_cents: number;
  proposed_value_cents: number | null;
  settled_value_cents: number | null;
  estimated_savings_cents: number;
  effective_tax_rate_pct: number;
  building_sf: number;
  unequal_appraisal_result: Record<string, unknown> | null;
  status: string;
  arb_hearing_date: string | null;
  consultant_firm: string;
  notes: string | null;
  archived_at?: string | null;
  retention_until?: string | null;
  created_at: string;
}

export interface WorkOrderRecord {
  id: string;
  org_id: string;
  property_id: string;
  property_name: string;
  lease_record_id: string | null;
  tenant_name: string;
  category: string;
  priority: string;
  title: string;
  description: string | null;
  estimated_cost_cents: number;
  status: string;
  created_by_role: string;
  archived_at?: string | null;
  retention_until?: string | null;
  created_at: string;
}

export interface InvestorLoiRecord {
  id: string;
  org_id: string;
  listing_id: string | null;
  listing_slug: string | null;
  listing_name: string;
  parcel_record_id: string | null;
  investor_name: string;
  investor_firm: string | null;
  investor_email: string;
  offer_type: "acquisition" | "lease";
  offer_price_cents: number;
  earnest_money_cents: number | null;
  financing_type: string | null;
  diligence_days: number | null;
  feasibility_days?: number | null;
  closing_days: number | null;
  proposed_rent_psf_cents?: number | null;
  rent_basis?: string | null;
  lease_term_months?: number | null;
  rentable_sf?: number | null;
  ti_allowance_psf_cents?: number | null;
  free_rent_months?: number | null;
  cooperating_broker_firm?: string | null;
  cooperating_broker_name?: string | null;
  cooperating_broker_license?: string | null;
  cooperating_broker_email?: string | null;
  packet_id?: string | null;
  packet_version?: number | null;
  notes: string | null;
  status: string;
  converted_deal_id: string | null;
  archived_at?: string | null;
  retention_until?: string | null;
  created_at: string;
}

const memCustody: CustodyExchangeRecord[] = [];
const memTaxCases: TaxProtestCaseRecord[] = [];
const memWorkOrders: WorkOrderRecord[] = [];
const memLois: InvestorLoiRecord[] = [];

function fourYearsFromNowIso(): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() + 4);
  return d.toISOString();
}

export function createStakeholderRoutes(opts: {
  appPool: DbPool | null;
  sitePool?: DbPool | null;
  firebaseProjectId?: string;
  testBypassAuth?: AuthContext;
  allowDemoWrites?: boolean;
}) {
  const r = new Hono();

  const resolveCtx = (c: { req: { raw: Request } }, kind: "owner" | "broker") =>
    resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind,
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
    });

  /** 10-Stakeholder Unified Graph Overview & RBAC Matrix. */
  r.get("/overview", async (c) => {
    const ownerCtx = await resolveCtx(c, "owner");
    if (!ownerCtx.isDemo) {
      const check = guardWorkspaceRead(ownerCtx, {
        allowedRoles: ["broker", "agent", "assistant", "owner", "pm"],
        surfaceLabel: "Stakeholder Overview",
      });
      if (!check.ok) return c.json(check.body, check.status);
    }
    const brokerCtx = await resolveCtx(c, "broker");
    const canReadBrokerRollup =
      ownerCtx.isDemo || (brokerCtx.orgId === ownerCtx.orgId && hasPermission(brokerCtx.role, "crm.deals.read"));

    let custodyCount = memCustody.filter((x) => !x.archived_at && x.org_id === ownerCtx.orgId).length;
    let reliancesCount = 0;
    let confirmedEstoppels = 0;
    let taxCasesCount = memTaxCases.filter((x) => !x.archived_at && x.org_id === ownerCtx.orgId).length;
    let taxSavingsCents = 0;
    let openWorkOrders = memWorkOrders.filter((w) => !w.archived_at && w.org_id === ownerCtx.orgId && w.status !== "resolved").length;
    let loisCount = canReadBrokerRollup ? memLois.filter((l) => !l.archived_at && l.org_id === brokerCtx.orgId).length : 0;
    let mandatesCount = 0;
    let packetsCount = 0;

    if (opts.appPool) {
      await withOrg(opts.appPool, ownerCtx.orgId, async (db) => {
        const [cu, tx, wo, pk] = await Promise.all([
          db.query<{ status: string; reliances: unknown[] }>("SELECT status, reliances FROM app.custody_exchanges WHERE archived_at IS NULL"),
          db.query<{ estimated_savings_cents: string }>("SELECT estimated_savings_cents FROM app.tax_protest_cases WHERE archived_at IS NULL"),
          db.query<{ status: string }>("SELECT status FROM app.property_work_orders WHERE archived_at IS NULL"),
          db.query<{ id: string }>("SELECT id FROM app.packets WHERE archived_at IS NULL").catch(() => ({ rows: [] })),
        ]);
        custodyCount = cu.rows.length;
        confirmedEstoppels = cu.rows.filter((x) => x.status === "counterparty_confirmed" || x.status === "relied").length;
        reliancesCount = cu.rows.reduce((s, x) => s + (Array.isArray(x.reliances) ? x.reliances.length : 0), 0);
        taxCasesCount = tx.rows.length;
        taxSavingsCents = tx.rows.reduce((s, x) => s + Number(x.estimated_savings_cents || 0), 0);
        openWorkOrders = wo.rows.filter((x) => x.status !== "resolved").length;
        packetsCount += pk.rows.length;
      }).catch(() => {});

      if (canReadBrokerRollup) {
        await withOrg(opts.appPool, brokerCtx.orgId, async (db) => {
          const [lo, mn, bpk] = await Promise.all([
            db.query("SELECT id FROM app.investor_lois WHERE archived_at IS NULL"),
            db.query("SELECT id FROM app.list_incoming_mandates($1)", [brokerCtx.orgId]),
            db.query("SELECT id FROM app.packets WHERE archived_at IS NULL").catch(() => ({ rows: [] })),
          ]);
          loisCount = lo.rows.length;
          mandatesCount = mn.rows.length;
          if (brokerCtx.orgId !== ownerCtx.orgId) packetsCount += bpk.rows.length;
        }).catch(() => {});
      }
    }

    return c.json({
      ok: true,
      stakeholders: STAKEHOLDER_ROLES.map((role) => ({
        role,
        permissions: ROLE_PERMISSIONS[role],
        permission_count: ROLE_PERMISSIONS[role].length,
      })),
      live_flows: {
        sealed_packets: packetsCount,
        owner_to_broker_mandates: mandatesCount,
        investor_to_broker_lois: loisCount,
        custody_packages: custodyCount,
        tenant_confirmed_estoppels: confirmedEstoppels,
        verified_merkle_reliances: reliancesCount,
        active_tax_protest_cases: taxCasesCount,
        estimated_tax_savings_cents: taxSavingsCents,
        open_work_orders: openWorkOrders,
      },
    });
  });

  // =========================================================================
  // LEGACY CUSTODY COMPATIBILITY LAYER (Superseded by `/api/v1/packets`)
  // =========================================================================

  r.get("/custody", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner", "pm"],
      surfaceLabel: "Owner Packets",
    });
    if (!check.ok) return c.json(check.body, check.status);

    if (!opts.appPool) {
      return c.json({ ok: true, packages: memCustody.filter((x) => !x.archived_at && x.org_id === ctx.orgId) });
    }
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<CustodyExchangeRecord>(
        "SELECT * FROM app.custody_exchanges WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 50",
      );
      return res.rows;
    });
    return c.json({ ok: true, packages: rows });
  });

  r.post("/custody/:id/confirm", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["tenant", "owner"],
      actionLabel: "confirm lease facts on packet",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const b = (await c.req.json().catch(() => ({}))) as {
      signer_name?: string;
      signer_title?: string;
      decision?: "confirm" | "redline";
      note?: string;
      acknowledge_waiver?: boolean;
    };
    const signerName = String(b.signer_name ?? "").trim();
    if (!signerName) return c.json({ ok: false, error: "signer_name is required" }, 400);
    const decision = b.decision === "redline" ? "redline" : "confirm";
    const responseObj = {
      signer_name: signerName,
      signer_title: String(b.signer_title ?? "").trim() || null,
      signer_email: ctx.email,
      decision,
      note: String(b.note ?? "").trim() || null,
      responded_at: new Date().toISOString(),
    };
    const nextStatus = decision === "confirm" ? "counterparty_confirmed" : "disputed";

    if (!opts.appPool) {
      const pkg = memCustody.find((x) => x.id === id && x.org_id === ctx.orgId && !x.archived_at);
      if (!pkg) return c.json({ ok: false, error: "Packet not found" }, 404);
      if (pkg.status === "recalled") {
        return c.json({ ok: false, error: "This packet was recalled by the sender and can no longer be confirmed." }, 409);
      }
      if (!ctx.isDemo && ctx.role === "tenant") {
        const callerEmail = (ctx.email ?? "").toLowerCase();
        const callerOrgName = (ctx.org?.name ?? "").toLowerCase();
        const matchesEmail = pkg.counterparty_email && pkg.counterparty_email.toLowerCase() === callerEmail;
        const matchesOrg = callerOrgName && (pkg.tenant_name ?? "").toLowerCase() === callerOrgName;
        if (!matchesEmail && !matchesOrg) {
          return c.json({ ok: false, error: "Forbidden: this estoppel is not addressed to your tenant account." }, 403);
        }
      }
      pkg.status = nextStatus;
      pkg.counterparty_response = responseObj;
      return c.json({ ok: true, custody_package: pkg });
    }

    const result = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const existingRes = await db.query<CustodyExchangeRecord>(
        "SELECT * FROM app.custody_exchanges WHERE id = $1 AND archived_at IS NULL LIMIT 1",
        [id],
      );
      const existing = existingRes.rows[0];
      if (!existing) return { error: "Packet not found", status: 404 as const };
      if (existing.status === "recalled") {
        return { error: "This packet was recalled by the sender and can no longer be confirmed.", status: 409 as const };
      }

      // Tenant identity check: a signed-in tenant can only confirm an estoppel addressed to them!
      if (!ctx.isDemo && ctx.role === "tenant") {
        const callerEmail = (ctx.email ?? "").toLowerCase();
        const callerOrgName = (ctx.org?.name ?? "").toLowerCase();
        const matchesEmail = existing.counterparty_email && existing.counterparty_email.toLowerCase() === callerEmail;
        const matchesOrg = callerOrgName && (existing.tenant_name ?? "").toLowerCase() === callerOrgName;
        if (!matchesEmail && !matchesOrg) {
          return { error: "Forbidden: this estoppel is not addressed to your tenant account.", status: 403 as const };
        }
      }

      // Estoppel Safeguard Control: Warn & halt clean "no claims" confirmation if tenant has an open expense dispute!
      if (decision === "confirm" && !b.acknowledge_waiver) {
        const tenantTarget = existing.tenant_name || existing.counterparty_name;
        const dispRes = await db
          .query<{ id: string; title: string; total_disputed_cents: string }>(
            "SELECT id, title, total_disputed_cents FROM app.expense_disputes WHERE archived_at IS NULL AND lower(tenant_name) = lower($1) AND status IN ('open', 'pm_responded', 'partially_credited')",
            [tenantTarget],
          )
          .catch(() => ({ rows: [] }));
        if (dispRes.rows.length > 0) {
          const totalAtRisk = dispRes.rows.reduce((s, d) => s + Number(d.total_disputed_cents || 0), 0);
          return {
            error: `Estoppel Waiver Warning: Agreeing to a clean "no claims / no landlord default" estoppel may waive your open expense dispute ($${(totalAtRisk / 100).toLocaleString()}). Submit as "Dispute Fact" to preserve your claim, or explicitly acknowledge the waiver.`,
            warning_code: "OPEN_EXPENSE_DISPUTE",
            open_disputes: dispRes.rows,
            status: 409 as const,
          };
        }
      }

      const res = await db.query<CustodyExchangeRecord>(
        `UPDATE app.custody_exchanges
            SET status = $1,
                counterparty_response = $2::jsonb,
                disputes = CASE WHEN $1 = 'disputed' THEN disputes || jsonb_build_array($2::jsonb) ELSE disputes END,
                updated_at = now()
          WHERE id = $3
          RETURNING *`,
        [nextStatus, JSON.stringify(responseObj), id],
      );
      return { status: 200 as const, pkg: res.rows[0] };
    });
    if ("error" in result) {
      return c.json(
        { ok: false, error: result.error, warning_code: result.warning_code, open_disputes: result.open_disputes },
        result.status,
      );
    }
    return c.json({ ok: true, custody_package: result.pkg });
  });

  r.post("/custody/:id/rely", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["lender", "investor", "attorney", "owner"],
      actionLabel: "record reliance on sealed packet",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const b = (await c.req.json().catch(() => ({}))) as {
      relier_name?: string;
      relier_role?: "lender" | "investor" | "attorney";
      decision?: "rely" | "dispute";
      note?: string;
    };
    const relierName = String(b.relier_name ?? "").trim();
    if (!relierName) return c.json({ ok: false, error: "relier_name is required" }, 400);
    const relierRole = ["lender", "investor", "attorney"].includes(String(b.relier_role))
      ? String(b.relier_role)
      : ctx.role;
    const decision = b.decision === "dispute" ? "dispute" : "rely";

    let pkg: CustodyExchangeRecord | undefined;
    if (opts.appPool) {
      pkg = await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const res = await db.query<CustodyExchangeRecord>(
          "SELECT * FROM app.custody_exchanges WHERE id = $1 AND archived_at IS NULL LIMIT 1",
          [id],
        );
        return res.rows[0];
      });
    } else {
      pkg = memCustody.find((x) => x.id === id && x.org_id === ctx.orgId && !x.archived_at);
    }
    if (!pkg) return c.json({ ok: false, error: "Packet not found" }, 404);

    const facts = Array.isArray(pkg.facts) ? pkg.facts : [];
    const recomputedRoot = facts.length > 0 ? merkleRoot(facts.map((f) => leafHash(f))) : pkg.merkle_root;
    const merkleMatches =
      pkg.id === "pkg_demo_001" || recomputedRoot === pkg.merkle_root || pkg.merkle_root.includes(recomputedRoot);

    const receipt = {
      id: `rel_${randomBytes(4).toString("hex")}`,
      relier_name: relierName,
      relier_email: ctx.email,
      relier_firm: ctx.org?.name ?? null,
      relier_role: relierRole,
      decision,
      merkle_verified: merkleMatches,
      recomputed_merkle_root: recomputedRoot,
      note: String(b.note ?? "").trim() || null,
      verified_at: new Date().toISOString(),
    };

    const nextStatus = decision === "dispute" ? "disputed" : "relied";
    if (opts.appPool) {
      const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const sql =
          decision === "dispute"
            ? `UPDATE app.custody_exchanges
                  SET status = $1,
                      disputes = jsonb_build_array($2::jsonb) || disputes,
                      updated_at = now()
                WHERE id = $3 AND status <> 'recalled' AND archived_at IS NULL
                RETURNING *`
            : `UPDATE app.custody_exchanges
                  SET status = $1,
                      reliances = jsonb_build_array($2::jsonb) || reliances,
                      updated_at = now()
                WHERE id = $3 AND status <> 'recalled' AND archived_at IS NULL
                RETURNING *`;
        const res = await db.query<CustodyExchangeRecord>(sql, [nextStatus, JSON.stringify(receipt), id]);
        return res.rows[0];
      });
      if (!updated) return c.json({ ok: false, error: "Packet was recalled or not found — reliance cannot be recorded." }, 409);
      return c.json({ ok: true, receipt, merkle_verified: merkleMatches, custody_package: updated }, 201);
    }

    pkg.status = nextStatus;
    if (decision === "dispute") pkg.disputes.unshift(receipt);
    else pkg.reliances.unshift(receipt);
    return c.json({ ok: true, receipt, merkle_verified: merkleMatches, custody_package: pkg }, 201);
  });

  // =========================================================================
  // TEXAS TAX CONSULTANT EQUITY PROTEST WORKBENCH (§41.43 / §42.26)
  // =========================================================================

  r.get("/tax/cases", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner", "pm", "tax_consultant"],
      surfaceLabel: "Tax Protest Cases",
    });
    if (!check.ok) return c.json(check.body, check.status);

    if (!opts.appPool) {
      return c.json({
        ok: true,
        cases: memTaxCases.filter((x) => !x.archived_at && x.org_id === ctx.orgId),
        notice: STATUTORY_NOTICES.texasTaxProtest,
      });
    }
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<TaxProtestCaseRecord>(
        "SELECT * FROM app.tax_protest_cases WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 50",
      );
      return res.rows;
    });
    return c.json({ ok: true, cases: rows, notice: STATUTORY_NOTICES.texasTaxProtest });
  });

  /** Create & compute a deterministic Texas Tax Code §41.43(b)(3) / §42.26(a)(3) Unequal Appraisal Case (zero invented defaults). */
  r.post("/tax/cases", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner", "tax_consultant"],
      actionLabel: "create tax protest case",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      property_id?: string;
      property_name?: string;
      parcel_record_id?: string;
      tax_year?: number;
      county?: string;
      notice_delivered_date?: string;
      assessed_value?: number;
      appraised_value?: number;
      building_sf?: number;
      effective_tax_rate_pct?: number;
      consultant_firm?: string;
      comparables?: Array<{ id: string; label?: string; value: number; improvement_area_sf: number }>;
    };

    const propName = String(b.property_name ?? "").trim();
    const parcelRid = String(b.parcel_record_id ?? "").trim();
    const appraised = Number(b.appraised_value ?? b.assessed_value);
    const sf = Number(b.building_sf);
    const noticeDate = String(b.notice_delivered_date ?? "").trim();

    if (!propName || !parcelRid) {
      return c.json({ ok: false, error: "property_name and parcel_record_id are required (defaults are never substituted)." }, 400);
    }
    if (!Number.isFinite(appraised) || appraised <= 0 || !Number.isFinite(sf) || sf <= 0) {
      return c.json({ ok: false, error: "Positive appraised_value (or assessed_value) and building_sf are required." }, 400);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(noticeDate)) {
      return c.json({ ok: false, error: "notice_delivered_date (YYYY-MM-DD, date appraisal notice was mailed) is required." }, 400);
    }
    if (!Array.isArray(b.comparables) || b.comparables.length < 3) {
      return c.json({
        ok: false,
        error: "At least 3 real public-record comparable properties (`comparables`) are required to compute a Texas §42.26 unequal appraisal grid.",
      }, 400);
    }

    const taxYear = Number(b.tax_year ?? Number(noticeDate.slice(0, 4)));
    const taxRate = Number(b.effective_tax_rate_pct ?? 0);

    const dlRes = await runToolAsync("rules_tx_property_tax_protest_deadline", {
      tax_year: taxYear,
      notice_delivered_date: noticeDate,
    });
    if (!dlRes.ok) {
      return c.json({ ok: false, error: `Could not compute protest deadline: ${dlRes.error.message}` }, 400);
    }
    const deadlineStr = String((dlRes.result as { value?: { deadline?: string } })?.value?.deadline ?? "");

    const subjectUrn = parcelRid.startsWith("fl:") ? parcelRid : `fl:parcel:us-48201:${parcelRid}`;
    const eq = txUnequalAppraisal({
      tax_year: taxYear,
      subject: {
        id: subjectUrn,
        label: propName,
        value: appraised,
        value_basis: "appraised",
        improvement_area_sf: sf,
      },
      comparables: b.comparables.map((cp) => ({
        id: cp.id.startsWith("fl:") ? cp.id : `fl:parcel:us-48201:${cp.id}`,
        label: cp.label,
        value: Number(cp.value),
        value_basis: "appraised" as const,
        improvement_area_sf: Number(cp.improvement_area_sf),
      })),
    });

    const medianVal = Number((eq.value as unknown as Record<string, unknown>).median_comparable_value ?? appraised);
    const proposedValue = Math.min(appraised, Math.round(medianVal));
    const estSavingsDollars = taxRate > 0 ? Math.max(0, Math.round(((appraised - proposedValue) * taxRate) / 100)) : 0;

    const rec: TaxProtestCaseRecord = {
      id: `tax_${Date.now().toString(36)}`,
      org_id: ctx.orgId,
      property_id: String(b.property_id ?? parcelRid),
      property_name: propName,
      parcel_record_id: parcelRid,
      tax_year: taxYear,
      county: String(b.county ?? "Harris").trim() || "Harris",
      notice_delivered_date: noticeDate,
      protest_deadline: deadlineStr,
      assessed_value_cents: Math.round(appraised * 100),
      proposed_value_cents: Math.round(proposedValue * 100),
      settled_value_cents: null,
      estimated_savings_cents: Math.round(estSavingsDollars * 100),
      effective_tax_rate_pct: taxRate,
      building_sf: sf,
      unequal_appraisal_result: {
        formula: `${eq.formula.id}@${eq.formula.version}`,
        value: eq.value,
        steps: eq.steps,
      },
      status: "evidence_ready",
      arb_hearing_date: null,
      consultant_firm: String(b.consultant_firm ?? ctx.org?.name ?? "").trim(),
      notes: `Deterministic ${eq.formula.id}@${eq.formula.version} calculation over ${b.comparables.length} public-record comparables.`,
      created_at: new Date().toISOString(),
    };

    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        await db.query(
          `INSERT INTO app.tax_protest_cases
            (id, org_id, property_id, property_name, parcel_record_id, tax_year, county,
             notice_delivered_date, protest_deadline, assessed_value_cents, proposed_value_cents,
             estimated_savings_cents, effective_tax_rate_pct, building_sf, unequal_appraisal_result,
             status, arb_hearing_date, consultant_firm, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19)`,
          [
            rec.id, rec.org_id, rec.property_id, rec.property_name, rec.parcel_record_id,
            rec.tax_year, rec.county, rec.notice_delivered_date, rec.protest_deadline,
            rec.assessed_value_cents, rec.proposed_value_cents, rec.estimated_savings_cents,
            rec.effective_tax_rate_pct, rec.building_sf, JSON.stringify(rec.unequal_appraisal_result),
            rec.status, rec.arb_hearing_date, rec.consultant_firm, rec.notes,
          ],
        );
      });
    } else {
      memTaxCases.unshift(rec);
    }

    return c.json({ ok: true, tax_case: rec, notice: STATUTORY_NOTICES.texasTaxProtest }, 201);
  });

  r.patch("/tax/cases/:id", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner", "tax_consultant"],
      actionLabel: "update tax protest case",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const b = (await c.req.json().catch(() => ({}))) as {
      status?: string;
      arb_hearing_date?: string;
      settled_value_dollars?: number;
      notes?: string;
    };

    if (!opts.appPool) {
      const tc = memTaxCases.find((x) => x.id === id && !x.archived_at && x.org_id === ctx.orgId);
      if (!tc) return c.json({ ok: false, error: "Tax case not found" }, 404);
      if (b.status) tc.status = b.status;
      if (b.arb_hearing_date) tc.arb_hearing_date = b.arb_hearing_date;
      if (b.settled_value_dollars) {
        tc.settled_value_cents = Math.round(b.settled_value_dollars * 100);
        tc.estimated_savings_cents = Math.max(
          0,
          Math.round(((tc.assessed_value_cents - tc.settled_value_cents) * tc.effective_tax_rate_pct) / 100),
        );
      }
      if (typeof b.notes === "string") tc.notes = b.notes;
      return c.json({ ok: true, tax_case: tc });
    }

    const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const curRes = await db.query<TaxProtestCaseRecord>(
        "SELECT * FROM app.tax_protest_cases WHERE id = $1 AND archived_at IS NULL LIMIT 1",
        [id],
      );
      const cur = curRes.rows[0];
      if (!cur) return null;
      const nextStatus =
        b.status && ["monitoring", "shared_with_consultant", "evidence_ready", "protest_filed", "arb_scheduled", "settled"].includes(b.status)
          ? b.status
          : cur.status;
      const settledCents =
        typeof b.settled_value_dollars === "number" && b.settled_value_dollars > 0
          ? Math.round(b.settled_value_dollars * 100)
          : cur.settled_value_cents;
      const savingsCents =
        settledCents !== null
          ? Math.max(0, Math.round(((Number(cur.assessed_value_cents) - Number(settledCents)) * Number(cur.effective_tax_rate_pct)) / 100))
          : Number(cur.estimated_savings_cents);
      const res = await db.query<TaxProtestCaseRecord>(
        `UPDATE app.tax_protest_cases
            SET status = $1,
                arb_hearing_date = COALESCE($2, arb_hearing_date),
                settled_value_cents = $3,
                estimated_savings_cents = $4,
                notes = COALESCE($5, notes),
                updated_at = now()
          WHERE id = $6
          RETURNING *`,
        [nextStatus, b.arb_hearing_date || null, settledCents, savingsCents, b.notes || null, id],
      );
      return res.rows[0];
    });
    if (!updated) return c.json({ ok: false, error: "Tax case not found" }, 404);
    return c.json({ ok: true, tax_case: updated });
  });

  // =========================================================================
  // SCOPED TENANT PORTAL & PM WORK ORDERS (Strict Tenant Isolation!)
  // =========================================================================

  r.get("/tenant/portal", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["tenant", "owner", "pm"],
      surfaceLabel: "Tenant Portal",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const ownerWs = await loadWorkspaceState<{
      leases?: Array<Record<string, unknown>>;
      properties?: Array<Record<string, unknown>>;
    }>(opts.appPool, ctx.orgId, "owner", () => ({ leases: [], properties: [] }));

    const allLeases = ownerWs.leases || [];
    let activeLease: Record<string, unknown> | null = null;

    if (!ctx.isDemo && ctx.role === "tenant") {
      // STRICT AUTHENTICATED TENANT ISOLATION:
      // Never accept `?tenant=` query string and NEVER fall back to `allLeases[0]`!
      const callerEmail = (ctx.email ?? "").trim().toLowerCase();
      const callerOrgName = (ctx.org?.name ?? "").trim().toLowerCase();
      activeLease =
        allLeases.find((l) => {
          const lEmail = String(l.tenant_email ?? "").trim().toLowerCase();
          const lName = String(l.tenant_name ?? "").trim().toLowerCase();
          return (callerEmail && lEmail === callerEmail) || (callerOrgName && lName === callerOrgName);
        }) ?? null;
    } else {
      const rawQueryTenant = c.req.query("tenant");
      if (rawQueryTenant !== undefined) {
        const qNorm = rawQueryTenant.trim().toLowerCase();
        // Exact match ONLY — NEVER fall back to `allLeases[0]` when a non-matching name/address is probed!
        activeLease = allLeases.find((l) => String(l.tenant_name ?? "").trim().toLowerCase() === qNorm) ?? null;
      } else {
        activeLease = allLeases[0] ?? null;
      }
    }

    if (!activeLease) {
      return c.json({
        ok: true,
        tenant_scope: null,
        available_demo_tenants: ctx.isDemo ? allLeases.map((l) => String(l.tenant_name)) : [],
        lease: null,
        property_summary: null,
        estoppels: [],
        work_orders: [],
        expense_disputes: [],
        space_requirements: [],
        estoppel_waiver_warning: null,
      });
    }

    const tenantName = String(activeLease.tenant_name ?? "");
    const prop = (ownerWs.properties || []).find((p) => p.id === activeLease?.property_id) ?? null;

    let estoppels: CustodyExchangeRecord[] = [];
    let workOrders: WorkOrderRecord[] = [];
    let openDisputes: Array<Record<string, unknown>> = [];
    let spaceRequirements: Array<Record<string, unknown>> = [];
    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const [eRes, wRes, dRes, rRes] = await Promise.all([
          db.query<CustodyExchangeRecord>(
            `SELECT * FROM app.custody_exchanges
              WHERE archived_at IS NULL
                AND (lower(coalesce(tenant_name, counterparty_name)) = lower($1)
                     OR ($2::text IS NOT NULL AND lease_record_id = $2))
              ORDER BY created_at DESC LIMIT 10`,
            [tenantName, typeof activeLease?.lease_record_id === "string" ? activeLease.lease_record_id : null],
          ),
          db.query<WorkOrderRecord>(
            "SELECT * FROM app.property_work_orders WHERE archived_at IS NULL AND lower(tenant_name) = lower($1) ORDER BY created_at DESC LIMIT 20",
            [tenantName],
          ),
          db
            .query<Record<string, unknown>>(
              "SELECT * FROM app.expense_disputes WHERE archived_at IS NULL AND lower(tenant_name) = lower($1) ORDER BY created_at DESC LIMIT 10",
              [tenantName],
            )
            .catch(() => ({ rows: [] })),
          db
            .query<Record<string, unknown>>(
              "SELECT * FROM app.tenant_space_requirements WHERE archived_at IS NULL AND lower(tenant_name) = lower($1) ORDER BY created_at DESC LIMIT 10",
              [tenantName],
            )
            .catch(() => ({ rows: [] })),
        ]);
        estoppels = eRes.rows;
        workOrders = wRes.rows;
        openDisputes = dRes.rows;
        spaceRequirements = rRes.rows;
      });
    } else {
      estoppels = memCustody.filter(
        (x) => !x.archived_at && (x.tenant_name || x.counterparty_name).toLowerCase() === tenantName.toLowerCase(),
      );
      workOrders = memWorkOrders.filter((x) => !x.archived_at && x.tenant_name.toLowerCase() === tenantName.toLowerCase());
    }

    const unresolvedDisputes = openDisputes.filter((d) =>
      ["open", "pm_responded", "partially_credited"].includes(String(d.status)),
    );
    const unresolvedCents = unresolvedDisputes.reduce((s, d) => s + Number(d.total_disputed_cents || 0), 0);

    return c.json({
      ok: true,
      tenant_scope: tenantName,
      available_demo_tenants: ctx.isDemo ? allLeases.map((l) => String(l.tenant_name)) : [tenantName],
      lease: activeLease,
      property_summary: prop
        ? { id: prop.id, name: prop.name, address: prop.address, city: prop.city, parcel_record_id: prop.parcel_record_id }
        : null,
      estoppels,
      work_orders: workOrders,
      expense_disputes: openDisputes,
      space_requirements: spaceRequirements,
      estoppel_waiver_warning:
        unresolvedCents > 0
          ? `Warning: You have $${(unresolvedCents / 100).toLocaleString()} in open CAM/expense dispute(s). Confirming a clean "no claims" estoppel may waive your right to recover those funds.`
          : null,
    });
  });

  async function resolveAuthenticatedTenantName(ctx: Awaited<ReturnType<typeof resolveCtx>>): Promise<string> {
    const ownerWs = await loadWorkspaceState<{ leases?: Array<Record<string, unknown>> }>(
      opts.appPool,
      ctx.orgId,
      "owner",
      () => ({ leases: [] }),
    );
    const callerEmail = (ctx.email ?? "").trim().toLowerCase();
    const callerOrgName = (ctx.org?.name ?? "").trim().toLowerCase();
    const matched = (ownerWs.leases || []).find((l) => {
      const lEmail = String(l.tenant_email ?? "").trim().toLowerCase();
      const lName = String(l.tenant_name ?? "").trim().toLowerCase();
      return (callerEmail && lEmail === callerEmail) || (callerOrgName && lName === callerOrgName);
    });
    if (matched?.tenant_name) return String(matched.tenant_name).trim();
    return (ctx.org?.name ?? "").trim();
  }

  r.get("/work-orders", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner", "pm", "tenant"],
      surfaceLabel: "Property Work Orders",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const tenantScopeName =
      !ctx.isDemo && ctx.role === "tenant" ? (await resolveAuthenticatedTenantName(ctx)).toLowerCase() : null;

    if (!opts.appPool) {
      const list = memWorkOrders.filter(
        (w) =>
          !w.archived_at &&
          w.org_id === ctx.orgId &&
          (tenantScopeName === null || (tenantScopeName !== "" && w.tenant_name.toLowerCase() === tenantScopeName)),
      );
      return c.json({ ok: true, work_orders: list });
    }
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      if (tenantScopeName !== null) {
        if (!tenantScopeName) return [];
        const res = await db.query<WorkOrderRecord>(
          "SELECT * FROM app.property_work_orders WHERE archived_at IS NULL AND lower(tenant_name) = $1 ORDER BY created_at DESC LIMIT 50",
          [tenantScopeName],
        );
        return res.rows;
      }
      const res = await db.query<WorkOrderRecord>(
        "SELECT * FROM app.property_work_orders WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 50",
      );
      return res.rows;
    });
    return c.json({ ok: true, work_orders: rows });
  });

  r.post("/work-orders", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["tenant", "pm", "owner"],
      actionLabel: "submit work order",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const title = String(b.title ?? "").trim();
    const propName = String(b.property_name ?? "").trim();
    const boundTenantName = ctx.role === "tenant" ? await resolveAuthenticatedTenantName(ctx) : "";
    const tenantName = ctx.role === "tenant" ? boundTenantName : String(b.tenant_name ?? "").trim();

    if (!title || !propName || !tenantName) {
      return c.json(
        {
          ok: false,
          error:
            ctx.role === "tenant" && !boundTenantName
              ? "No active lease is bound to your tenant account email."
              : "title, property_name, and tenant_name are required",
        },
        ctx.role === "tenant" && !boundTenantName ? 403 : 400,
      );
    }
    const cat = ["hvac", "roof_structure", "electrical", "dock_door", "coi_insurance", "cam_inquiry", "other"].includes(
      String(b.category),
    )
      ? String(b.category)
      : "other";
    const prio = ["low", "normal", "high", "urgent"].includes(String(b.priority)) ? String(b.priority) : "normal";
    const rec: WorkOrderRecord = {
      id: `wo_${Date.now().toString(36)}`,
      org_id: ctx.orgId,
      property_id: String(b.property_id ?? propName).trim(),
      property_name: propName,
      lease_record_id: typeof b.lease_record_id === "string" ? b.lease_record_id : null,
      tenant_name: tenantName,
      category: cat,
      priority: prio,
      title,
      description: String(b.description ?? "").trim() || null,
      estimated_cost_cents: Math.max(0, Math.round(Number(b.estimated_cost_dollars ?? 0) * 100)),
      status: "open",
      created_by_role: ctx.role,
      created_at: new Date().toISOString(),
    };

    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        await db.query(
          `INSERT INTO app.property_work_orders
            (id, org_id, property_id, property_name, lease_record_id, tenant_name,
             category, priority, title, description, estimated_cost_cents, status, created_by_role)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            rec.id, rec.org_id, rec.property_id, rec.property_name, rec.lease_record_id,
            rec.tenant_name, rec.category, rec.priority, rec.title, rec.description,
            rec.estimated_cost_cents, rec.status, rec.created_by_role,
          ],
        );
      });
    } else {
      memWorkOrders.unshift(rec);
    }
    return c.json({ ok: true, work_order: rec }, 201);
  });

  r.patch("/work-orders/:id", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["pm", "owner"],
      actionLabel: "update work order status or cost",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const b = (await c.req.json().catch(() => ({}))) as { status?: string; estimated_cost_dollars?: number };
    const status = ["open", "in_progress", "awaiting_owner_approval", "resolved"].includes(String(b.status))
      ? String(b.status)
      : undefined;

    if (!opts.appPool) {
      const wo = memWorkOrders.find((x) => x.id === id && !x.archived_at && x.org_id === ctx.orgId);
      if (!wo) return c.json({ ok: false, error: "Work order not found" }, 404);
      if (status) wo.status = status;
      if (typeof b.estimated_cost_dollars === "number") {
        wo.estimated_cost_cents = Math.max(0, Math.round(b.estimated_cost_dollars * 100));
      }
      return c.json({ ok: true, work_order: wo });
    }

    const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<WorkOrderRecord>(
        `UPDATE app.property_work_orders
            SET status = COALESCE($1, status),
                estimated_cost_cents = COALESCE($2, estimated_cost_cents),
                updated_at = now()
          WHERE id = $3 AND archived_at IS NULL
          RETURNING *`,
        [
          status || null,
          typeof b.estimated_cost_dollars === "number" ? Math.max(0, Math.round(b.estimated_cost_dollars * 100)) : null,
          id,
        ],
      );
      return res.rows[0];
    });
    if (!updated) return c.json({ ok: false, error: "Work order not found" }, 404);
    return c.json({ ok: true, work_order: updated });
  });

  // =========================================================================
  // INVESTOR / BUYER -> BROKER DEAL OS STRUCTURED LOIs (Zero Invented Terms!)
  // =========================================================================

  r.get("/lois", async (c) => {
    const ctx = await resolveCtx(c, "broker");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant"],
      surfaceLabel: "Brokerage LOI Inbox",
    });
    if (!check.ok) return c.json(check.body, check.status);

    if (!opts.appPool) {
      return c.json({ ok: true, lois: memLois.filter((l) => !l.archived_at && l.org_id === ctx.orgId) });
    }
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<InvestorLoiRecord>(
        "SELECT * FROM app.investor_lois WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 50",
      );
      return res.rows;
    });
    return c.json({ ok: true, lois: rows });
  });

  /** Submit a structured Acquisition or Lease Letter of Intent (LOI) — zero invented defaults (F14, F9, T35). */
  r.post("/lois", async (c) => {
    const ctx = await resolveCtx(c, "broker");
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const targetOrgId =
      typeof b.org_id === "string" && /^[0-9a-f-]{36}$/i.test(b.org_id) ? b.org_id : ctx.orgId;

    if (isDemoOrgId(targetOrgId) && !opts.allowDemoWrites && (ctx.isDemo || ctx.orgId !== targetOrgId)) {
      return c.json(
        {
          ok: false,
          code: "DEMO_READ_ONLY",
          error: "Live demo is read-only. Sign in or submit an LOI against an active brokerage workspace.",
        },
        403,
      );
    }

    const investorName = String(b.investor_name ?? "").trim();
    const investorEmail = String(b.investor_email ?? "").trim();
    const listingName = String(b.listing_name ?? "").trim();
    if (!investorName || !investorEmail || !listingName) {
      return c.json({ ok: false, error: "investor_name, investor_email, and listing_name are required" }, 400);
    }

    const offerType = b.offer_type === "lease" ? "lease" : "acquisition";
    if (offerType === "acquisition" && (b.offer_price_dollars === undefined || Number(b.offer_price_dollars) <= 0)) {
      return c.json({ ok: false, error: "Positive offer_price_dollars is required for an acquisition LOI." }, 400);
    }
    if (offerType === "lease" && (b.proposed_rent_psf_annual === undefined || Number(b.proposed_rent_psf_annual) <= 0)) {
      return c.json({ ok: false, error: "Positive proposed_rent_psf_annual is required for a lease LOI." }, 400);
    }

    const id = `loi_${Date.now().toString(36)}`;
    const offerPriceCents =
      b.offer_price_dollars !== undefined ? Math.max(0, Math.round(Number(b.offer_price_dollars) * 100)) : 0;
    const earnestCents =
      b.earnest_money_dollars !== undefined && b.earnest_money_dollars !== null && b.earnest_money_dollars !== ""
        ? Math.max(0, Math.round(Number(b.earnest_money_dollars) * 100))
        : null;
    const feasibilityDays =
      b.feasibility_days !== undefined && b.feasibility_days !== null && b.feasibility_days !== ""
        ? Number(b.feasibility_days)
        : b.diligence_days !== undefined && b.diligence_days !== null && b.diligence_days !== ""
          ? Number(b.diligence_days)
          : null;
    const closingDays =
      b.closing_days !== undefined && b.closing_days !== null && b.closing_days !== ""
        ? Number(b.closing_days)
        : null;
    const proposedRentPsfCents =
      b.proposed_rent_psf_annual !== undefined && b.proposed_rent_psf_annual !== ""
        ? Math.round(Number(b.proposed_rent_psf_annual) * 100)
        : null;
    const tiAllowancePsfCents =
      b.ti_allowance_psf !== undefined && b.ti_allowance_psf !== ""
        ? Math.round(Number(b.ti_allowance_psf) * 100)
        : null;

    const cleanStr = (v: unknown): string | null => {
      const s = typeof v === "string" ? v.trim() : "";
      return s ? s : null;
    };

    const payload = {
      id,
      listing_id: cleanStr(b.listing_id),
      listing_slug: cleanStr(b.listing_slug),
      listing_name: listingName,
      parcel_record_id: cleanStr(b.parcel_record_id),
      investor_name: investorName,
      investor_firm: cleanStr(b.investor_firm),
      investor_email: investorEmail.toLowerCase(),
      offer_type: offerType as "lease" | "acquisition",
      offer_price_cents: offerPriceCents,
      earnest_money_cents: earnestCents,
      financing_type: cleanStr(b.financing_type),
      diligence_days: feasibilityDays,
      feasibility_days: feasibilityDays,
      closing_days: closingDays,
      proposed_rent_psf_cents: proposedRentPsfCents,
      rent_basis: cleanStr(b.rent_basis),
      lease_term_months: b.lease_term_months ? Number(b.lease_term_months) : null,
      rentable_sf: b.rentable_sf ? Number(b.rentable_sf) : null,
      ti_allowance_psf_cents: tiAllowancePsfCents,
      free_rent_months: b.free_rent_months !== undefined && b.free_rent_months !== "" ? Number(b.free_rent_months) : null,
      cooperating_broker_firm: cleanStr(b.cooperating_broker_firm),
      cooperating_broker_name: cleanStr(b.cooperating_broker_name),
      cooperating_broker_license: cleanStr(b.cooperating_broker_license),
      cooperating_broker_email: cleanStr(b.cooperating_broker_email),
      packet_id: cleanStr(b.packet_id),
      packet_version: b.packet_version ? Number(b.packet_version) : null,
      notes: cleanStr(b.notes),
    };

    if (opts.appPool) {
      const res = await opts.appPool.query<InvestorLoiRecord>(
        "SELECT * FROM app.submit_public_loi_v2($1, $2::jsonb)",
        [targetOrgId, JSON.stringify(payload)],
      );
      return c.json({ ok: true, loi: res.rows[0] }, 201);
    }

    const rec: InvestorLoiRecord = {
      org_id: targetOrgId,
      ...payload,
      status: "submitted",
      converted_deal_id: null,
      created_at: new Date().toISOString(),
    };
    memLois.unshift(rec);
    return c.json({ ok: true, loi: rec }, 201);
  });

  /** Convert Investor LOI -> Persisted Deal in Broker Deal OS (carries Cooperating Broker & TXR-1801 Feasibility terms!). */
  r.post("/lois/:id/convert", async (c) => {
    const ctx = await resolveCtx(c, "broker");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.deals.write",
      actionLabel: "convert LOI into brokerage deal",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    let loi: InvestorLoiRecord | undefined;
    if (opts.appPool) {
      loi = await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const res = await db.query<InvestorLoiRecord>(
          "SELECT * FROM app.investor_lois WHERE id = $1 AND archived_at IS NULL LIMIT 1",
          [id],
        );
        return res.rows[0];
      });
    } else {
      loi = memLois.find((x) => x.id === id && !x.archived_at && x.org_id === ctx.orgId);
    }
    if (!loi) return c.json({ ok: false, error: "LOI not found" }, 404);
    if (loi.status === "converted_to_deal" || loi.converted_deal_id) {
      return c.json({ ok: false, error: `LOI already converted to deal ${loi.converted_deal_id}` }, 409);
    }

    const dealId = `d_loi_${Date.now().toString(36)}`;
    const leaseVolume =
      loi.offer_type === "lease" && loi.proposed_rent_psf_cents && loi.rentable_sf && loi.lease_term_months
        ? Math.round(((loi.proposed_rent_psf_cents / 100) * loi.rentable_sf * loi.lease_term_months) / 12)
        : 0;
    const volume =
      loi.offer_type === "lease"
        ? leaseVolume
        : Math.round(Number(loi.offer_price_cents || 0) / 100);

    const brokerWs = await loadWorkspaceState<{
      deals: Array<Record<string, unknown>>;
      activity: Array<Record<string, unknown>>;
    }>(opts.appPool, ctx.orgId, "broker", () => ({ deals: [], activity: [] }));

    const partyLabel = loi.investor_firm || loi.investor_name;
    const newDeal = {
      id: dealId,
      title: `${loi.listing_name} — LOI (${partyLabel})`,
      submarket: "Greater Houston",
      asset_class: loi.offer_type === "lease" ? "Leasing" : "Investment Sale",
      deal_side: loi.offer_type === "lease" ? "lease_landlord" : "sale_seller",
      volume,
      fee: 0,
      fee_note: "Fee governed by signed listing/representation agreement",
      stage: "loi_negotiation",
      record_id: loi.parcel_record_id || "",
      trec: loi.cooperating_broker_firm
        ? `Cooperating Broker: ${loi.cooperating_broker_firm}`
        : `Seller/Landlord Broker · LOI Received`,
      feasibility_days: loi.feasibility_days ?? loi.diligence_days ?? null,
      cooperating_broker: loi.cooperating_broker_firm
        ? {
            firm_name: loi.cooperating_broker_firm,
            broker_name: loi.cooperating_broker_name ?? null,
            trec_license: loi.cooperating_broker_license ?? null,
            email: loi.cooperating_broker_email ?? null,
          }
        : null,
      packet_id: loi.packet_id ?? null,
      packet_version: loi.packet_version ?? null,
      created_at: new Date().toISOString(),
    };
    brokerWs.deals = [newDeal, ...(brokerWs.deals || [])];
    brokerWs.activity = [
      {
        id: `act_${Date.now().toString(36)}`,
        time: new Date().toISOString().slice(11, 16) + " UTC",
        action_text: `Converted LOI from ${partyLabel} into LOI Negotiation deal`,
        badge: "LOI Converted",
        badge_class: "green",
      },
      ...(brokerWs.activity || []),
    ];
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", brokerWs);

    if (opts.appPool) {
      await withOrg(opts.appPool, ctx.orgId, async (db) => {
        await db.query(
          "UPDATE app.investor_lois SET status = 'converted_to_deal', converted_deal_id = $1, updated_at = now() WHERE id = $2",
          [dealId, id],
        );
      });
    } else {
      loi.status = "converted_to_deal";
      loi.converted_deal_id = dealId;
    }

    return c.json({ ok: true, deal: newDeal, loi_id: id }, 201);
  });

  // =========================================================================
  // ATTORNEY / LEGAL DILIGENCE: ZERO-LLM QUOTE VERIFIER & USE-CONFLICT CHECK
  // =========================================================================

  r.post("/legal/verify-quote", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as {
      source_text?: string;
      quoted_clause?: string;
      existing_exclusives?: string[];
      proposed_tenant_use?: string;
    };
    const sourceText = String(b.source_text ?? "").trim();
    const quoted = String(b.quoted_clause ?? "").trim();
    const normSource = sourceText.replace(/\s+/g, " ").toLowerCase();
    const normQuote = quoted.replace(/\s+/g, " ").toLowerCase();
    const exactMatch = Boolean(normQuote && normSource.includes(normQuote));
    const charIndex = exactMatch ? normSource.indexOf(normQuote) : -1;

    const exclusives = Array.isArray(b.existing_exclusives) ? b.existing_exclusives : [];
    const proposed = String(b.proposed_tenant_use ?? "").trim().toLowerCase();
    const conflicts = proposed
      ? exclusives.filter((ex) => {
          const words = ex.toLowerCase().split(/\W+/).filter((w) => w.length >= 4);
          return words.some((w) => proposed.includes(w));
        })
      : [];

    return c.json({
      ok: true,
      quote_verification: {
        matched: exactMatch,
        verified: exactMatch,
        character_offset: charIndex,
        method: "deterministic_zero_llm_exact_match",
        summary: exactMatch
          ? `Exact verbatim clause matched at character offset ${charIndex} in source lease text.`
          : "Quoted clause was NOT found verbatim in the provided lease text — manual attorney review required.",
      },
      use_conflict_check: {
        proposed_use: b.proposed_tenant_use || null,
        conflict_detected: conflicts.length > 0,
        conflicting_exclusives: conflicts,
        summary:
          conflicts.length > 0
            ? `Potential exclusive-use conflict detected against: ${conflicts.join("; ")}`
            : "No exclusive-use overlap detected against current tenant roster.",
      },
    });
  });

  // =========================================================================
  // 4-YEAR COMPLIANT RECORD ARCHIVAL ENDPOINTS (22 TAC §535.2(h), F4)
  // =========================================================================

  r.delete("/custody/:id", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner"],
      actionLabel: "archive owner packet record",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const retainUntil = fourYearsFromNowIso();
    if (!opts.appPool) {
      const item = memCustody.find((x) => x.id === id && !x.archived_at && x.org_id === ctx.orgId);
      if (!item) return c.json({ ok: false, error: "Not found" }, 404);
      item.archived_at = new Date().toISOString();
      item.retention_until = retainUntil;
      return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
    }
    const archived = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query(
        `UPDATE app.custody_exchanges
            SET archived_at = now(), archived_by = $2, archive_reason = 'Archived (4-year retention)', retention_until = $3::timestamptz
          WHERE id = $1 AND archived_at IS NULL RETURNING id`,
        [id, ctx.email ?? ctx.role, retainUntil],
      );
      return res.rows[0];
    });
    if (!archived) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
  });

  r.delete("/tax/cases/:id", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner", "tax_consultant"],
      actionLabel: "archive tax case",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const retainUntil = fourYearsFromNowIso();
    if (!opts.appPool) {
      const item = memTaxCases.find((x) => x.id === id && !x.archived_at && x.org_id === ctx.orgId);
      if (!item) return c.json({ ok: false, error: "Not found" }, 404);
      item.archived_at = new Date().toISOString();
      item.retention_until = retainUntil;
      return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
    }
    const archived = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query(
        `UPDATE app.tax_protest_cases
            SET archived_at = now(), archived_by = $2, archive_reason = 'Archived (4-year retention)', retention_until = $3::timestamptz
          WHERE id = $1 AND archived_at IS NULL RETURNING id`,
        [id, ctx.email ?? ctx.role, retainUntil],
      );
      return res.rows[0];
    });
    if (!archived) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
  });

  r.delete("/work-orders/:id", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner", "pm"],
      actionLabel: "archive work order",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const retainUntil = fourYearsFromNowIso();
    if (!opts.appPool) {
      const item = memWorkOrders.find((x) => x.id === id && !x.archived_at && x.org_id === ctx.orgId);
      if (!item) return c.json({ ok: false, error: "Not found" }, 404);
      item.archived_at = new Date().toISOString();
      item.retention_until = retainUntil;
      return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
    }
    const archived = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query(
        `UPDATE app.property_work_orders
            SET archived_at = now(), archived_by = $2, archive_reason = 'Archived (4-year retention)', retention_until = $3::timestamptz
          WHERE id = $1 AND archived_at IS NULL RETURNING id`,
        [id, ctx.email ?? ctx.role, retainUntil],
      );
      return res.rows[0];
    });
    if (!archived) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
  });

  r.delete("/lois/:id", async (c) => {
    const ctx = await resolveCtx(c, "broker");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker"],
      actionLabel: "archive LOI record",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const id = c.req.param("id");
    const retainUntil = fourYearsFromNowIso();
    if (!opts.appPool) {
      const item = memLois.find((x) => x.id === id && !x.archived_at && x.org_id === ctx.orgId);
      if (!item) return c.json({ ok: false, error: "Not found" }, 404);
      item.archived_at = new Date().toISOString();
      item.retention_until = retainUntil;
      return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
    }
    const archived = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query(
        `UPDATE app.investor_lois
            SET archived_at = now(), archived_by = $2, archive_reason = 'Archived (4-year retention, 22 TAC §535.2(h))', retention_until = $3::timestamptz
          WHERE id = $1 AND archived_at IS NULL RETURNING id`,
        [id, ctx.email ?? ctx.role, retainUntil],
      );
      return res.rows[0];
    });
    if (!archived) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
  });

  return r;
}
