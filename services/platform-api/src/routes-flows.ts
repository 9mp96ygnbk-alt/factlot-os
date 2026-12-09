/**
 * Owner-Centric Cross-Stakeholder Flow Engine (`/api/v1/flows`).
 *
 * Philosophy: "Served dinner, not how the dinner was made — with 1-click drill-down into the weeds."
 * Connects Owner (at the center) <-> Property Manager <-> Tenant <-> Broker
 * with strict server-side governance controls, live FactLot database access,
 * and downloadable .ics calendar + .csv spreadsheet exports.
 */
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { withOrg, type DbPool } from "@factlot-platform/db";
import { STAKEHOLDER_ROLES, hasPermission } from "@factlot-platform/contracts";
import { leafHash, merkleRoot } from "@factlot/tools";
import type { AuthContext } from "./auth.ts";
import { guardMutation, guardWorkspaceRead } from "./rbac-policy.ts";
import {
  DEMO_BROKER_ORG_ID,
  DEMO_OWNER_ORG_ID,
  loadWorkspaceState,
  resolveWorkspaceContext,
  saveWorkspaceState,
} from "./workspace-store.ts";

function fourYearsFromNowIso(): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() + 4);
  return d.toISOString();
}

const RECORD_PUBLIC_URL = process.env.RECORD_PUBLIC_URL ?? "https://record.factlot.com";

export interface AuthorizedSignerRow {
  id: string;
  org_id: string;
  full_name: string;
  title: string;
  email: string;
  single_approval_limit_cents: string | number;
  can_certify_packages: boolean;
  can_approve_capex: boolean;
  can_appoint_tax_agent: boolean;
  active: boolean;
}

export interface OwnerApprovalRow {
  id: string;
  org_id: string;
  kind: string;
  source_stakeholder: string;
  property_id: string | null;
  property_name: string;
  parcel_record_id: string | null;
  title: string;
  executive_summary: string;
  amount_cents: string | number;
  requires_dual_approval: boolean;
  status: string;
  first_signer_name: string | null;
  first_signed_at: string | null;
  second_signer_name: string | null;
  second_signed_at: string | null;
  decision_note: string | null;
  linked_entity_id: string | null;
  proof_payload: Record<string, unknown>;
  audit_history: Array<Record<string, unknown>>;
  created_at: string;
}

export interface PmVendorRow {
  id: string;
  org_id: string;
  company_name: string;
  trade: string;
  contact_name: string;
  email: string;
  coi_policy_number: string;
  coi_coverage_cents: string | number;
  coi_expires_on: string;
  active: boolean;
}

export interface DisputeFinding {
  id: string;
  category: string;
  disputed_cents: number;
  lease_section: string;
  lease_quote: string;
  tenant_note: string;
  status: "open" | "credit_approved" | "denied_with_reason";
  pm_reply: string | null;
  credited_cents: number;
}

export interface ExpenseDisputeRow {
  id: string;
  org_id: string;
  property_id: string;
  property_name: string;
  lease_record_id: string | null;
  tenant_name: string;
  statement_year: number;
  title: string;
  total_disputed_cents: string | number;
  total_credited_cents: string | number;
  status: string;
  findings: DisputeFinding[];
  withdrawal_reason: string | null;
  audit_history: Array<Record<string, unknown>>;
  created_at: string;
}

export interface SpaceRequirementRow {
  id: string;
  org_id: string;
  broker_org_id: string;
  tenant_name: string;
  contact_name: string;
  contact_email: string;
  submarket: string;
  asset_class: string;
  min_sf: number;
  max_sf: number;
  target_rate_psf_cents: string | number;
  target_move_in_date: string;
  requirements_notes: string | null;
  status: string;
  broker_proposals: Array<Record<string, unknown>>;
  converted_deal_id: string | null;
  created_at: string;
}

export interface BrokerOmReleaseRow {
  id: string;
  org_id: string;
  listing_id: string | null;
  listing_name: string;
  parcel_record_id: string | null;
  asking_price_cents: string | number;
  recipient_name: string;
  recipient_firm: string;
  recipient_email: string;
  prepared_by_agent: string;
  nda_accepted: boolean;
  nda_accepted_at: string | null;
  requires_broker_approval: boolean;
  status: string;
  approved_by_broker: string | null;
  approved_at: string | null;
  release_token: string;
  created_at: string;
}

function csvCell(v: unknown): string {
  let s = String(v ?? "");
  // Neutralize Excel/Sheets formula injection (M-5)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function safeIcsText(v: unknown): string {
  return String(v ?? "").replace(/[\r\n]+/g, " ").trim();
}

function formatIcsDate(isoDate: string): string {
  const clean = String(isoDate || "2026-12-31").slice(0, 10).replace(/-/g, "");
  return /^\d{8}$/.test(clean) ? clean : "20261231";
}

export function createFlowRoutes(opts: {
  appPool: DbPool | null;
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

  // =========================================================================
  // 1. OWNER EXECUTIVE COMMAND BRIEFING ("Served Dinner" + Drill-Down Weeds)
  // =========================================================================

  r.get("/owner-hub", async (c) => {
    const ownerCtx = await resolveCtx(c, "owner");
    const check = guardWorkspaceRead(ownerCtx, {
      allowedRoles: ["owner", "pm"],
      surfaceLabel: "Owner Executive Hub",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const brokerCtx = await resolveCtx(c, "broker");

    if (!opts.appPool) {
      return c.json({
        ok: true,
        authorized_signers: [],
        decisions_waiting: [],
        decisions_completed: [],
        relied_on_by_others: [],
        process_trackers: [],
        broker_activity_rollup: { active_listings: 0, open_lois: 0, tenant_requirements: 0, pending_om_releases: 0 },
      });
    }

    const ownerData = await withOrg(opts.appPool, ownerCtx.orgId, async (db) => {
      const [signers, approvals, custody, disputes, taxCases, workOrders, reqs] = await Promise.all([
        db.query<AuthorizedSignerRow>("SELECT * FROM app.owner_authorized_signers WHERE active = true ORDER BY single_approval_limit_cents ASC"),
        db.query<OwnerApprovalRow>("SELECT * FROM app.owner_approval_items ORDER BY created_at DESC LIMIT 40"),
        db.query<Record<string, unknown>>("SELECT * FROM app.custody_exchanges ORDER BY created_at DESC LIMIT 20"),
        db.query<ExpenseDisputeRow>("SELECT * FROM app.expense_disputes ORDER BY created_at DESC LIMIT 20"),
        db.query<Record<string, unknown>>("SELECT * FROM app.tax_protest_cases ORDER BY created_at DESC LIMIT 20"),
        db.query<Record<string, unknown>>("SELECT * FROM app.property_work_orders ORDER BY created_at DESC LIMIT 30"),
        db.query<SpaceRequirementRow>("SELECT * FROM app.tenant_space_requirements ORDER BY created_at DESC LIMIT 20"),
      ]);
      return {
        signers: signers.rows,
        approvals: approvals.rows,
        custody: custody.rows,
        disputes: disputes.rows,
        taxCases: taxCases.rows,
        workOrders: workOrders.rows,
        reqs: reqs.rows,
      };
    });

    const canReadBrokerRollup =
      ownerCtx.isDemo || (brokerCtx.orgId === ownerCtx.orgId && hasPermission(brokerCtx.role, "crm.deals.read"));
    const brokerData = canReadBrokerRollup
      ? await withOrg(opts.appPool, brokerCtx.orgId, async (db) => {
          const [lois, omReleases, reqs] = await Promise.all([
            db.query<Record<string, unknown>>(
              "SELECT id, listing_name, investor_firm, offer_price_cents, status FROM app.investor_lois ORDER BY created_at DESC LIMIT 20",
            ),
            db.query<BrokerOmReleaseRow>("SELECT * FROM app.broker_om_releases ORDER BY created_at DESC LIMIT 20"),
            db.query<SpaceRequirementRow>(
              "SELECT * FROM app.tenant_space_requirements WHERE broker_org_id = $1 ORDER BY created_at DESC LIMIT 20",
              [brokerCtx.orgId],
            ),
          ]);
          return { lois: lois.rows, omReleases: omReleases.rows, reqs: reqs.rows };
        })
      : { lois: [], omReleases: [], reqs: [] };

    const brokerWs = canReadBrokerRollup
      ? await loadWorkspaceState<{
          listings?: Array<{ status?: string }>;
          inquiries?: Array<unknown>;
          deals?: Array<{ volume?: number; stage?: string }>;
        }>(opts.appPool, brokerCtx.orgId, "broker", () => ({ listings: [], inquiries: [], deals: [] }))
      : { listings: [], inquiries: [], deals: [] };

    // Build the 4 Live Multi-Stakeholder Progress Trackers (Dinner Summary + Weeds Drill-Down)
    const primaryPkg = ownerData.custody[0] as Record<string, unknown> | undefined;
    const pkgStatus = String(primaryPkg?.status || "sent_to_counterparty");
    const pkgReliances = Array.isArray(primaryPkg?.reliances) ? primaryPkg.reliances : [];
    const estoppelConfirmed = pkgStatus === "counterparty_confirmed" || pkgStatus === "relied";
    const lenderRelied = pkgReliances.length > 0 && pkgStatus !== "recalled";
    const refiPct = pkgStatus === "recalled" ? 40 : lenderRelied && estoppelConfirmed ? 100 : lenderRelied || estoppelConfirmed ? 80 : 60;

    const q4Apr = ownerData.approvals.find((a) => a.kind === "pm_quarterly_certify" || a.kind === "pm_monthly_package");
    const q4Certified = q4Apr?.status === "approved";
    const q4Pct = q4Certified ? (lenderRelied ? 100 : 80) : 55;

    const activeDispute = ownerData.disputes[0];
    const dispFindings = Array.isArray(activeDispute?.findings) ? activeDispute.findings : [];
    const answeredFindings = dispFindings.filter((f) => f.status !== "open").length;
    const dispPct = !activeDispute
      ? 100
      : activeDispute.status === "resolved" || activeDispute.status === "withdrawn"
        ? 100
        : answeredFindings > 0
          ? 70
          : 35;

    const activeTax = ownerData.taxCases[0] as Record<string, unknown> | undefined;
    const taxStatus = String(activeTax?.status || "evidence_ready");
    const taxPct =
      taxStatus === "settled" ? 100 : taxStatus === "protest_filed" || taxStatus === "arb_scheduled" ? 75 : 50;

    const processTrackers = [
      {
        id: "refinance",
        title: "Portway Logistics Refinance & Closing",
        headline:
          pkgStatus === "recalled"
            ? "Owner recalled certified package — counterparties notified"
            : lenderRelied && estoppelConfirmed
              ? "Ready to fund — Rent roll certified, Tenant estoppel signed, Lender relied"
              : "Team handled prep — awaiting final counterparty / certification sign-off",
        pct: refiPct,
        badge: pkgStatus === "recalled" ? "Recalled" : refiPct === 100 ? "Closing Ready" : "In Progress",
        badge_class: pkgStatus === "recalled" ? "warn" : refiPct === 100 ? "green" : "gold",
        busywork_shielded: "PM reconciled 14 rent ledger lines & tenant COIs; Counsel verified title entity & lease clauses.",
        steps: [
          { stakeholder: "Property Manager", label: "Prepared rent roll & operating ledger", done: true, proof: `Synced from ${ownerData.workOrders.length} active property records & rent ledger.` },
          { stakeholder: "Owner", label: "Authorized signer certifies RFC 6962 package", done: pkgStatus !== "prepared_by_pm" && pkgStatus !== "recalled", proof: primaryPkg ? `Package ${primaryPkg.id} · Merkle ${String(primaryPkg.merkle_root || "").slice(0, 20)}…` : "Pending certification" },
          { stakeholder: "Tenant", label: "Signed estoppel (with open-dispute safeguard)", done: estoppelConfirmed, proof: estoppelConfirmed ? "Tenant authorized officer confirmed estoppel." : "Awaiting tenant estoppel response in Tenant Portal." },
          { stakeholder: "Lender", label: "Re-ran covenant tests & logged cryptographic reliance", done: lenderRelied, proof: `${pkgReliances.length} verified Merkle reliance receipt(s) on record.` },
        ],
      },
      {
        id: "quarterly_reporting",
        title: "Q4 2026 Lender & LP Quarterly Reporting",
        headline: q4Certified
          ? "Certified by authorized Owner signer — live for Lender & Investors"
          : "PM finished books & variance checks — ready for your 1-click certification",
        pct: q4Pct,
        badge: q4Certified ? "Certified" : "Needs 1-Click Sign-Off",
        badge_class: q4Certified ? "green" : "gold",
        busywork_shielded: "PM verified 96.8% collections, zero delinquent balances on anchor bays, and 1.54x DSCR headroom.",
        steps: [
          { stakeholder: "Property Manager", label: "Compiled monthly actuals & rent roll package", done: true, proof: "Marlow Bend Property Services prepared Q4 owner package." },
          { stakeholder: "Owner", label: "Listed signer certifies & releases to Lender/LP", done: q4Certified, proof: q4Apr ? `Decision ${q4Apr.id} (${q4Apr.status})` : "No pending certification." },
          { stakeholder: "Lender & Investor", label: "Verified Merkle root & recorded reliance", done: q4Certified && lenderRelied, proof: `${pkgReliances.length} reliance receipt(s); Owner can recall anytime with reason.` },
        ],
      },
      {
        id: "expense_dispute",
        title: "Tenant 2025 CAM Expense Audit & Dispute",
        headline: !activeDispute
          ? "Zero open tenant CAM disputes across portfolio"
          : activeDispute.status === "resolved" || activeDispute.status === "withdrawn"
            ? `Resolved (${activeDispute.status}) — Net credit $${(Number(activeDispute.total_credited_cents || 0) / 100).toLocaleString()}`
            : `PM is handling ${dispFindings.length} tenant findings ($${(Number(activeDispute.total_disputed_cents || 0) / 100).toLocaleString()}) — no Owner back-and-forth required`,
        pct: dispPct,
        badge: dispPct === 100 ? "Resolved" : "Handled by PM",
        badge_class: dispPct === 100 ? "green" : "gold",
        busywork_shielded: "Tenant and PM exchange exact lease page/clause citations directly; Owner only sees net financial impact unless you click Drill Down.",
        steps: [
          { stakeholder: "Tenant", label: `Submitted ${dispFindings.length} lease-cited CAM findings`, done: Boolean(activeDispute), proof: activeDispute ? `${activeDispute.tenant_name}: $${(Number(activeDispute.total_disputed_cents || 0) / 100).toLocaleString()} disputed` : "None" },
          { stakeholder: "Property Manager", label: `Replied finding-by-finding (${answeredFindings}/${dispFindings.length})`, done: dispFindings.length > 0 && answeredFindings === dispFindings.length, proof: `Credited $${(Number(activeDispute?.total_credited_cents || 0) / 100).toLocaleString()} across verified cap/capital exclusions.` },
          { stakeholder: "Owner & Tenant", label: "Net reconciliation synced & Estoppel warning cleared", done: dispPct === 100, proof: activeDispute?.withdrawal_reason ? `Withdrawn: ${activeDispute.withdrawal_reason}` : `Status: ${activeDispute?.status || "clear"}` },
        ],
      },
      {
        id: "tax_season",
        title: "2026 Harris County §42.26 Judicial Tax Appeal & 2027 Roll Review",
        headline: activeTax
          ? `Est. $${(Number(activeTax.estimated_savings_cents || 0) / 100).toLocaleString()}/yr property tax savings modeled under Tex. Tax Code §42.26(a)(3)`
          : "All parcels monitored against HCAD 2026 certified roll & 2027 protest window",
        pct: taxPct,
        badge: taxStatus === "settled" ? "Savings Locked" : "Evidence Ready",
        badge_class: taxStatus === "settled" ? "green" : "gold",
        busywork_shielded: "Property Tax Consultant pulled 5 Harris County office peers from live FactLot HCAD roll and computed §42.26(a)(3) median unequal-appraisal benchmark.",
        steps: [
          { stakeholder: "Tax Consultant", label: "Pulled live HCAD peers & §42.26(a)(3) median grid", done: true, proof: activeTax ? `${activeTax.property_name} · Review ${activeTax.protest_deadline}` : "Ready" },
          { stakeholder: "Owner", label: "Signed Form 50-162 appointment & settlement authority", done: ownerData.approvals.find((a) => a.kind === "tax_appointment")?.status === "approved" || taxStatus !== "evidence_ready", proof: "Authorized Owner signer control enforced." },
          { stakeholder: "Tax Consultant", label: "Ch. 42 pretrial settlement & 2027 ARB prep synced to NOI", done: taxStatus === "settled", proof: activeTax?.settled_value_cents ? `Settled at $${(Number(activeTax.settled_value_cents) / 100).toLocaleString()}` : "Ch. 42 pretrial settlement review active." },
        ],
      },
    ];

    return c.json({
      ok: true,
      authorized_signers: ownerData.signers,
      decisions_waiting: ownerData.approvals.filter((a) => a.status === "pending" || a.status === "awaiting_second_signer"),
      decisions_completed: ownerData.approvals.filter((a) => a.status === "approved" || a.status === "declined" || a.status === "recalled"),
      relied_on_by_others: ownerData.custody,
      process_trackers: processTrackers,
      broker_activity_rollup: {
        active_listings: (brokerWs.listings || []).filter((l) => l.status === "published").length,
        inbound_leads: (brokerWs.inquiries || []).length,
        open_lois: brokerData.lois.filter((l) => l.status !== "converted_to_deal").length,
        total_lois: brokerData.lois.length,
        tenant_requirements: brokerData.reqs.length,
        pending_om_releases: brokerData.omReleases.filter((o) => o.status === "awaiting_broker_approval").length,
        latest_lois: brokerData.lois.slice(0, 3),
      },
      disputes_summary: {
        open_count: ownerData.disputes.filter((d) => d.status === "open" || d.status === "pm_responded").length,
        total_disputed_cents: ownerData.disputes.reduce((s, d) => s + Number(d.total_disputed_cents || 0), 0),
        total_credited_cents: ownerData.disputes.reduce((s, d) => s + Number(d.total_credited_cents || 0), 0),
      },
    });
  });

  /** Owner Registers an Authorized Signer + Single-Signer Dollar Limit on Their Organization. */
  r.post("/signers", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner"],
      requiredPermission: "owner.approvals.sign",
      actionLabel: "register authorized Owner signer",
    });
    if (!check.ok) return c.json(check.body, check.status);
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const b = (await c.req.json().catch(() => ({}))) as {
      full_name?: string;
      title?: string;
      email?: string;
      single_approval_limit_cents?: number;
      can_certify_packages?: boolean;
      can_approve_capex?: boolean;
      can_appoint_tax_agent?: boolean;
    };
    const fullName = String(b.full_name ?? "").trim();
    const title = String(b.title ?? "").trim();
    const email = String(b.email ?? "").trim().toLowerCase();
    if (!fullName || !title || !email || !email.includes("@")) {
      return c.json({ ok: false, error: "full_name, title, and valid email are required" }, 400);
    }
    const singleLimitCents =
      typeof b.single_approval_limit_cents === "number" && Number.isFinite(b.single_approval_limit_cents) && b.single_approval_limit_cents >= 0
        ? Math.round(b.single_approval_limit_cents)
        : 5_000_000;

    const signer = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const existing = await db.query<AuthorizedSignerRow>(
        "SELECT * FROM app.owner_authorized_signers WHERE lower(email) = lower($1) LIMIT 1",
        [email],
      );
      if (existing.rows[0]) {
        const upd = await db.query<AuthorizedSignerRow>(
          `UPDATE app.owner_authorized_signers
              SET full_name = $1, title = $2, single_approval_limit_cents = $3, active = true
            WHERE id = $4 RETURNING *`,
          [fullName, title, singleLimitCents, existing.rows[0].id],
        );
        return upd.rows[0];
      }
      const ins = await db.query<AuthorizedSignerRow>(
        `INSERT INTO app.owner_authorized_signers (
           id, org_id, full_name, title, email, single_approval_limit_cents,
           can_certify_packages, can_approve_capex, can_appoint_tax_agent, active
         ) VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9, true)
         RETURNING *`,
        [
          `sig_${randomBytes(5).toString("hex")}`,
          ctx.orgId,
          fullName,
          title,
          email,
          singleLimitCents,
          b.can_certify_packages ?? true,
          b.can_approve_capex ?? true,
          b.can_appoint_tax_agent ?? true,
        ],
      );
      return ins.rows[0];
    });
    return c.json({ ok: true, signer }, 201);
  });

  /** Owner Authorized Signer Decision (Enforces Read-Only Demo + Listed Signers + Dual Approval Above Dollar Limit!). */
  r.post("/approvals/:id/sign", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner"],
      requiredPermission: "owner.approvals.sign",
      actionLabel: "sign executive Owner approval",
    });
    if (!check.ok) return c.json(check.body, check.status);
    const b = (await c.req.json().catch(() => ({}))) as {
      signer_name?: string;
      decision?: "approve" | "decline";
      note?: string;
    };
    const signerName = String(b.signer_name ?? "").trim();
    if (!signerName && ctx.isDemo) return c.json({ ok: false, error: "signer_name is required" }, 400);
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const outcome = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      // 1. Verify signer is on the Owner's active authorized signer list (email-bound for authenticated orgs!)
      const sigRes = !ctx.isDemo && ctx.email
        ? await db.query<AuthorizedSignerRow>(
            "SELECT * FROM app.owner_authorized_signers WHERE lower(email) = lower($1) AND active = true LIMIT 1",
            [ctx.email],
          )
        : await db.query<AuthorizedSignerRow>(
            "SELECT * FROM app.owner_authorized_signers WHERE lower(full_name) = lower($1) AND active = true LIMIT 1",
            [signerName],
          );
      const signer = sigRes.rows[0];
      if (!signer) {
        return {
          error: `Refused: "${ctx.isDemo ? signerName : ctx.email}" is NOT on this Owner's authorized signers list. Only listed principals may certify or approve.`,
          status: 403 as const,
        };
      }

      const itemRes = await db.query<OwnerApprovalRow>("SELECT * FROM app.owner_approval_items WHERE id = $1 LIMIT 1", [id]);
      const item = itemRes.rows[0];
      if (!item) return { error: "Approval item not found", status: 404 as const };
      if (item.status === "approved" || item.status === "declined" || item.status === "recalled") {
        return { error: `Approval item is already finalized (${item.status}) and cannot be re-signed.`, status: 409 as const };
      }

      const decision = b.decision === "decline" ? "decline" : "approve";
      const nowIso = new Date().toISOString();
      const hist = Array.isArray(item.audit_history) ? [...item.audit_history] : [];

      if (decision === "decline") {
        hist.unshift({ actor: signer.full_name, action: "declined", note: b.note || "Declined by Owner", at: nowIso });
        const upd = await db.query<OwnerApprovalRow>(
          `UPDATE app.owner_approval_items
              SET status = 'declined', decision_note = $1, audit_history = $2::jsonb, updated_at = now()
            WHERE id = $3 RETURNING *`,
          [b.note || "Declined by authorized Owner signer", JSON.stringify(hist), id],
        );
        return { status: 200 as const, item: upd.rows[0], message: "Item declined and recorded in audit trail." };
      }

      const amountCents = Number(item.amount_cents || 0);
      const singleLimit = Number(signer.single_approval_limit_cents || 5000000);
      const needsSecond = Boolean(item.requires_dual_approval) || amountCents > singleLimit;

      // Case A: Already awaiting second signer
      if (item.status === "awaiting_second_signer") {
        if (item.first_signer_name && item.first_signer_name.toLowerCase() === signer.full_name.toLowerCase()) {
          return {
            error: `Dual-approval control: "${signer.full_name}" already provided the first signature. A second distinct authorized signer must countersign.`,
            status: 409 as const,
          };
        }
        hist.unshift({ actor: signer.full_name, action: "second_signer_approved", note: b.note || "Countersigned", at: nowIso });
        const upd = await db.query<OwnerApprovalRow>(
          `UPDATE app.owner_approval_items
              SET status = 'approved', second_signer_name = $1, second_signed_at = now(),
                  decision_note = COALESCE($2, decision_note), audit_history = $3::jsonb, updated_at = now()
            WHERE id = $4 RETURNING *`,
          [signer.full_name, b.note || null, JSON.stringify(hist), id],
        );
        // Propagate side-effects to linked entity
        if (item.kind === "pm_work_order_capex" && item.linked_entity_id) {
          await db.query("UPDATE app.property_work_orders SET status = 'in_progress', updated_at = now() WHERE id = $1", [item.linked_entity_id]);
        }
        return { status: 200 as const, item: upd.rows[0], message: `Dual approval completed by ${signer.full_name}.` };
      }

      // Case B: First signature on an item requiring dual approval
      if (needsSecond) {
        hist.unshift({
          actor: signer.full_name,
          action: "first_signer_approved",
          note: `Exceeds single-signer limit ($${(singleLimit / 100).toLocaleString()}); awaiting second listed signer.`,
          at: nowIso,
        });
        const upd = await db.query<OwnerApprovalRow>(
          `UPDATE app.owner_approval_items
              SET status = 'awaiting_second_signer', first_signer_name = $1, first_signed_at = now(),
                  requires_dual_approval = true, decision_note = $2, audit_history = $3::jsonb, updated_at = now()
            WHERE id = $4 RETURNING *`,
          [signer.full_name, b.note || "First signature recorded; waiting for second authorized signer", JSON.stringify(hist), id],
        );
        return {
          status: 200 as const,
          item: upd.rows[0],
          message: `First signature by ${signer.full_name} recorded. Waiting for a second distinct authorized signer.`,
        };
      }

      // Case C: Single-signer approval within limit
      hist.unshift({ actor: signer.full_name, action: "approved", note: b.note || "Approved by Owner", at: nowIso });
      const upd = await db.query<OwnerApprovalRow>(
        `UPDATE app.owner_approval_items
            SET status = 'approved', first_signer_name = $1, first_signed_at = now(),
                decision_note = $2, audit_history = $3::jsonb, updated_at = now()
          WHERE id = $4 RETURNING *`,
        [signer.full_name, b.note || "Approved & certified by Owner", JSON.stringify(hist), id],
      );

      // Propagate approval downstream cleanly
      if ((item.kind === "pm_quarterly_certify" || item.kind === "pm_monthly_package") && item.linked_entity_id) {
        await db.query(
          "UPDATE app.custody_exchanges SET status = CASE WHEN status = 'prepared_by_pm' THEN 'certified' ELSE status END, certified_by = $1, updated_at = now() WHERE id = $2",
          [signer.full_name, item.linked_entity_id],
        );
      } else if (item.kind === "pm_work_order_capex" && item.linked_entity_id) {
        await db.query("UPDATE app.property_work_orders SET status = 'in_progress', updated_at = now() WHERE id = $1", [item.linked_entity_id]);
      } else if (item.kind === "tax_appointment" && item.linked_entity_id) {
        await db.query("UPDATE app.tax_protest_cases SET status = 'protest_filed', updated_at = now() WHERE id = $1 AND status = 'evidence_ready'", [item.linked_entity_id]);
      }

      return { status: 200 as const, item: upd.rows[0], message: `Approved by ${signer.full_name} and synced across stakeholders.` };
    });

    if ("error" in outcome) {
      return c.json({ ok: false, error: outcome.error }, outcome.status);
    }
    return c.json({ ok: true, approval: outcome.item, message: outcome.message });
  });

  /** Owner Recalls a Sealed Packet With Mandatory Reason (Invalidates Counterparty Reliance). */
  r.post("/custody/:id/recall", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner"],
      requiredPermission: "packet.recall",
      actionLabel: "recall sealed Owner packet",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as { signer_name?: string; reason?: string };
    const signerName = String(b.signer_name ?? "").trim();
    const reason = String(b.reason ?? "").trim();
    if (!signerName || !reason) {
      return c.json({ ok: false, error: "Both authorized signer_name and a plain-English recall reason are required." }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);
    const out = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const sigRes = await db.query<AuthorizedSignerRow>(
        ctx.isDemo
          ? "SELECT * FROM app.owner_authorized_signers WHERE lower(full_name) = lower($1) AND active = true LIMIT 1"
          : "SELECT * FROM app.owner_authorized_signers WHERE lower(full_name) = lower($1) AND lower(email) = lower($2) AND active = true LIMIT 1",
        ctx.isDemo ? [signerName] : [signerName, ctx.email ?? ""],
      );
      if (!sigRes.rows[0]) {
        return { error: `Refused: "${signerName}" is not an authorized Owner signer.`, status: 403 as const };
      }
      const res = await db.query(
        `UPDATE app.custody_exchanges
            SET status = 'recalled', recall_reason = $1, recalled_by = $2, recalled_at = now(), updated_at = now()
          WHERE id = $3 RETURNING *`,
        [reason, sigRes.rows[0].full_name, id],
      );
      if (!res.rows[0]) return { error: "Custody package not found", status: 404 as const };
      return { status: 200 as const, pkg: res.rows[0] };
    });

    if ("error" in out) return c.json({ ok: false, error: out.error }, out.status);
    return c.json({
      ok: true,
      custody_package: out.pkg,
      notice: "Package recalled. Earlier Lender & Investor reliances no longer carry over and now display RECALLED with your reason.",
    });
  });

  // =========================================================================
  // 2. PROPERTY MANAGER ("THE KITCHEN") — VENDOR COI GATE, >$2.5K ESCALATION, PACKAGE PREP
  // =========================================================================

  r.get("/pm/vendors", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner", "pm"],
      surfaceLabel: "Property Manager Vendors",
    });
    if (!check.ok) return c.json(check.body, check.status);

    if (!opts.appPool) return c.json({ ok: true, vendors: [] });
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<PmVendorRow>("SELECT * FROM app.pm_vendors ORDER BY company_name ASC");
      return res.rows;
    });
    const today = new Date().toISOString().slice(0, 10);
    return c.json({
      ok: true,
      vendors: rows.map((v) => {
        const expIso = new Date(v.coi_expires_on).toISOString().slice(0, 10);
        return {
          ...v,
          coi_expires_on: expIso,
          coi_valid: expIso >= today,
        };
      }),
    });
  });

  /** Owner or PM Registers a Vendor + Certificate of Insurance (COI) Expiry Date. */
  r.post("/pm/vendors", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner", "pm"],
      actionLabel: "register Property Manager vendor COI",
    });
    if (!check.ok) return c.json(check.body, check.status);
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const b = (await c.req.json().catch(() => ({}))) as {
      company_name?: string;
      trade?: string;
      contact_name?: string;
      email?: string;
      coi_policy_number?: string;
      coi_coverage_cents?: number;
      coi_expires_on?: string;
    };
    const companyName = String(b.company_name ?? "").trim();
    const trade = String(b.trade ?? "").trim();
    const contactName = String(b.contact_name ?? "").trim();
    const email = String(b.email ?? "").trim().toLowerCase();
    const coiPolicy = String(b.coi_policy_number ?? "").trim();
    const coiExpiresOn = String(b.coi_expires_on ?? "").trim().slice(0, 10);
    if (!companyName || !trade || !contactName || !email || !coiPolicy || !/^\d{4}-\d{2}-\d{2}$/.test(coiExpiresOn)) {
      return c.json(
        {
          ok: false,
          error: "company_name, trade, contact_name, email, coi_policy_number, and coi_expires_on (YYYY-MM-DD) are required",
        },
        400,
      );
    }
    const coverageCents =
      typeof b.coi_coverage_cents === "number" && Number.isFinite(b.coi_coverage_cents) && b.coi_coverage_cents > 0
        ? Math.round(b.coi_coverage_cents)
        : 200_000_000;

    const vendor = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const ins = await db.query<PmVendorRow>(
        `INSERT INTO app.pm_vendors (
           id, org_id, company_name, trade, contact_name, email,
           coi_policy_number, coi_coverage_cents, coi_expires_on, active
         ) VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9::date, true)
         RETURNING *`,
        [
          `vnd_${randomBytes(5).toString("hex")}`,
          ctx.orgId,
          companyName,
          trade,
          contactName,
          email,
          coiPolicy,
          coverageCents,
          coiExpiresOn,
        ],
      );
      return ins.rows[0];
    });
    const today = new Date().toISOString().slice(0, 10);
    const expIso = vendor ? new Date(vendor.coi_expires_on).toISOString().slice(0, 10) : coiExpiresOn;
    return c.json({ ok: true, vendor: vendor ? { ...vendor, coi_expires_on: expIso, coi_valid: expIso >= today } : null }, 201);
  });

  /** PM Dispatches a Work Order — HARD-BLOCKS Expired Vendor COI & Auto-Escalates >$2,500 to Owner Hub! */
  r.post("/pm/work-orders", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner", "pm"],
      actionLabel: "dispatch Property Manager work order",
    });
    if (!check.ok) return c.json(check.body, check.status);
    const b = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      property_id?: string;
      property_name?: string;
      tenant_name?: string;
      category?: string;
      priority?: string;
      vendor_id?: string;
      estimated_cost_dollars?: number;
      description?: string;
    };
    const title = String(b.title ?? "").trim();
    if (!title) return c.json({ ok: false, error: "title is required" }, 400);
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const estDollars = Math.max(0, Number(b.estimated_cost_dollars ?? 0));
    const estCents = Math.round(estDollars * 100);
    const exceedsPmLimit = estCents > 250000; // $2,500 PM approval threshold

    const out = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      let vendor: PmVendorRow | null = null;
      if (b.vendor_id) {
        const vRes = await db.query<PmVendorRow>("SELECT * FROM app.pm_vendors WHERE id = $1 LIMIT 1", [b.vendor_id]);
        vendor = vRes.rows[0] ?? null;
        if (!vendor) return { error: "Selected vendor not found", status: 404 as const };
        const expDate = new Date(vendor.coi_expires_on).toISOString().slice(0, 10);
        const today = new Date().toISOString().slice(0, 10);
        if (expDate < today) {
          return {
            error: `COI Insurance Gate Blocked: ${vendor.company_name}'s Certificate of Insurance (${vendor.coi_policy_number}) expired on ${expDate}. Work cannot be dispatched until a valid COI is on file.`,
            status: 422 as const,
          };
        }
      }

      const woId = `wo_${Date.now().toString(36)}`;
      const status = exceedsPmLimit ? "awaiting_owner_approval" : "in_progress";
      const cat = ["hvac", "roof_structure", "electrical", "dock_door", "coi_insurance", "cam_inquiry", "other"].includes(String(b.category))
        ? String(b.category)
        : "other";
      const prio = ["low", "normal", "high", "urgent"].includes(String(b.priority)) ? String(b.priority) : "normal";
      const propName = String(b.property_name ?? "").trim();
      if (!propName) {
        return { error: "property_name is required (defaults are never substituted).", status: 400 as const };
      }
      const propId = String(b.property_id ?? propName).trim();
      const tenantName = String(b.tenant_name ?? "Building Common Area").trim();
      const parcelRid = String((b as Record<string, unknown>).parcel_record_id ?? "").trim() || null;

      const woRes = await db.query(
        `INSERT INTO app.property_work_orders
          (id, org_id, property_id, property_name, tenant_name, category, priority, title, description, estimated_cost_cents, status, created_by_role)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pm')
         RETURNING *`,
        [
          woId, ctx.orgId, propId, propName,
          tenantName, cat, prio, title,
          String(b.description ?? (vendor ? `Assigned to ${vendor.company_name} (COI verified through ${String(vendor.coi_expires_on).slice(0, 10)}).` : "")).trim(),
          estCents, status,
        ],
      );

      let ownerApprovalId: string | null = null;
      if (exceedsPmLimit) {
        ownerApprovalId = `apr_wo_${Date.now().toString(36)}`;
        const needsDual = estCents > 5000000; // > $50,000 requires 2 Owner signers
        await db.query(
          `INSERT INTO app.owner_approval_items
            (id, org_id, kind, source_stakeholder, property_id, property_name, parcel_record_id,
             title, executive_summary, amount_cents, requires_dual_approval, status, linked_entity_id, proof_payload)
           VALUES ($1,$2,'pm_work_order_capex','pm',$3,$4,$5,$6,$7,$8,$9,'pending',$10,$11::jsonb)`,
          [
            ownerApprovalId,
            ctx.orgId,
            propId,
            propName,
            parcelRid,
            `CapEx > $2,500 PM Limit: ${title}`,
            `PM priced work at $${estDollars.toLocaleString()}${vendor ? ` with COI-verified vendor ${vendor.company_name}` : ""}. ${needsDual ? "Exceeds $50,000 single-signer limit -> requires 2 Owner signers." : "Ready for 1-click Owner approval."}`,
            estCents,
            needsDual,
            woId,
            JSON.stringify({
              vendor: vendor?.company_name ?? "Assigned PM Vendor",
              coi_verified: Boolean(vendor),
              coi_expires: vendor ? String(vendor.coi_expires_on).slice(0, 10) : null,
              pm_limit_cents: 250000,
              work_order_id: woId,
            }),
          ],
        );
      }

      return { status: 201 as const, work_order: woRes.rows[0], escalated_to_owner: exceedsPmLimit, owner_approval_id: ownerApprovalId };
    });

    if ("error" in out) return c.json({ ok: false, error: out.error }, out.status);
    return c.json({ ok: true, ...out }, 201);
  });

  /** PM Drafts Monthly / Quarterly Owner Packet (PM drafts -> lands on Owner's plate; PM NEVER seals estoppels or rent rolls!). */
  r.post("/pm/prepare-package", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner", "pm"],
      actionLabel: "draft PM packet for Owner approval",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      period_label?: string;
      property_id?: string;
      property_name?: string;
      parcel_record_id?: string;
      counterparty_name?: string;
      collections_pct?: number;
      variance_note?: string;
    };
    const period = String(b.period_label ?? "").trim();
    const propName = String(b.property_name ?? "").trim();
    if (!period || !propName) {
      return c.json({ ok: false, error: "period_label and property_name are required (no demo defaults)." }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const out = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const pkgId = `pkg_pm_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
      const aprId = `apr_pkg_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
      const token = `tok_${randomBytes(6).toString("hex")}`;
      const facts: Array<Record<string, unknown>> = [
        { predicate: "period", value: period, label: "reported" },
        ...(b.collections_pct !== undefined && Number.isFinite(Number(b.collections_pct))
          ? [{ predicate: "collections_pct", value: Number(b.collections_pct), label: "reported" }]
          : []),
        { predicate: "prepared_by", value: ctx.displayName || ctx.org?.name || "Property Manager", label: "reported" },
      ];
      const realRoot = merkleRoot(facts.map((f) => leafHash(f)));
      const propId = String(b.property_id ?? propName).trim();
      const parcelRid = String(b.parcel_record_id ?? "").trim();
      const counterpartyName = String(b.counterparty_name ?? "Lender & Investor Recipients").trim();

      await db.query(
        `INSERT INTO app.custody_exchanges
          (id, org_id, property_id, property_name, parcel_record_id, kind, title, counterparty_name, facts, merkle_root, package_digest, share_token, status)
         VALUES ($1,$2,$3,$4,$5,'rent_roll',$6,$7,$8::jsonb,$9,$10,$11,'prepared_by_pm')`,
        [
          pkgId, ctx.orgId, propId, propName, parcelRid,
          `${period} Rent Roll & Operating Packet (PM Draft)`,
          counterpartyName,
          JSON.stringify(facts),
          realRoot, `sha256:${realRoot.slice(0, 48)}`, token,
        ],
      );

      const aprRes = await db.query<OwnerApprovalRow>(
        `INSERT INTO app.owner_approval_items
          (id, org_id, kind, source_stakeholder, property_id, property_name, parcel_record_id,
           title, executive_summary, amount_cents, requires_dual_approval, status, linked_entity_id, proof_payload)
         VALUES ($1,$2,'pm_quarterly_certify','pm',$3,$4,$5,$6,$7,0,false,'pending',$8,$9::jsonb)
         RETURNING *`,
        [
          aprId, ctx.orgId, propId, propName, parcelRid || null,
          `${period} Rent Roll Packet Drafted by PM — Ready for Owner Seal`,
          `PM drafted ${period} operating packet${b.collections_pct !== undefined ? ` (collections ${Number(b.collections_pct)}%)` : ""}${b.variance_note ? `: ${b.variance_note}` : ""}. Ready for authorized Owner signer review and seal.`,
          pkgId,
          JSON.stringify({ prepared_by: ctx.displayName || "Property Manager", custody_package_id: pkgId, period, variance_note: b.variance_note ?? null }),
        ],
      );
      return { custody_package_id: pkgId, approval: aprRes.rows[0] };
    });

    return c.json({ ok: true, ...out }, 201);
  });

  // =========================================================================
  // 3. TENANT <-> PM FINDING-BY-FINDING EXPENSE DISPUTES (HAND-OFF #8)
  // =========================================================================

  async function resolveBoundTenantLease(ctx: Awaited<ReturnType<typeof resolveCtx>>) {
    const ownerWs = await loadWorkspaceState<{
      leases?: Array<Record<string, unknown>>;
      properties?: Array<Record<string, unknown>>;
    }>(opts.appPool, ctx.orgId, "owner", () => ({ leases: [], properties: [] }));
    const callerEmail = (ctx.email ?? "").trim().toLowerCase();
    const callerOrgName = (ctx.org?.name ?? "").trim().toLowerCase();
    const lease =
      (ownerWs.leases || []).find((l) => {
        const lEmail = String(l.tenant_email ?? "").trim().toLowerCase();
        const lName = String(l.tenant_name ?? "").trim().toLowerCase();
        return (callerEmail && lEmail === callerEmail) || (callerOrgName && lName === callerOrgName);
      }) ?? null;
    const prop = lease ? (ownerWs.properties || []).find((p) => p.id === lease.property_id) ?? null : null;
    return { lease, prop };
  }

  r.get("/disputes", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner", "pm", "tenant"],
      surfaceLabel: "CAM Expense Disputes",
    });
    if (!check.ok) return c.json(check.body, check.status);

    if (!opts.appPool) return c.json({ ok: true, disputes: [] });
    let tenantScopeName: string | null = null;
    if (!ctx.isDemo && ctx.role === "tenant") {
      const bound = await resolveBoundTenantLease(ctx);
      tenantScopeName = String(bound.lease?.tenant_name ?? ctx.org?.name ?? "").trim().toLowerCase();
    }
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      if (tenantScopeName !== null) {
        if (!tenantScopeName) return [];
        const res = await db.query<ExpenseDisputeRow>(
          "SELECT * FROM app.expense_disputes WHERE archived_at IS NULL AND lower(tenant_name) = $1 ORDER BY created_at DESC LIMIT 30",
          [tenantScopeName],
        );
        return res.rows;
      }
      const res = await db.query<ExpenseDisputeRow>(
        "SELECT * FROM app.expense_disputes WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 30",
      );
      return res.rows;
    });
    return c.json({ ok: true, disputes: rows });
  });

  r.post("/disputes", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["tenant", "owner"],
      actionLabel: "submit CAM expense dispute",
    });
    if (!check.ok) return c.json(check.body, check.status);
    const b = (await c.req.json().catch(() => ({}))) as {
      tenant_name?: string;
      property_id?: string;
      property_name?: string;
      lease_record_id?: string;
      statement_year?: number;
      title?: string;
      category?: string;
      disputed_dollars?: number;
      lease_section?: string;
      lease_quote?: string;
      tenant_note?: string;
    };
    const title = String(b.title ?? "").trim();
    const disputedDollars = Number(b.disputed_dollars ?? 0);
    const leaseSection = String(b.lease_section ?? "").trim();
    if (!title || disputedDollars <= 0 || !leaseSection) {
      return c.json({ ok: false, error: "title, positive disputed_dollars, and lease_section citation are required" }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    let tenantName = String(b.tenant_name ?? "").trim();
    let propName = String(b.property_name ?? "").trim();
    let propId = String(b.property_id ?? "").trim();
    let leaseRecordId = String(b.lease_record_id ?? "").trim() || null;

    if (ctx.role === "tenant") {
      const bound = await resolveBoundTenantLease(ctx);
      if (!bound.lease) {
        return c.json({ ok: false, error: "Forbidden: no active lease is bound to your tenant account." }, 403);
      }
      tenantName = String(bound.lease.tenant_name);
      propName = String(bound.prop?.name ?? propName);
      propId = String(bound.lease.property_id ?? propId);
      leaseRecordId = typeof bound.lease.lease_record_id === "string" ? bound.lease.lease_record_id : leaseRecordId;
    }

    if (!tenantName || !propName) {
      return c.json({ ok: false, error: "tenant_name and property_name are required" }, 400);
    }

    const id = `disp_${Date.now().toString(36)}`;
    const disputedCents = Math.round(disputedDollars * 100);
    const finding: DisputeFinding = {
      id: `fnd_${Date.now().toString(36)}`,
      category: String(b.category ?? "CAM Expense Line Item").trim(),
      disputed_cents: disputedCents,
      lease_section: leaseSection,
      lease_quote: String(b.lease_quote ?? "").trim(),
      tenant_note: String(b.tenant_note ?? "").trim(),
      status: "open",
      pm_reply: null,
      credited_cents: 0,
    };

    const row = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<ExpenseDisputeRow>(
        `INSERT INTO app.expense_disputes
          (id, org_id, property_id, property_name, lease_record_id, tenant_name, statement_year,
           title, total_disputed_cents, total_credited_cents, status, findings, audit_history)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,'open',$10::jsonb,$11::jsonb)
         RETURNING *`,
        [
          id, ctx.orgId, propId || propName, propName, leaseRecordId,
          tenantName, Number(b.statement_year ?? new Date().getUTCFullYear() - 1),
          title, disputedCents, JSON.stringify([finding]),
          JSON.stringify([{ actor: tenantName, action: "submitted_finding", amount_cents: disputedCents, at: new Date().toISOString() }]),
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, dispute: row }, 201);
  });

  /** PM Replies Finding-by-Finding (Credit Approved OR Denied with Reason) -> Keeps Busywork Out of Owner Inbox! */
  r.post("/disputes/:id/reply", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["owner", "pm"],
      actionLabel: "reply to CAM expense dispute",
    });
    if (!check.ok) return c.json(check.body, check.status);
    const b = (await c.req.json().catch(() => ({}))) as {
      finding_id?: string;
      decision?: "credit_approved" | "denied_with_reason";
      credit_dollars?: number;
      pm_reply?: string;
    };
    if (!b.finding_id || !b.pm_reply) {
      return c.json({ ok: false, error: "finding_id and pm_reply are required" }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<ExpenseDisputeRow>("SELECT * FROM app.expense_disputes WHERE id = $1 LIMIT 1", [id]);
      const disp = res.rows[0];
      if (!disp) return null;

      const findings: DisputeFinding[] = Array.isArray(disp.findings) ? [...disp.findings] : [];
      const target = findings.find((f) => f.id === b.finding_id);
      if (!target) return null;

      target.status = b.decision === "denied_with_reason" ? "denied_with_reason" : "credit_approved";
      target.pm_reply = String(b.pm_reply).trim();
      target.credited_cents =
        target.status === "credit_approved"
          ? Math.round(Number(b.credit_dollars ?? target.disputed_cents / 100) * 100)
          : 0;

      const totalCredited = findings.reduce((s, f) => s + Number(f.credited_cents || 0), 0);
      const allAnswered = findings.every((f) => f.status !== "open");
      const nextStatus = allAnswered ? (totalCredited > 0 ? "resolved" : "pm_responded") : "partially_credited";
      const hist = [
        { actor: "Property Manager", action: target.status, finding_id: target.id, credited_cents: target.credited_cents, reply: target.pm_reply, at: new Date().toISOString() },
        ...(Array.isArray(disp.audit_history) ? disp.audit_history : []),
      ];

      const upd = await db.query<ExpenseDisputeRow>(
        `UPDATE app.expense_disputes
            SET findings = $1::jsonb, total_credited_cents = $2, status = $3, audit_history = $4::jsonb, updated_at = now()
          WHERE id = $5 RETURNING *`,
        [JSON.stringify(findings), totalCredited, nextStatus, JSON.stringify(hist), id],
      );
      return upd.rows[0];
    });

    if (!updated) return c.json({ ok: false, error: "Dispute or finding not found" }, 404);
    return c.json({ ok: true, dispute: updated });
  });

  /** Tenant Withdraws Expense Dispute With Reason (Preserved on Record for PM & Owner!). */
  r.post("/disputes/:id/withdraw", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["tenant", "owner"],
      actionLabel: "withdraw CAM dispute",
    });
    if (!check.ok) return c.json(check.body, check.status);
    const b = (await c.req.json().catch(() => ({}))) as { reason?: string };
    const reason = String(b.reason ?? "").trim();
    if (!reason) return c.json({ ok: false, error: "A plain-English withdrawal reason is required." }, 400);
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    let allowedTenantLower: string | null = null;
    if (ctx.role === "tenant") {
      const bound = await resolveBoundTenantLease(ctx);
      allowedTenantLower = String(bound.lease?.tenant_name ?? ctx.org?.name ?? "").trim().toLowerCase();
      if (!allowedTenantLower) {
        return c.json({ ok: false, error: "Forbidden: no active lease is bound to your tenant account." }, 403);
      }
    }

    const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const cur = await db.query<ExpenseDisputeRow>("SELECT * FROM app.expense_disputes WHERE id = $1 LIMIT 1", [id]);
      if (!cur.rows[0]) return { status: 404 as const };
      if (allowedTenantLower && cur.rows[0].tenant_name.trim().toLowerCase() !== allowedTenantLower) {
        return { status: 403 as const };
      }
      const hist = [
        { actor: cur.rows[0].tenant_name, action: "withdrawn", reason, at: new Date().toISOString() },
        ...(Array.isArray(cur.rows[0].audit_history) ? cur.rows[0].audit_history : []),
      ];
      const res = await db.query<ExpenseDisputeRow>(
        `UPDATE app.expense_disputes
            SET status = 'withdrawn', withdrawal_reason = $1, audit_history = $2::jsonb, updated_at = now()
          WHERE id = $3 RETURNING *`,
        [reason, JSON.stringify(hist), id],
      );
      return { status: 200 as const, row: res.rows[0] };
    });
    if (updated.status === 404) return c.json({ ok: false, error: "Dispute not found" }, 404);
    if (updated.status === 403) return c.json({ ok: false, error: "Forbidden: cannot withdraw another tenant's dispute" }, 403);
    return c.json({ ok: true, dispute: updated.row });
  });

  // =========================================================================
  // 4. TENANT -> BROKER SPACE REQUIREMENTS & PROPOSALS (HAND-OFF #9)
  // =========================================================================

  r.get("/tenant/requirements", async (c) => {
    const ctx = await resolveCtx(c, "broker");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant", "tenant"],
      surfaceLabel: "Tenant Space Requirements",
    });
    if (!check.ok) return c.json(check.body, check.status);

    if (!opts.appPool) return c.json({ ok: true, requirements: [] });
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<SpaceRequirementRow>(
        "SELECT * FROM app.tenant_space_requirements WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 30",
      );
      return res.rows;
    });
    return c.json({ ok: true, requirements: rows });
  });

  r.post("/tenant/requirements", async (c) => {
    const ownerCtx = await resolveCtx(c, "owner");
    const check = guardMutation(ownerCtx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["tenant", "owner"],
      actionLabel: "submit tenant space requirement",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const tenantName =
      ownerCtx.role === "tenant" && ownerCtx.org?.name
        ? ownerCtx.org.name
        : String(b.tenant_name ?? "").trim();
    const submarket = String(b.submarket ?? "").trim();
    const minSf = Number(b.min_sf);
    const maxSf = Number(b.max_sf);
    if (!tenantName || !submarket || !Number.isFinite(minSf) || minSf <= 0 || !Number.isFinite(maxSf) || maxSf < minSf) {
      return c.json({ ok: false, error: "tenant_name, submarket, and valid min_sf <= max_sf (> 0) are required." }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const id = `req_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    const targetBrokerOrg =
      typeof b.broker_org_id === "string" && /^[0-9a-f-]{36}$/i.test(b.broker_org_id)
        ? b.broker_org_id
        : ownerCtx.orgId;
    const targetRateCents =
      b.target_rate_psf !== undefined && Number(b.target_rate_psf) > 0 ? Math.round(Number(b.target_rate_psf) * 100) : 0;

    const row = await withOrg(opts.appPool, ownerCtx.orgId, async (db) => {
      const res = await db.query<SpaceRequirementRow>(
        `INSERT INTO app.tenant_space_requirements
          (id, org_id, broker_org_id, tenant_name, contact_name, contact_email, submarket,
           asset_class, min_sf, max_sf, target_rate_psf_cents, target_move_in_date, requirements_notes, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'sent_to_broker')
         RETURNING *`,
        [
          id,
          ownerCtx.orgId,
          targetBrokerOrg,
          tenantName,
          String(b.contact_name ?? ownerCtx.displayName ?? "").trim(),
          String(b.contact_email ?? ownerCtx.email ?? "").trim(),
          submarket,
          String(b.asset_class ?? "Commercial").trim(),
          Math.round(minSf),
          Math.round(maxSf),
          targetRateCents,
          String(b.target_move_in_date ?? "").trim(),
          String(b.requirements_notes ?? "").trim() || null,
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, requirement: row }, 201);
  });

  /** Broker Sends Space Proposal Back to Tenant (F1 & F18 Fix: zero invented specs + automatic in-house Intermediary check!). */
  r.post("/tenant/requirements/:id/proposal", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c, "broker");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.deals.write",
      actionLabel: "send tenant space proposal",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      building_name?: string;
      parcel_record_id?: string;
      available_sf?: number;
      area_basis?: "rentable" | "usable" | "gross";
      asking_rate_psf?: number;
      rent_basis?: string;
      ti_allowance_psf?: number;
      free_rent_months?: number;
      landlord_proposal_source?: string;
      broker_note?: string;
    };
    const buildingName = String(b.building_name ?? "").trim();
    const availableSf = Number(b.available_sf);
    const askingRatePsf = Number(b.asking_rate_psf);
    if (!buildingName || !Number.isFinite(availableSf) || availableSf <= 0 || !Number.isFinite(askingRatePsf) || askingRatePsf <= 0) {
      return c.json({
        ok: false,
        error: "building_name, positive available_sf, and positive asking_rate_psf are required (defaults are never filled in).",
      }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    // F18: Check if this brokerage also lists the proposed building -> triggers Tex. Occ. Code §1101.559 Intermediary requirement!
    const brokerWs = await loadWorkspaceState<{ listings?: Array<{ name?: string; record_id?: string }> }>(
      opts.appPool,
      ctx.orgId,
      "broker",
      () => ({ listings: [] }),
    );
    const parcelRid = String(b.parcel_record_id ?? "").trim() || null;
    const isFirmListing = (brokerWs.listings || []).some(
      (l) =>
        (l.name && l.name.toLowerCase() === buildingName.toLowerCase()) ||
        (parcelRid && l.record_id && l.record_id === parcelRid),
    );

    const proposal = {
      id: `prop_opt_${Date.now().toString(36)}`,
      building_name: buildingName,
      parcel_record_id: parcelRid,
      available_sf: Math.round(availableSf),
      area_basis: b.area_basis ?? "rentable",
      asking_rate_psf: askingRatePsf,
      rent_basis: String(b.rent_basis ?? "$/SF/yr NNN").trim(),
      ti_allowance_psf:
        b.ti_allowance_psf !== undefined && Number.isFinite(Number(b.ti_allowance_psf))
          ? Math.max(0, Number(b.ti_allowance_psf))
          : null,
      free_rent_months:
        b.free_rent_months !== undefined && Number.isFinite(Number(b.free_rent_months))
          ? Math.max(0, Number(b.free_rent_months))
          : null,
      provenance_label: "reported",
      source: String(b.landlord_proposal_source ?? `Reported per landlord proposal (${buildingName})`).trim(),
      broker_note: String(b.broker_note ?? "").trim() || null,
      intermediary_disclosure_required: isFirmListing,
      sent_at: new Date().toISOString(),
    };

    const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<SpaceRequirementRow>(
        `UPDATE app.tenant_space_requirements
            SET broker_proposals = jsonb_build_array($1::jsonb) || broker_proposals,
                status = 'proposals_sent',
                updated_at = now()
          WHERE id = $2 AND archived_at IS NULL RETURNING *`,
        [JSON.stringify(proposal), id],
      );
      return res.rows[0];
    });
    if (!updated) return c.json({ ok: false, error: "Space requirement not found" }, 404);
    return c.json({
      ok: true,
      requirement: updated,
      proposal,
      intermediary_warning: isFirmListing
        ? "Intermediary Notice (Tex. Occ. Code §§1101.559–1101.560): Your brokerage also lists this property. Written Intermediary consent from both Landlord and Tenant is required before negotiating."
        : null,
    }, 201);
  });

  /** Broker Converts Tenant Space Requirement -> Persisted Deal OS Tenant-Rep Deal (F13, F18, F21 Fix). */
  r.post("/tenant/requirements/:id/convert", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c, "broker");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.deals.write",
      actionLabel: "convert tenant requirement into Tenant Rep deal",
    });
    if (!check.ok) return c.json(check.body, check.status);
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const b = (await c.req.json().catch(() => ({}))) as {
      agreed_fee_pct?: number;
      term_years?: number;
      representation_agreement_signed?: boolean;
      iabs_delivered?: boolean;
      intermediary_consent_signed?: boolean;
    };

    const reqRow = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<SpaceRequirementRow>(
        "SELECT * FROM app.tenant_space_requirements WHERE id = $1 AND archived_at IS NULL LIMIT 1",
        [id],
      );
      return res.rows[0];
    });
    if (!reqRow) return c.json({ ok: false, error: "Space requirement not found" }, 404);
    if (reqRow.status === "converted_to_deal" || reqRow.converted_deal_id) {
      return c.json({ ok: false, error: `Space requirement already converted to deal ${reqRow.converted_deal_id}` }, 409);
    }

    const avgSf = Math.round((reqRow.min_sf + reqRow.max_sf) / 2);
    const ratePsf = Number(reqRow.target_rate_psf_cents || 0) / 100;
    const termYears = b.term_years && Number(b.term_years) > 0 ? Number(b.term_years) : 0;
    const totalLeaseVal = ratePsf > 0 && termYears > 0 ? Math.round(avgSf * ratePsf * termYears) : 0;
    const agreedFeePct = b.agreed_fee_pct !== undefined && Number(b.agreed_fee_pct) >= 0 ? Number(b.agreed_fee_pct) : null;
    const fee = agreedFeePct !== null && totalLeaseVal > 0 ? Math.round((totalLeaseVal * agreedFeePct) / 100) : 0;
    const dealId = `d_treq_${Date.now().toString(36)}`;

    const hasInHouseProposal = (reqRow.broker_proposals || []).some(
      (p) => Boolean((p as Record<string, unknown>).intermediary_disclosure_required),
    );

    const brokerWs = await loadWorkspaceState<{ deals: Array<Record<string, unknown>>; activity: Array<Record<string, unknown>> }>(
      opts.appPool,
      ctx.orgId,
      "broker",
      () => ({ deals: [], activity: [] }),
    );
    const newDeal = {
      id: dealId,
      title: `${reqRow.tenant_name} — ${Math.round(avgSf / 1000)}k SF Tenant Rep (${reqRow.submarket})`,
      submarket: reqRow.submarket,
      asset_class: reqRow.asset_class,
      deal_side: "lease_tenant",
      volume: totalLeaseVal,
      fee,
      stage: "prospecting",
      record_id: "",
      trec: b.representation_agreement_signed
        ? "Tenant Rep Agreement Signed (§1101.806)"
        : "Tenant Rep · Written Agreement Needed (§1101.806)",
      representation_agreement_signed: Boolean(b.representation_agreement_signed),
      iabs_delivered: Boolean(b.iabs_delivered),
      intermediary: {
        active: hasInHouseProposal,
        written_consent: Boolean(b.intermediary_consent_signed),
      },
      commission_schedule:
        agreedFeePct !== null
          ? { pct_of_base_rent: agreedFeePct, installments: "50% at lease execution, 50% at rent commencement / occupancy" }
          : null,
      created_at: new Date().toISOString(),
    };
    brokerWs.deals = [newDeal, ...(brokerWs.deals || [])];
    brokerWs.activity = [
      {
        id: `act_${Date.now().toString(36)}`,
        time: new Date().toISOString().slice(11, 16) + " UTC",
        action_text: `Converted Tenant Space Requirement from ${reqRow.tenant_name} into Tenant Rep deal`,
        badge: "Tenant Rep",
        badge_class: "green",
      },
      ...(brokerWs.activity || []),
    ];
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", brokerWs);

    await withOrg(opts.appPool, ctx.orgId, async (db) => {
      await db.query(
        "UPDATE app.tenant_space_requirements SET status = 'converted_to_deal', converted_deal_id = $1, updated_at = now() WHERE id = $2",
        [dealId, id],
      );
    });

    return c.json({ ok: true, deal: newDeal, requirement_id: id }, 201);
  });

  // =========================================================================
  // 5. BROKER CONFIDENTIAL SALE MEMORANDUM (OM) NDA & >$10M GATE
  // =========================================================================

  r.get("/broker/om-releases", async (c) => {
    const ctx = await resolveCtx(c, "broker");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["broker", "agent", "assistant"],
      surfaceLabel: "Confidential Offering Releases",
    });
    if (!check.ok) return c.json(check.body, check.status);

    if (!opts.appPool) return c.json({ ok: true, releases: [] });
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<BrokerOmReleaseRow>(
        "SELECT * FROM app.broker_om_releases WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 30",
      );
      return res.rows;
    });
    return c.json({ ok: true, releases: rows });
  });

  r.post("/broker/om-releases", async (c) => {
    const ctx = await resolveCtx(c, "broker");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "crm.kits.edit",
      actionLabel: "prepare confidential offering release",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as {
      listing_id?: string;
      listing_name?: string;
      parcel_record_id?: string;
      asking_price_dollars?: number;
      recipient_name?: string;
      recipient_firm?: string;
      recipient_email?: string;
      prepared_by_agent?: string;
      nda_accepted?: boolean;
    };
    const listingName = String(b.listing_name ?? "").trim();
    const recipientName = String(b.recipient_name ?? "").trim();
    const recipientEmail = String(b.recipient_email ?? "").trim();
    if (!listingName || !recipientName || !recipientEmail) {
      return c.json({ ok: false, error: "listing_name, recipient_name, and recipient_email are required" }, 400);
    }
    if (b.asking_price_dollars === undefined || !Number.isFinite(Number(b.asking_price_dollars)) || Number(b.asking_price_dollars) <= 0) {
      return c.json({ ok: false, error: "Explicit asking_price_dollars (> 0) is required (no $12.5M default)." }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    // F8 Fix: Managing Broker always approves when prepared by Agent/Assistant OR above $10M;
    // and prefer Offering Packets where the buyer accepts the NDA gate directly on their link!
    const askingCents = Math.round(Number(b.asking_price_dollars) * 100);
    const requiresBroker = ctx.role !== "broker" || askingCents > 1_000_000_000;
    const buyerSignedNda = Boolean(b.nda_accepted);
    if (!buyerSignedNda) {
      return c.json({
        ok: false,
        error: "Confidentiality Gate: Offering Packages require buyer-signed NDA acceptance (use an Offering Packet link with forced NDA gate, or confirm signed CA on file).",
      }, 422);
    }
    const status = requiresBroker ? "awaiting_broker_approval" : "released";
    const id = `omr_${Date.now().toString(36)}`;
    const token = `omtok_${randomBytes(12).toString("hex")}`;

    const row = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<BrokerOmReleaseRow>(
        `INSERT INTO app.broker_om_releases
          (id, org_id, listing_id, listing_name, parcel_record_id, asking_price_cents, recipient_name, recipient_firm,
           recipient_email, prepared_by_agent, nda_accepted, nda_accepted_at, requires_broker_approval, status, release_token)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,now(),$11,$12,$13)
         RETURNING *`,
        [
          id,
          ctx.orgId,
          String(b.listing_id ?? "").trim() || null,
          listingName,
          String(b.parcel_record_id ?? "").trim() || null,
          askingCents,
          recipientName,
          String(b.recipient_firm ?? "").trim(),
          recipientEmail.toLowerCase(),
          String(b.prepared_by_agent ?? ctx.displayName ?? ctx.role).trim(),
          requiresBroker,
          status,
          token,
        ],
      );
      return res.rows[0];
    });
    return c.json({
      ok: true,
      release: row,
      message: requiresBroker
        ? "Confidential offering held pending Managing Broker approval."
        : "Confidential offering released to named recipient.",
    }, 201);
  });

  r.post("/broker/om-releases/:id/approve", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c, "broker");
    const check = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker"],
      requiredPermission: "crm.kits.approve",
      actionLabel: "approve confidential offering release",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const b = (await c.req.json().catch(() => ({}))) as { broker_name?: string };
    const brokerName = String(b.broker_name ?? ctx.displayName ?? "Managing Broker").trim();
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const row = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<BrokerOmReleaseRow>(
        `UPDATE app.broker_om_releases
            SET status = 'released', approved_by_broker = $1, approved_at = now(), updated_at = now()
          WHERE id = $2 AND status = 'awaiting_broker_approval' AND archived_at IS NULL RETURNING *`,
        [brokerName, id],
      );
      return res.rows[0];
    });
    if (!row) return c.json({ ok: false, error: "Offering release not found or not awaiting Managing Broker approval" }, 409);
    return c.json({ ok: true, release: row });
  });

  // =========================================================================
  // 6. ROLE-SCOPED LIVE FACTLOT DATABASE ACCESS (cre-record-pg)
  // =========================================================================

  r.get("/factlot-db", async (c) => {
    const role = String(c.req.query("role") ?? "owner").trim();
    const county = String(c.req.query("county") ?? "201").trim(); // Default Harris County
    const type = String(c.req.query("type") ?? "").trim();
    const q = String(c.req.query("q") ?? "").trim();
    const limit = Math.min(12, Math.max(1, Number(c.req.query("limit") ?? 6)));

    const params = new URLSearchParams({ op: "search", state: "48", county, limit: String(limit) });
    if (type) params.set("type", type);
    if (q) params.set("q", q);

    try {
      const res = await fetch(`${RECORD_PUBLIC_URL}/app?${params.toString()}`, {
        signal: AbortSignal.timeout(10000),
      });
      const json = (await res.json()) as { result?: { rows?: unknown[]; total?: number } };
      const scopeNotes: Record<string, string> = {
        owner: "Owner Portfolio Benchmark · Live Texas Appraisal Roll (cre-record-pg)",
        pm: "Property Manager Building & Tax Roll Reference (cre-record-pg)",
        tenant: "Tenant Site Selection & Market Benchmark · Public Record Only (cre-record-pg)",
        broker: "Brokerage Prospecting & Verified Listing Provenance (cre-record-pg)",
        tax_consultant: "Tax Consultant Peer Roll — Public-Record Comparables (Not Your Clients)",
      };
      return c.json({
        ok: true,
        role,
        scope_label: scopeNotes[role] ?? "FactLot Live Public-Record Database",
        source: "FactLot Hosted Public-Record Registry (1,099,275 US / 323,785 TX / 87,717 Harris County commercial parcels)",
        rows: json.result?.rows ?? [],
        total: json.result?.total ?? (json.result?.rows?.length ?? 0),
      });
    } catch (err) {
      return c.json({ ok: false, error: `FactLot database lookup error: ${err instanceof Error ? err.message : String(err)}` }, 502);
    }
  });

  // =========================================================================
  // 7. DOWNLOADABLE EXPORTS: .ICS CRITICAL DATES CALENDAR & .CSV RENT ROLL
  // =========================================================================

  r.get("/export/calendar.ics", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner", "pm", "tenant", "broker", "agent", "assistant"],
      surfaceLabel: "CRE Critical Dates Calendar",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const rawRole = String(c.req.query("role") ?? ctx.role).trim().toLowerCase();
    const role = !ctx.isDemo
      ? ctx.role
      : (STAKEHOLDER_ROLES as readonly string[]).includes(rawRole)
        ? rawRole
        : "owner";

    const ownerWs = await loadWorkspaceState<{
      leases?: Array<Record<string, unknown>>;
      properties?: Array<Record<string, unknown>>;
    }>(opts.appPool, ctx.orgId, "owner", () => ({ leases: [], properties: [] }));
    const propById = new Map((ownerWs.properties || []).map((p) => [String(p.id), String(p.name || "Houston Property")]));
    let leases = ownerWs.leases || [];

    if (!ctx.isDemo && ctx.role === "tenant") {
      const callerEmail = (ctx.email ?? "").trim().toLowerCase();
      const callerOrg = (ctx.org?.name ?? "").trim().toLowerCase();
      leases = leases.filter(
        (l) =>
          (callerEmail && String(l.tenant_email ?? "").toLowerCase() === callerEmail) ||
          (callerOrg && String(l.tenant_name ?? "").toLowerCase() === callerOrg),
      );
    } else if (ctx.isDemo && role === "tenant") {
      const tenantFilter = String(c.req.query("tenant") ?? "").trim().toLowerCase();
      leases = tenantFilter ? leases.filter((l) => String(l.tenant_name || "").toLowerCase() === tenantFilter) : leases.slice(0, 1);
    }

    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//FactLot OS//CRE Critical Dates Calendar//EN",
      "CALSCALE:GREGORIAN",
      `X-WR-CALNAME:FactLot CRE Critical Dates (${role.toUpperCase()})`,
    ];

    // F20 & T36 Fix: Export Rent Commencement, Renewal/Option Notice Deadlines, and Expiration — NEVER invent 2029-12-31 for missing dates!
    for (const l of leases) {
      const leaseUidBase = safeIcsText(l.lease_record_id || l.id || "lse");
      const tenantLabel = safeIcsText(l.tenant_name || "Commercial Tenant");
      const propName = safeIcsText(l.property_name || propById.get(String(l.property_id)) || "Houston Property");
      const provLabel = safeIcsText(l.source_ref || "Reported lease record");

      const rentComm = String(l.rent_commencement_on || "").trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(rentComm)) {
        const dt = rentComm.replace(/-/g, "");
        lines.push(
          "BEGIN:VEVENT",
          `UID:${leaseUidBase}-rentcomm-${dt}@factlot.com`,
          `DTSTART;VALUE=DATE:${dt}`,
          `SUMMARY:Rent Commencement — ${tenantLabel} (${propName})`,
          `DESCRIPTION:Lease ${leaseUidBase} (${provLabel}) · Free-rent abatement ends / billing & second commission installment clock.`,
          "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P14D", "DESCRIPTION:14 days until Rent Commencement", "END:VALARM",
          "END:VEVENT",
        );
      }

      const optNotice = String(l.next_option_notice_on || "").trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(optNotice)) {
        const dt = optNotice.replace(/-/g, "");
        lines.push(
          "BEGIN:VEVENT",
          `UID:${leaseUidBase}-optnotice-${dt}@factlot.com`,
          `DTSTART;VALUE=DATE:${dt}`,
          `SUMMARY:Option / Renewal Notice Deadline — ${tenantLabel} (${propName})`,
          `DESCRIPTION:Lease ${leaseUidBase} (${provLabel}) · Written option notice deadline.`,
          "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P90D", "DESCRIPTION:90 days until Option Notice Deadline", "END:VALARM",
          "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P30D", "DESCRIPTION:30 days until Option Notice Deadline", "END:VALARM",
          "END:VEVENT",
        );
      }

      const expRaw = String(l.expiration_on || l.end_date || "").trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(expRaw)) {
        const exp = expRaw.replace(/-/g, "");
        lines.push(
          "BEGIN:VEVENT",
          `UID:${leaseUidBase}-exp-${exp}@factlot.com`,
          `DTSTART;VALUE=DATE:${exp}`,
          `SUMMARY:Lease Expiration — ${tenantLabel} (${propName})`,
          `DESCRIPTION:Lease ${leaseUidBase} (${provLabel}) · Alarms at 365, 180, 90, and 30 days.`,
          "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P365D", "DESCRIPTION:12-month Lease Rollover & Renewal Window", "END:VALARM",
          "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P180D", "DESCRIPTION:180-day Lease Rollover Window", "END:VALARM",
          "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P90D", "DESCRIPTION:90-day Lease Expiration Reminder", "END:VALARM",
          "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P30D", "DESCRIPTION:30-day Final Lease Critical Date & 60-day Deposit Clock Prep", "END:VALARM",
          "END:VEVENT",
        );
      }
    }

    // F20 Fix: Export actual per-property statutory protest deadlines from tax cases (never hardcode 2026-05-28 as "Verified"!)
    if (role !== "tenant" && opts.appPool) {
      const taxRows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const res = await db.query<{ id: string; property_name: string; notice_delivered_date: string; protest_deadline: string }>(
          "SELECT id, property_name, notice_delivered_date, protest_deadline FROM app.tax_protest_cases WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT 25",
        );
        return res.rows;
      }).catch(() => []);
      for (const tc of taxRows) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(tc.protest_deadline)) {
          const dt = tc.protest_deadline.replace(/-/g, "");
          lines.push(
            "BEGIN:VEVENT",
            `UID:tx-protest-${safeIcsText(tc.id)}-${dt}@factlot.com`,
            `DTSTART;VALUE=DATE:${dt}`,
            `SUMMARY:TX §41.44 Tax Protest Deadline — ${safeIcsText(tc.property_name)}`,
            `DESCRIPTION:Calculated from notice date ${safeIcsText(tc.notice_delivered_date)} via rules_tx_property_tax_protest_deadline (Tex. Tax Code §41.44).`,
            "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P14D", "DESCRIPTION:14 days until TX §41.44 protest deadline", "END:VALARM",
            "END:VEVENT",
          );
        }
      }
    }

    lines.push("END:VCALENDAR");
    c.header("content-type", "text/calendar; charset=utf-8");
    c.header("content-disposition", `attachment; filename="factlot-${role}-critical-dates.ics"`);
    return c.body(lines.join("\r\n"));
  });

  r.get("/export/rent-roll.csv", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardWorkspaceRead(ctx, {
      allowedRoles: ["owner", "pm"],
      surfaceLabel: "Building Rent Roll CSV",
    });
    if (!check.ok) return c.json(check.body, check.status);

    const ownerWs = await loadWorkspaceState<{
      leases?: Array<Record<string, unknown>>;
      properties?: Array<Record<string, unknown>>;
    }>(opts.appPool, ctx.orgId, "owner", () => ({ leases: [], properties: [] }));
    const propById = new Map((ownerWs.properties || []).map((p) => [String(p.id), String(p.name || "Houston Property")]));
    const headers = [
      "Lease Record ID", "Property", "Suite", "Tenant", "Lease Type",
      "Area Basis", "Leased SF", "Monthly Base Rent ($)", "Annual Base Rent ($)",
      "Commencement", "Rent Commencement", "Expiration Date", "Security Deposit ($)",
      "Open Balance ($)", "Provenance Label",
    ];
    const rows = (ownerWs.leases || []).map((l) => {
      const mRent = Number(l.base_rent_cents_mo ?? l.monthly_base_rent_cents ?? 0) / 100;
      const dep = Number(l.security_deposit_cents ?? 0) / 100;
      const openCents =
        l.billed_ytd_cents !== undefined
          ? Math.max(0, Number(l.billed_ytd_cents || 0) - Number(l.collected_ytd_cents || 0))
          : Number(l.delinquency_cents || 0);
      return [
        l.lease_record_id || l.id,
        l.property_name || propById.get(String(l.property_id)) || "Houston Property",
        l.suite_label || l.suite || "",
        l.tenant_name,
        l.lease_type || "NNN",
        l.area_basis || "rentable",
        l.rentable_sf ?? l.leased_sf ?? 0,
        mRent.toFixed(2),
        (mRent * 12).toFixed(2),
        l.commencement_on || "",
        l.rent_commencement_on || "",
        l.expiration_on || l.end_date || "",
        dep.toFixed(2),
        (openCents / 100).toFixed(2),
        l.source_ref || "Reported",
      ].map(csvCell).join(",");
    });
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", 'attachment; filename="factlot-rent-roll.csv"');
    return c.body([headers.map(csvCell).join(","), ...rows].join("\r\n"));
  });

  // =========================================================================
  // 8. 4-YEAR COMPLIANT ARCHIVAL ENDPOINTS (22 TAC §535.2(h), F4)
  // =========================================================================

  r.delete("/approvals/:id", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, { allowDemoWrites: opts.allowDemoWrites, allowedRoles: ["owner"], actionLabel: "archive approval record" });
    if (!check.ok) return c.json(check.body, check.status);
    const id = c.req.param("id");
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const retainUntil = fourYearsFromNowIso();
    const arch = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query(
        "UPDATE app.owner_approval_items SET archived_at = now(), archived_by = $2, retention_until = $3::timestamptz WHERE id = $1 AND archived_at IS NULL RETURNING id",
        [id, ctx.email ?? ctx.role, retainUntil],
      );
      return res.rows[0];
    });
    if (!arch) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
  });

  r.delete("/disputes/:id", async (c) => {
    const ctx = await resolveCtx(c, "owner");
    const check = guardMutation(ctx, { allowDemoWrites: opts.allowDemoWrites, allowedRoles: ["owner"], actionLabel: "archive dispute record" });
    if (!check.ok) return c.json(check.body, check.status);
    const id = c.req.param("id");
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const retainUntil = fourYearsFromNowIso();
    const arch = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query(
        "UPDATE app.expense_disputes SET archived_at = now(), archived_by = $2, retention_until = $3::timestamptz WHERE id = $1 AND archived_at IS NULL RETURNING id",
        [id, ctx.email ?? ctx.role, retainUntil],
      );
      return res.rows[0];
    });
    if (!arch) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
  });

  r.delete("/tenant/requirements/:id", async (c) => {
    const ctx = await resolveCtx(c, "broker");
    const check = guardMutation(ctx, { allowDemoWrites: opts.allowDemoWrites, allowedRoles: ["broker"], actionLabel: "archive tenant requirement" });
    if (!check.ok) return c.json(check.body, check.status);
    const id = c.req.param("id");
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const retainUntil = fourYearsFromNowIso();
    const arch = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query(
        "UPDATE app.tenant_space_requirements SET archived_at = now(), archived_by = $2, retention_until = $3::timestamptz WHERE id = $1 AND archived_at IS NULL RETURNING id",
        [id, ctx.email ?? ctx.role, retainUntil],
      );
      return res.rows[0];
    });
    if (!arch) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
  });

  r.delete("/broker/om-releases/:id", async (c) => {
    const ctx = await resolveCtx(c, "broker");
    const check = guardMutation(ctx, { allowDemoWrites: opts.allowDemoWrites, allowedRoles: ["broker"], actionLabel: "archive offering release log" });
    if (!check.ok) return c.json(check.body, check.status);
    const id = c.req.param("id");
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const retainUntil = fourYearsFromNowIso();
    const arch = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query(
        "UPDATE app.broker_om_releases SET archived_at = now(), archived_by = $2, archive_reason = '4-year retention (22 TAC §535.2(h))', retention_until = $3::timestamptz WHERE id = $1 AND archived_at IS NULL RETURNING id",
        [id, ctx.email ?? ctx.role, retainUntil],
      );
      return res.rows[0];
    });
    if (!arch) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id, archived: true, retention_until: retainUntil });
  });

  return r;
}
