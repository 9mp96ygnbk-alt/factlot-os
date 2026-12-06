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
import { STAKEHOLDER_ROLES } from "@factlot-platform/contracts";
import { leafHash, merkleRoot } from "@factlot/tools";
import {
  DEMO_BROKER_ORG_ID,
  DEMO_OWNER_ORG_ID,
  loadWorkspaceState,
  resolveWorkspaceContext,
  saveWorkspaceState,
} from "./workspace-store.ts";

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
}) {
  const r = new Hono();

  // =========================================================================
  // 1. OWNER EXECUTIVE COMMAND BRIEFING ("Served Dinner" + Drill-Down Weeds)
  // =========================================================================

  r.get("/owner-hub", async (c) => {
    const ownerCtx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const brokerCtx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
    });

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

    const brokerData = await withOrg(opts.appPool, brokerCtx.orgId, async (db) => {
      const [lois, omReleases, reqs] = await Promise.all([
        db.query<Record<string, unknown>>("SELECT id, listing_name, investor_firm, offer_price_cents, status FROM app.investor_lois ORDER BY created_at DESC LIMIT 20"),
        db.query<BrokerOmReleaseRow>("SELECT * FROM app.broker_om_releases ORDER BY created_at DESC LIMIT 20"),
        db.query<SpaceRequirementRow>("SELECT * FROM app.tenant_space_requirements WHERE broker_org_id = $1 ORDER BY created_at DESC LIMIT 20", [brokerCtx.orgId]),
      ]);
      return { lois: lois.rows, omReleases: omReleases.rows, reqs: reqs.rows };
    });

    const brokerWs = await loadWorkspaceState<{
      listings?: Array<{ status?: string }>;
      inquiries?: Array<unknown>;
      deals?: Array<{ volume?: number; stage?: string }>;
    }>(opts.appPool, brokerCtx.orgId, "broker", () => ({ listings: [], inquiries: [], deals: [] }));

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
        title: "2026 Harris County Property Tax Equity Protest",
        headline: activeTax
          ? `Est. $${(Number(activeTax.estimated_savings_cents || 0) / 100).toLocaleString()}/yr tax savings modeled under TX §42.26`
          : "All parcels monitored against HCAD 2026 notices",
        pct: taxPct,
        badge: taxStatus === "settled" ? "Savings Locked" : "Evidence Ready",
        badge_class: taxStatus === "settled" ? "green" : "gold",
        busywork_shielded: "Tax Consultant pulled 6 Harris County peers from live FactLot HCAD database and computed statutory §41.44 deadline.",
        steps: [
          { stakeholder: "Tax Consultant", label: "Pulled live HCAD peers & §42.26 median equity grid", done: true, proof: activeTax ? `${activeTax.property_name} · Deadline ${activeTax.protest_deadline}` : "Ready" },
          { stakeholder: "Owner", label: "Signed Form 50-162 appointment", done: ownerData.approvals.find((a) => a.kind === "tax_appointment")?.status === "approved" || taxStatus !== "evidence_ready", proof: "Authorized Owner signer control enforced." },
          { stakeholder: "Tax Consultant", label: "ARB hearing & settled value synced to Owner NOI", done: taxStatus === "settled", proof: activeTax?.settled_value_cents ? `Settled at $${(Number(activeTax.settled_value_cents) / 100).toLocaleString()}` : "Scheduled for ARB hearing." },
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

  /** Owner Authorized Signer Decision (Enforces Listed Signers + Dual Approval Above Dollar Limit!). */
  r.post("/approvals/:id/sign", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    if (!ctx.isDemo && ctx.role !== "owner") {
      return c.json({ ok: false, error: "Forbidden: only an authorized Owner may sign executive approvals." }, 403);
    }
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

  /** Owner Recalls a Certified Custody Package With Mandatory Reason (Invalidates Counterparty Reliance). */
  r.post("/custody/:id/recall", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const b = (await c.req.json().catch(() => ({}))) as { signer_name?: string; reason?: string };
    const signerName = String(b.signer_name ?? "").trim();
    const reason = String(b.reason ?? "").trim();
    if (!signerName || !reason) {
      return c.json({ ok: false, error: "Both authorized signer_name and a plain-English recall reason are required." }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    if (!ctx.isDemo && ctx.role !== "owner") {
      return c.json({ ok: false, error: "Only an authenticated Owner can recall certified custody packages." }, 403);
    }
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
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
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

  /** PM Dispatches a Work Order — HARD-BLOCKS Expired Vendor COI & Auto-Escalates >$2,500 to Owner Hub! */
  r.post("/pm/work-orders", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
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
      const propName = String(b.property_name ?? "Portway Logistics Center — Bldg A");

      const woRes = await db.query(
        `INSERT INTO app.property_work_orders
          (id, org_id, property_id, property_name, tenant_name, category, priority, title, description, estimated_cost_cents, status, created_by_role)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pm')
         RETURNING *`,
        [
          woId, ctx.orgId, String(b.property_id ?? "prop_portway"), propName,
          String(b.tenant_name ?? "Sabine Intermodal Freight LLC"), cat, prio, title,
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
           VALUES ($1,$2,'pm_work_order_capex','pm',$3,$4,'par_GKAQ9YCGEMN95',$5,$6,$7,$8,'pending',$9,$10::jsonb)`,
          [
            ownerApprovalId,
            ctx.orgId,
            String(b.property_id ?? "prop_portway"),
            propName,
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

  /** PM Prepares Monthly / Quarterly Owner Package (PM prepares -> lands on Owner's plate; PM NEVER certifies!). */
  r.post("/pm/prepare-package", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const b = (await c.req.json().catch(() => ({}))) as {
      period_label?: string;
      property_name?: string;
      collections_pct?: number;
      variance_note?: string;
    };
    const period = String(b.period_label ?? "Q1 2027").trim();
    const propName = String(b.property_name ?? "Greater Houston 3-Asset Portfolio").trim();
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const out = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const pkgId = `pkg_pm_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
      const aprId = `apr_pkg_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
      const token = `tok_${randomBytes(6).toString("hex")}`;
      const facts = [
        { predicate: "period", value: period },
        { predicate: "collections_pct", value: Number.isFinite(Number(b.collections_pct)) ? Number(b.collections_pct) : 97.4 },
        { predicate: "prepared_by", value: "Marlow Bend Property Services LLC (PM)" },
      ];
      const realRoot = merkleRoot(facts.map((f) => leafHash(f)));

      await db.query(
        `INSERT INTO app.custody_exchanges
          (id, org_id, property_id, property_name, parcel_record_id, kind, title, counterparty_name, facts, merkle_root, package_digest, share_token, status)
         VALUES ($1,$2,'prop_portway',$3,'par_GKAQ9YCGEMN95','rent_roll',$4,'Northfield Credit Partners & LPs',$5::jsonb,$6,$7,$8,'prepared_by_pm')`,
        [
          pkgId, ctx.orgId, propName, `${period} Rent Roll & Operating Statement (PM Prepared)`,
          JSON.stringify(facts),
          realRoot, `sha256:${realRoot.slice(0, 48)}`, token,
        ],
      );

      const aprRes = await db.query<OwnerApprovalRow>(
        `INSERT INTO app.owner_approval_items
          (id, org_id, kind, source_stakeholder, property_id, property_name, parcel_record_id,
           title, executive_summary, amount_cents, requires_dual_approval, status, linked_entity_id, proof_payload)
         VALUES ($1,$2,'pm_quarterly_certify','pm','prop_portway',$3,'par_GKAQ9YCGEMN95',$4,$5,0,false,'pending',$6,$7::jsonb)
         RETURNING *`,
        [
          aprId, ctx.orgId, propName,
          `${period} Owner Package Prepared by PM — Ready to Certify`,
          `PM reconciled collections (${Number(b.collections_pct ?? 97.4)}%) and budget variance: ${String(b.variance_note ?? "Operating expenses 1.8% favorable to budget.")}. Ready for authorized Owner signer certification.`,
          pkgId,
          JSON.stringify({ prepared_by: "Property Manager", custody_package_id: pkgId, period, variance_note: b.variance_note ?? "1.8% favorable to budget" }),
        ],
      );
      return { custody_package_id: pkgId, approval: aprRes.rows[0] };
    });

    return c.json({ ok: true, ...out }, 201);
  });

  // =========================================================================
  // 3. TENANT <-> PM FINDING-BY-FINDING EXPENSE DISPUTES (HAND-OFF #8)
  // =========================================================================

  r.get("/disputes", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    if (!opts.appPool) return c.json({ ok: true, disputes: [] });
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<ExpenseDisputeRow>("SELECT * FROM app.expense_disputes ORDER BY created_at DESC LIMIT 30");
      return res.rows;
    });
    return c.json({ ok: true, disputes: rows });
  });

  r.post("/disputes", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const b = (await c.req.json().catch(() => ({}))) as {
      tenant_name?: string;
      property_name?: string;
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
    if (!title || disputedDollars <= 0) {
      return c.json({ ok: false, error: "title and positive disputed_dollars are required" }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const id = `disp_${Date.now().toString(36)}`;
    const disputedCents = Math.round(disputedDollars * 100);
    const finding: DisputeFinding = {
      id: `fnd_${Date.now().toString(36)}`,
      category: String(b.category ?? "Controllable Expense Cap"),
      disputed_cents: disputedCents,
      lease_section: String(b.lease_section ?? "Section 4.2(b), Page 11"),
      lease_quote: String(b.lease_quote ?? "Controllable Operating Expenses shall not increase by more than 5% annually."),
      tenant_note: String(b.tenant_note ?? "Billed reconciliation exceeds contractual cap.").trim(),
      status: "open",
      pm_reply: null,
      credited_cents: 0,
    };

    const row = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<ExpenseDisputeRow>(
        `INSERT INTO app.expense_disputes
          (id, org_id, property_id, property_name, lease_record_id, tenant_name, statement_year,
           title, total_disputed_cents, total_credited_cents, status, findings, audit_history)
         VALUES ($1,$2,'prop_portway',$3,'lse_2M7K9P4Q8R1VW',$4,$5,$6,$7,0,'open',$8::jsonb,$9::jsonb)
         RETURNING *`,
        [
          id, ctx.orgId, String(b.property_name ?? "Portway Logistics Center — Bldg A"),
          String(b.tenant_name ?? "Sabine Intermodal Freight LLC"), Number(b.statement_year ?? 2025),
          title, disputedCents, JSON.stringify([finding]),
          JSON.stringify([{ actor: String(b.tenant_name ?? "Tenant"), action: "submitted_finding", amount_cents: disputedCents, at: new Date().toISOString() }]),
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, dispute: row }, 201);
  });

  /** PM Replies Finding-by-Finding (Credit Approved OR Denied with Reason) -> Keeps Busywork Out of Owner Inbox! */
  r.post("/disputes/:id/reply", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    if (!ctx.isDemo && ctx.role !== "owner" && ctx.role !== "pm") {
      return c.json({ ok: false, error: "Forbidden: only Owner or Property Manager may issue dispute credits/replies." }, 403);
    }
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
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const b = (await c.req.json().catch(() => ({}))) as { reason?: string };
    const reason = String(b.reason ?? "").trim();
    if (!reason) return c.json({ ok: false, error: "A plain-English withdrawal reason is required." }, 400);
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const cur = await db.query<ExpenseDisputeRow>("SELECT * FROM app.expense_disputes WHERE id = $1 LIMIT 1", [id]);
      if (!cur.rows[0]) return null;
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
      return res.rows[0];
    });
    if (!updated) return c.json({ ok: false, error: "Dispute not found" }, 404);
    return c.json({ ok: true, dispute: updated });
  });

  // =========================================================================
  // 4. TENANT -> BROKER SPACE REQUIREMENTS & PROPOSALS (HAND-OFF #9)
  // =========================================================================

  r.get("/tenant/requirements", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
    });
    if (!opts.appPool) return c.json({ ok: true, requirements: [] });
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<SpaceRequirementRow>("SELECT * FROM app.tenant_space_requirements ORDER BY created_at DESC LIMIT 30");
      return res.rows;
    });
    return c.json({ ok: true, requirements: rows });
  });

  r.post("/tenant/requirements", async (c) => {
    const ownerCtx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const tenantName = String(b.tenant_name ?? "Sabine Intermodal Freight LLC").trim();
    const submarket = String(b.submarket ?? "").trim();
    if (!submarket) return c.json({ ok: false, error: "submarket is required" }, 400);
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const id = `req_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    const targetBrokerOrg =
      typeof b.broker_org_id === "string" && /^[0-9a-f-]{36}$/i.test(b.broker_org_id)
        ? b.broker_org_id
        : ownerCtx.isDemo
          ? DEMO_BROKER_ORG_ID
          : ownerCtx.orgId;
    const row = await withOrg(opts.appPool, ownerCtx.orgId, async (db) => {
      const res = await db.query<SpaceRequirementRow>(
        `INSERT INTO app.tenant_space_requirements
          (id, org_id, broker_org_id, tenant_name, contact_name, contact_email, submarket,
           asset_class, min_sf, max_sf, target_rate_psf_cents, target_move_in_date, requirements_notes, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'sent_to_broker')
         RETURNING *`,
        [
          id, ownerCtx.orgId, targetBrokerOrg, tenantName,
          String(b.contact_name ?? "Corporate Real Estate Director"),
          String(b.contact_email ?? "realestate@tenant.example"),
          submarket, String(b.asset_class ?? "Industrial"),
          Number(b.min_sf ?? 30000), Number(b.max_sf ?? 65000),
          Math.round(Number(b.target_rate_psf ?? 10.5) * 100),
          String(b.target_move_in_date ?? "2027-04-01"),
          String(b.requirements_notes ?? "").trim() || null,
        ],
      );
      return res.rows[0];
    });
    return c.json({ ok: true, requirement: row }, 201);
  });

  /** Broker Sends FactLot-Backed Space Proposal Back to Tenant! */
  r.post("/tenant/requirements/:id/proposal", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const b = (await c.req.json().catch(() => ({}))) as {
      building_name?: string;
      parcel_record_id?: string;
      available_sf?: number;
      asking_rate_psf?: number;
      ti_allowance_psf?: number;
      free_rent_months?: number;
      broker_note?: string;
    };
    const buildingName = String(b.building_name ?? "").trim();
    if (!buildingName) return c.json({ ok: false, error: "building_name is required" }, 400);
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const proposal = {
      id: `prop_opt_${Date.now().toString(36)}`,
      building_name: buildingName,
      parcel_record_id: String(b.parcel_record_id ?? "par_GKAQ9YCGEMN95"),
      available_sf: Number(b.available_sf ?? 72000),
      asking_rate_psf: Number(b.asking_rate_psf ?? 9.85),
      ti_allowance_psf: Number(b.ti_allowance_psf ?? 8.0),
      free_rent_months: Number(b.free_rent_months ?? 3),
      broker_note: String(b.broker_note ?? "Direct Port of Houston access with 32ft clear height & FactLot verified HCAD provenance.").trim(),
      sent_at: new Date().toISOString(),
    };

    const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<SpaceRequirementRow>(
        `UPDATE app.tenant_space_requirements
            SET broker_proposals = jsonb_build_array($1::jsonb) || broker_proposals,
                status = 'proposals_sent',
                updated_at = now()
          WHERE id = $2 RETURNING *`,
        [JSON.stringify(proposal), id],
      );
      return res.rows[0];
    });
    if (!updated) return c.json({ ok: false, error: "Space requirement not found" }, 404);
    return c.json({ ok: true, requirement: updated, proposal }, 201);
  });

  /** Broker Converts Tenant Space Requirement -> Persisted Deal OS Tenant-Rep Mandate! */
  r.post("/tenant/requirements/:id/convert", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
    });
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const reqRow = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<SpaceRequirementRow>("SELECT * FROM app.tenant_space_requirements WHERE id = $1 LIMIT 1", [id]);
      return res.rows[0];
    });
    if (!reqRow) return c.json({ ok: false, error: "Space requirement not found" }, 404);
    if (reqRow.status === "converted_to_deal" || reqRow.converted_deal_id) {
      return c.json({ ok: false, error: `Space requirement already converted to deal ${reqRow.converted_deal_id}` }, 409);
    }

    const avgSf = Math.round((reqRow.min_sf + reqRow.max_sf) / 2);
    const ratePsf = Number(reqRow.target_rate_psf_cents || 1050) / 100;
    const totalLeaseVal = Math.round(avgSf * ratePsf * 5); // 5-yr term
    const fee = Math.round(totalLeaseVal * 0.04);
    const dealId = `d_treq_${Date.now().toString(36)}`;

    const brokerWs = await loadWorkspaceState<{ deals: Array<Record<string, unknown>>; activity: Array<Record<string, unknown>> }>(
      opts.appPool, ctx.orgId, "broker", () => ({ deals: [], activity: [] }),
    );
    const newDeal = {
      id: dealId,
      title: `${reqRow.tenant_name} — ${Math.round(avgSf / 1000)}k SF Tenant Rep (${reqRow.submarket})`,
      submarket: reqRow.submarket,
      asset_class: reqRow.asset_class,
      volume: totalLeaseVal,
      fee,
      stage: "touring",
      record_id: "par_GKAQ9YCGEMN95",
      trec: "Tenant Rep · FactLot Req",
      created_at: new Date().toISOString(),
    };
    brokerWs.deals = [newDeal, ...(brokerWs.deals || [])];
    brokerWs.activity = [
      {
        id: `act_${Date.now().toString(36)}`,
        time: new Date().toISOString().slice(11, 16) + " UTC",
        action_text: `Converted Tenant Space Requirement from ${reqRow.tenant_name} into active Tenant Rep deal`,
        badge: "Tenant Rep",
        badge_class: "green",
      },
      ...(brokerWs.activity || []),
    ];
    await saveWorkspaceState(opts.appPool, ctx.orgId, "broker", brokerWs);

    await withOrg(opts.appPool, ctx.orgId, async (db) => {
      await db.query("UPDATE app.tenant_space_requirements SET status = 'converted_to_deal', converted_deal_id = $1, updated_at = now() WHERE id = $2", [dealId, id]);
    });

    return c.json({ ok: true, deal: newDeal, requirement_id: id }, 201);
  });

  // =========================================================================
  // 5. BROKER CONFIDENTIAL SALE MEMORANDUM (OM) NDA & >$10M GATE
  // =========================================================================

  r.get("/broker/om-releases", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
    });
    if (!opts.appPool) return c.json({ ok: true, releases: [] });
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<BrokerOmReleaseRow>("SELECT * FROM app.broker_om_releases ORDER BY created_at DESC LIMIT 30");
      return res.rows;
    });
    return c.json({ ok: true, releases: rows });
  });

  r.post("/broker/om-releases", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const b = (await c.req.json().catch(() => ({}))) as {
      listing_name?: string;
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
    if (!b.nda_accepted) {
      return c.json({
        ok: false,
        error: "Confidentiality Control Blocked: Sale Memoranda have no public link. Named recipient must accept confidentiality / NDA terms before release.",
      }, 422);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const askingCents = Math.round(Math.max(0, Number(b.asking_price_dollars ?? 12500000)) * 100);
    const requiresBroker = askingCents > 1000000000; // > $10,000,000 requires Managing Broker approval!
    const status = requiresBroker ? "awaiting_broker_approval" : "released";
    const id = `omr_${Date.now().toString(36)}`;
    const token = `omtok_${randomBytes(6).toString("hex")}`;

    const row = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<BrokerOmReleaseRow>(
        `INSERT INTO app.broker_om_releases
          (id, org_id, listing_name, parcel_record_id, asking_price_cents, recipient_name, recipient_firm,
           recipient_email, prepared_by_agent, nda_accepted, nda_accepted_at, requires_broker_approval, status, release_token)
         VALUES ($1,$2,$3,'par_GKAQ9YCGEMN95',$4,$5,$6,$7,$8,true,now(),$9,$10,$11)
         RETURNING *`,
        [
          id, ctx.orgId, listingName, askingCents, recipientName,
          String(b.recipient_firm ?? "Institutional Buyer"), recipientEmail,
          String(b.prepared_by_agent ?? "Elena Castellanos (Sales Agent)"),
          requiresBroker, status, token,
        ],
      );
      return res.rows[0];
    });
    return c.json({
      ok: true,
      release: row,
      message: requiresBroker
        ? "Asking price exceeds $10,000,000 — confidential OM held pending Managing Broker approval."
        : "Confidential OM released to named recipient with tracked token.",
    }, 201);
  });

  r.post("/broker/om-releases/:id/approve", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
    });
    if (!ctx.isDemo && ctx.role !== "broker") {
      return c.json({ ok: false, error: "Forbidden: only a Managing Broker may approve confidential OM releases above $10M." }, 403);
    }
    const b = (await c.req.json().catch(() => ({}))) as { broker_name?: string };
    const brokerName = String(b.broker_name ?? "Jordan Vance (Managing Principal)").trim();
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const row = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<BrokerOmReleaseRow>(
        `UPDATE app.broker_om_releases
            SET status = 'released', approved_by_broker = $1, approved_at = now(), updated_at = now()
          WHERE id = $2 AND status = 'awaiting_broker_approval' RETURNING *`,
        [brokerName, id],
      );
      return res.rows[0];
    });
    if (!row) return c.json({ ok: false, error: "OM release not found or not awaiting Managing Broker approval" }, 409);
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
        source: "cre-record-pg (2.08M national / 123,690 Greater Houston parcels)",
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
    const rawRole = String(c.req.query("role") ?? "owner").trim().toLowerCase();
    const role = (STAKEHOLDER_ROLES as readonly string[]).includes(rawRole) ? rawRole : "owner";
    const tenantFilter = String(c.req.query("tenant") ?? "").trim().toLowerCase();
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const ownerWs = await loadWorkspaceState<{
      leases?: Array<Record<string, unknown>>;
      properties?: Array<Record<string, unknown>>;
    }>(opts.appPool, ctx.orgId, "owner", () => ({ leases: [], properties: [] }));
    const propById = new Map((ownerWs.properties || []).map((p) => [String(p.id), String(p.name || "Houston Asset")]));
    let leases = ownerWs.leases || [];
    if (role === "tenant" && tenantFilter) {
      leases = leases.filter((l) => String(l.tenant_name || "").toLowerCase() === tenantFilter);
    }

    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//FactLot OS//CRE Critical Dates Calendar//EN",
      "CALSCALE:GREGORIAN",
      `X-WR-CALNAME:FactLot CRE Critical Dates (${role.toUpperCase()})`,
    ];

    for (const l of leases) {
      const exp = formatIcsDate(String(l.expiration_on || l.end_date || "2029-12-31"));
      const uid = `${safeIcsText(l.lease_record_id || l.id || "lse")}-${exp}@factlot.com`;
      const propName = safeIcsText(l.property_name || propById.get(String(l.property_id)) || "Houston Asset");
      lines.push(
        "BEGIN:VEVENT",
        `UID:${uid}`,
        `DTSTART;VALUE=DATE:${exp}`,
        `SUMMARY:Lease Expiration — ${safeIcsText(l.tenant_name || "Commercial Tenant")} (${propName})`,
        `DESCRIPTION:Verified FactLot Lease ${safeIcsText(l.lease_record_id || l.id || "")} · Alarms set at 180, 90, and 30 days.`,
        "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P180D", "DESCRIPTION:180-day Lease Option & Renewal Notice Window", "END:VALARM",
        "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P90D", "DESCRIPTION:90-day Lease Expiration Reminder", "END:VALARM",
        "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P30D", "DESCRIPTION:30-day Final Lease Critical Date", "END:VALARM",
        "END:VEVENT",
      );
    }

    if (role !== "tenant") {
      lines.push(
        "BEGIN:VEVENT",
        "UID:tx-protest-20260528@factlot.com",
        "DTSTART;VALUE=DATE:20260528",
        "SUMMARY:Texas Tax Code §41.44 Statutory Property Tax Protest Deadline (Harris County)",
        "DESCRIPTION:Later of May 15 or 30 days after notice delivered. Verified via FactLot rules_tx_property_tax_protest_deadline.",
        "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-P30D", "DESCRIPTION:30 days until TX §41.44 protest deadline", "END:VALARM",
        "END:VEVENT",
      );
    }

    lines.push("END:VCALENDAR");
    c.header("content-type", "text/calendar; charset=utf-8");
    c.header("content-disposition", `attachment; filename="factlot-${role}-critical-dates.ics"`);
    return c.body(lines.join("\r\n"));
  });

  r.get("/export/rent-roll.csv", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "owner",
      firebaseProjectId: opts.firebaseProjectId,
    });
    if (!ctx.isDemo && ctx.role === "tenant") {
      return c.json({ ok: false, error: "Forbidden: tenants cannot export multi-tenant building rent rolls." }, 403);
    }
    const ownerWs = await loadWorkspaceState<{
      leases?: Array<Record<string, unknown>>;
      properties?: Array<Record<string, unknown>>;
    }>(opts.appPool, ctx.orgId, "owner", () => ({ leases: [], properties: [] }));
    const propById = new Map((ownerWs.properties || []).map((p) => [String(p.id), String(p.name || "Houston Asset")]));
    const headers = [
      "Lease Record ID", "Property", "Suite", "Tenant", "Lease Type",
      "Leased SF", "Monthly Base Rent ($)", "Annual Base Rent ($)", "Expiration Date", "Open Balance ($)",
    ];
    const rows = (ownerWs.leases || []).map((l) => {
      const mRent = Number(l.base_rent_cents_mo ?? l.monthly_base_rent_cents ?? 0) / 100;
      const openCents =
        l.billed_ytd_cents !== undefined
          ? Math.max(0, Number(l.billed_ytd_cents || 0) - Number(l.collected_ytd_cents || 0))
          : Number(l.delinquency_cents || 0);
      return [
        l.lease_record_id || l.id,
        l.property_name || propById.get(String(l.property_id)) || "Houston Asset",
        l.suite_label || l.suite || "Suite A",
        l.tenant_name,
        l.lease_type || "NNN",
        l.rentable_sf ?? l.leased_sf ?? 0,
        mRent.toFixed(2),
        (mRent * 12).toFixed(2),
        l.expiration_on || l.end_date || "",
        (openCents / 100).toFixed(2),
      ].map(csvCell).join(",");
    });
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", 'attachment; filename="factlot-certified-rent-roll.csv"');
    return c.body([headers.map(csvCell).join(","), ...rows].join("\r\n"));
  });

  // =========================================================================
  // 8. CLEANUP ENDPOINTS (RLS-scoped for E2E test hygiene)
  // =========================================================================

  r.delete("/approvals/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, { kind: "owner", firebaseProjectId: opts.firebaseProjectId });
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const del = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query("DELETE FROM app.owner_approval_items WHERE id = $1 RETURNING id", [id]);
      return res.rows[0];
    });
    if (!del) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id });
  });

  r.delete("/disputes/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, { kind: "owner", firebaseProjectId: opts.firebaseProjectId });
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const del = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query("DELETE FROM app.expense_disputes WHERE id = $1 RETURNING id", [id]);
      return res.rows[0];
    });
    if (!del) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id });
  });

  r.delete("/tenant/requirements/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, { kind: "broker", firebaseProjectId: opts.firebaseProjectId });
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const del = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query("DELETE FROM app.tenant_space_requirements WHERE id = $1 RETURNING id", [id]);
      return res.rows[0];
    });
    if (!del) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id });
  });

  r.delete("/broker/om-releases/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, { kind: "broker", firebaseProjectId: opts.firebaseProjectId });
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const del = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query("DELETE FROM app.broker_om_releases WHERE id = $1 RETURNING id", [id]);
      return res.rows[0];
    });
    if (!del) return c.json({ ok: false, error: "Not found" }, 404);
    return c.json({ ok: true, id });
  });

  return r;
}
