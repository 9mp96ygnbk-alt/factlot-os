/**
 * FactLot OS Workspace Plans, API Key Metering, Stripe Billing & Organization Directory (`/api/v1/growth`).
 *
 *  - Free Starter & Developer tiers with hard HTTP 429 quota caps
 *  - SHA-256 hashed `fl_live_*` API keys (zero plaintext storage)
 *  - Stripe Checkout, Billing Portal & HMAC-SHA256 verified Webhook for OS Pro ($49/seat/mo, 5,000 calls/mo) & OS Team ($599/mo, up to 15 seats, 5 API keys, 100,000 calls/mo)
 *  - Multi-user domain consolidation alerts & organization workspace rollup
 *  - Enterprise briefing intake
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { hasPermission } from "@factlot-platform/contracts";
import { withOrg, type DbPool } from "@factlot-platform/db";
import type { AuthContext } from "./auth.ts";
import { guardMutation } from "./rbac-policy.ts";
import { DEMO_BROKER_ORG_ID, resolveWorkspaceContext } from "./workspace-store.ts";

const CONSUMER_EMAIL_DOMAINS = new Set([
  "gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com",
  "me.com", "aol.com", "proton.me", "protonmail.com", "live.com",
]);

const TIER_LIMITS: Record<string, number> = {
  free_agent: 100,
  free_dev: 500,
  solo_pro: 5000,
  api_starter: 5000,
  api_pro: 100000,
  brokerage_flagship: 100000,
  owner_os: 100000,
  enterprise_api: 250000,
};

const STRIPE_PLANS = {
  solo_pro: {
    code: "solo_pro" as const,
    name: "FactLot OS Pro",
    monthly_price_cents: 4900, // $49/seat/mo (aligned with factlot.com Pro API quota)
    monthly_call_limit: 5000,
    price_env: "STRIPE_PRICE_SOLO_PRO",
    description: "Individual OS workspace + 5,000 monthly API/MCP calls, 10-minute BPO & Sealed Packets, white-label PDF/XLSX deliverables, and 25 active Deal OS cards.",
  },
  api_starter: {
    code: "api_starter" as const,
    name: "Developer & Agent API Pro",
    monthly_price_cents: 4900, // $49/mo
    monthly_call_limit: 5000,
    price_env: "STRIPE_PRICE_API_STARTER",
    description: "5,000 monthly hosted MCP & Google A2A operational calls with hard quota caps (also available standalone at factlot.com/pricing).",
  },
  api_pro: {
    code: "api_pro" as const,
    name: "FactLot OS Team & Brokerage",
    monthly_price_cents: 59900, // $599/mo Team plan (aligned with factlot.com Team 100,000 quota)
    monthly_call_limit: 100000,
    price_env: "STRIPE_PRICE_API_PRO",
    description: "Up to 15 OS workspace seats + up to 5 API keys, custom-domain AI-native brokerage website, full Multi-Tenant RLS Broker Deal OS, commission waterfalls & accounting CSV export, and 100,000 monthly API/MCP calls.",
  },
};

const FOUNDER_ALERT_THRESHOLDS = [2, 3, 5, 10];

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function domainToFirmName(domain: string): string {
  const root = domain.split(".")[0] || domain;
  return (
    root
      .split(/[-_]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ") + " Commercial"
  );
}

function buildRebrandedDemoUrl(firmName: string, domain?: string | null, theme = "portfolio"): string {
  const previewExp = new Date(Date.now() + 72 * 3600 * 1000).toISOString();
  const qs = new URLSearchParams({ mockup: "1", firm: firmName, theme, preview_exp: previewExp });
  if (domain) qs.set("domain", domain);
  return `/broker-site.html?${qs.toString()}`;
}

function verifyStripeSignature(rawBody: string, sigHeader: string, secret: string): boolean {
  if (!sigHeader || !secret) return false;
  const parts = sigHeader.split(",").map((s) => s.trim());
  const tPart = parts.find((p) => p.startsWith("t="));
  const v1Parts = parts.filter((p) => p.startsWith("v1="));
  if (!tPart || v1Parts.length === 0) return false;
  const timestamp = Number(tPart.slice(2));
  if (!Number.isFinite(timestamp)) return false;
  // Reject webhooks older than 5 minutes (replay protection)
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");
  for (const v1 of v1Parts) {
    const sigHex = v1.slice(3);
    if (!/^[0-9a-fA-F]+$/.test(sigHex)) continue;
    const sigBuf = Buffer.from(sigHex, "hex");
    if (sigBuf.length === expectedBuf.length && timingSafeEqual(sigBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

async function dispatchFounderWebhook(alert: FounderAlertRow): Promise<boolean> {
  const url = process.env.FOUNDER_ALERT_WEBHOOK_URL?.trim();
  if (!url || !/^https:\/\//i.test(url)) return false;
  try {
    const origin = process.env.PUBLIC_SITE_ORIGIN || "https://app.factlot.com";
    const demoAbs = alert.rebranded_demo_url?.startsWith("http")
      ? alert.rebranded_demo_url
      : `${origin}${alert.rebranded_demo_url || "/broker-site.html"}`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({
        text: `🔥 FactLot PQL Alert (${alert.active_free_agents} agents @ ${alert.corporate_domain}): ${alert.headline} | Live Demo: ${demoAbs}`,
        alert_id: alert.id,
        corporate_domain: alert.corporate_domain,
        firm_name: alert.firm_name,
        active_free_agents: alert.active_free_agents,
        agent_emails: alert.agent_emails,
        estimated_legacy_spend_usd: Math.round(Number(alert.estimated_legacy_spend_cents || 0) / 100),
        rebranded_demo_url: demoAbs,
      }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

export interface ApiKeyRow {
  id: string;
  org_id: string;
  label: string;
  key_prefix: string;
  owner_email: string;
  tier: string;
  monthly_call_limit: number;
  calls_this_month: number;
  circuit_breaker_tripped: boolean;
  billing_status?: string;
  monthly_price_cents?: string | number;
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
  active: boolean;
  last_used_at: string | null;
  created_at: string;
}

export interface BrokeragePqlRow {
  id: string;
  org_id: string;
  corporate_domain: string;
  firm_name: string;
  metro: string;
  active_free_agents: number;
  agent_emails: string[];
  monthly_tool_calls: number;
  pql_score: number;
  stage: string;
  estimated_legacy_spend_cents: string | number;
  rebranded_demo_url: string | null;
  notes: string | null;
  created_at: string;
}

export interface FounderAlertRow {
  id: string;
  org_id: string;
  pql_id: string | null;
  corporate_domain: string;
  firm_name: string;
  metro: string;
  threshold_agents: number;
  active_free_agents: number;
  agent_emails: string[];
  estimated_legacy_spend_cents: string | number;
  rebranded_demo_url: string | null;
  headline: string;
  webhook_dispatched: boolean;
  status: string;
  acknowledged_at: string | null;
  created_at: string;
}

export interface BillingSubscriptionRow {
  id: string;
  org_id: string;
  api_key_id: string | null;
  customer_email: string;
  plan_code: string;
  plan_name: string;
  monthly_price_cents: string | number;
  monthly_call_limit: number;
  stripe_checkout_session_id: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  checkout_url: string | null;
  billing_mode: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface PrivateBriefingRow {
  id: string;
  org_id: string;
  contact_name: string;
  contact_email: string;
  firm_name: string;
  custom_domain: string | null;
  stakeholder_type: string;
  metro: string;
  team_size: number;
  current_stack: string | null;
  estimated_annual_savings_cents: string | number;
  rebranded_demo_url: string | null;
  status: string;
  notes: string | null;
  created_at: string;
}

/**
 * Reusable PQL Account Graphing + Automatic 2+ Agent Founder Alert engine.
 * Called on both self-serve API key minting AND new corporate workspace signups!
 */
export async function recordCorporateDomainSignup(
  appPool: DbPool | null,
  orgId: string,
  ownerEmail: string,
  firmNameHint?: string | null,
): Promise<{ pql: BrokeragePqlRow | null; founderAlert: FounderAlertRow | null }> {
  if (!appPool) return { pql: null, founderAlert: null };
  const cleanEmail = ownerEmail.trim().toLowerCase();
  const domain = cleanEmail.split("@")[1]?.toLowerCase() ?? "";
  if (!domain || CONSUMER_EMAIL_DOMAINS.has(domain)) {
    return { pql: null, founderAlert: null };
  }

  let pqlRow: BrokeragePqlRow | null = null;
  let alertRow: FounderAlertRow | null = null;

  await withOrg(appPool, orgId, async (db) => {
    const existingRes = await db.query<BrokeragePqlRow>(
      "SELECT * FROM app.brokerage_pql_signals WHERE corporate_domain = $1 LIMIT 1",
      [domain],
    );
    const existing = existingRes.rows[0];
    if (existing) {
      const emails = Array.isArray(existing.agent_emails) ? [...existing.agent_emails] : [];
      if (!emails.includes(cleanEmail)) emails.push(cleanEmail);
      const count = emails.length;
      const score = Math.min(99, 44 + count * 19 + Math.min(20, Math.floor(existing.monthly_tool_calls / 20)));
      // Automatically promote to hot_pql once 2+ distinct agents from same brokerage domain join!
      const nextStage = count >= 2 && existing.stage === "detected" ? "hot_pql" : existing.stage;
      const estSpendCents = Math.max(Number(existing.estimated_legacy_spend_cents || 7200000), count * 840000);
      const upd = await db.query<BrokeragePqlRow>(
        `UPDATE app.brokerage_pql_signals
            SET active_free_agents = $1,
                agent_emails = $2::jsonb,
                pql_score = $3,
                stage = $4,
                estimated_legacy_spend_cents = $5,
                updated_at = now()
          WHERE id = $6 RETURNING *`,
        [count, JSON.stringify(emails), score, nextStage, estSpendCents, existing.id],
      );
      pqlRow = upd.rows[0] ?? null;
    } else {
      const firmName = String(firmNameHint ?? "").trim() || domainToFirmName(domain);
      const pqlId = `pql_${Date.now().toString(36)}_${randomBytes(2).toString("hex")}`;
      const demoUrl = buildRebrandedDemoUrl(firmName, domain);
      const insPql = await db.query<BrokeragePqlRow>(
        `INSERT INTO app.brokerage_pql_signals
          (id, org_id, corporate_domain, firm_name, metro, active_free_agents, agent_emails, pql_score, stage, rebranded_demo_url, notes)
         VALUES ($1,$2,$3,$4,'Greater Houston',1,$5::jsonb,52,'detected',$6,$7)
         RETURNING *`,
        [pqlId, orgId, domain, firmName, JSON.stringify([cleanEmail]), demoUrl, `Auto-detected corporate signup from ${cleanEmail}`],
      );
      pqlRow = insPql.rows[0] ?? null;
    }

    // Automatic Founder Alert whenever 2+ distinct emails from the same brokerage domain sign up!
    if (pqlRow && pqlRow.active_free_agents >= 2) {
      const crossed = [...FOUNDER_ALERT_THRESHOLDS].reverse().find((t) => pqlRow!.active_free_agents >= t) ?? 2;
      const alertId = `flt_alert_${Date.now().toString(36)}_${randomBytes(2).toString("hex")}`;
      const headline = `${pqlRow.active_free_agents} free-tier agents active at @${domain} — Pre-branded brokerage demo ready for Managing Broker outreach!`;
      const insAlert = await db.query<FounderAlertRow>(
        `INSERT INTO app.founder_alerts
          (id, org_id, pql_id, corporate_domain, firm_name, metro, threshold_agents, active_free_agents,
           agent_emails, estimated_legacy_spend_cents, rebranded_demo_url, headline, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,'unread')
         ON CONFLICT (org_id, corporate_domain, threshold_agents) DO UPDATE
           SET active_free_agents = EXCLUDED.active_free_agents,
               agent_emails = EXCLUDED.agent_emails,
               estimated_legacy_spend_cents = EXCLUDED.estimated_legacy_spend_cents,
               headline = EXCLUDED.headline
         RETURNING *`,
        [
          alertId,
          orgId,
          pqlRow.id,
          domain,
          pqlRow.firm_name,
          pqlRow.metro || "Greater Houston",
          crossed,
          pqlRow.active_free_agents,
          JSON.stringify(pqlRow.agent_emails),
          Number(pqlRow.estimated_legacy_spend_cents || 7200000),
          pqlRow.rebranded_demo_url || buildRebrandedDemoUrl(pqlRow.firm_name, domain),
          headline,
        ],
      );
      alertRow = insAlert.rows[0] ?? null;
    }
  });

  if (alertRow && !(alertRow as FounderAlertRow).webhook_dispatched) {
    const dispatched = await dispatchFounderWebhook(alertRow);
    if (dispatched) {
      await withOrg(appPool, orgId, async (db) => {
        await db.query("UPDATE app.founder_alerts SET webhook_dispatched = true WHERE id = $1", [alertRow!.id]);
      }).catch(() => {});
      (alertRow as FounderAlertRow).webhook_dispatched = true;
    }
  }

  return { pql: pqlRow, founderAlert: alertRow };
}

export function createGrowthRoutes(opts: {
  appPool: DbPool | null;
  firebaseProjectId?: string;
  testBypassAuth?: AuthContext;
  allowDemoWrites?: boolean;
}) {
  const r = new Hono();

  const resolveCtx = (c: { req: { raw: Request } }) =>
    resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
    });

  /** Publicly safe self-serve plans + authenticated org-scoped Growth/Billing summary. */
  r.get("/summary", async (c) => {
    const ctx = await resolveCtx(c);
    if (ctx.forbiddenRequestedOrgId) {
      return c.json(
        {
          ok: false,
          code: "FORBIDDEN_ORG_MEMBERSHIP",
          error: `Forbidden: authenticated user is not an active member of requested X-FactLot-Org-Id "${ctx.forbiddenRequestedOrgId}".`,
        },
        403,
      );
    }

    const stripeConfigured = Boolean(process.env.STRIPE_SECRET_KEY?.trim());
    const webhookConfigured = Boolean(process.env.FOUNDER_ALERT_WEBHOOK_URL?.trim());

    const publicPlans = [
      {
        id: "free_agent",
        name: "FactLot OS Starter Free",
        audience: "Individual Commercial Agents, Owners & AI Builders",
        price_label: "$0 / month",
        monthly_calls: 500,
        checkout_plan_code: null,
        highlights: [
          "Hosted API free tier (25 registry lookups/day, 60 req/min) + up to 500 OS API/MCP calls/mo",
          "Deterministic underwriting calculators (@factlot/calc) & offline packet verifier",
          "3 active Deal OS cards + 1 personal MCP API key with hard HTTP 429 quota cap",
        ],
      },
      {
        id: "solo_pro",
        name: "FactLot OS Pro",
        audience: "Individual Commercial Brokers, Agents & Power Builders (1 Seat · 1 API Key)",
        price_label: "$49 / seat / month",
        monthly_calls: 5000,
        checkout_plan_code: "solo_pro",
        highlights: [
          "5,000 monthly hosted API & MCP lookups/calls (aligned with factlot.com/pricing Pro)",
          "Full multi-year TX appraisal rolls, 10-minute BPO builder & Sender-key Sealed Packets",
          "White-label PDF/XLSX deliverables & 25 active Deal OS cards via Stripe Checkout",
        ],
      },
      {
        id: "api_pro",
        name: "FactLot OS Team & Brokerage",
        audience: "Commercial Brokerages & Owner-Operators (Up to 15 Seats · Up to 5 API Keys)",
        price_label: "$599 / month",
        monthly_calls: 100000,
        checkout_plan_code: "api_pro",
        highlights: [
          "Up to 15 OS workspace seats ($49/mo per additional seat) + up to 5 API keys",
          "100,000 monthly hosted API & MCP calls/lookups (aligned with factlot.com/pricing Team)",
          "Custom-domain AI-native brokerage site, Sale + Leasing CRM, commission waterfalls & full workspace export",
        ],
      },
      {
        id: "institutional_private",
        name: "Enterprise & Portfolio Custom",
        audience: "Large Regional Brokerages (50+ Seats) & Institutional Funds",
        price_label: "By Quote",
        monthly_calls: 250000,
        checkout_plan_code: null,
        highlights: [
          "Dedicated per-organization Ed25519 custody key escrow & private deployment",
          "Yardi / AppFolio / MRI data migration & live brokerage launch",
          "250,000+ monthly operational MCP & A2A calls with custom rate limits",
        ],
      },
    ];

    const canViewFirmAdmin =
      (!ctx.isDemo || opts.allowDemoWrites) &&
      (ctx.role === "broker" || ctx.role === "owner" || hasPermission(ctx.role, "crm.settings.manage"));

    if (!opts.appPool || !canViewFirmAdmin) {
      // Anonymous / non-admin callers receive ONLY the public plan catalog — zero vendor/account arrays exposed (Finding #1)
      return c.json({
        ok: true,
        scope: "public_catalog_only",
        plans: publicPlans,
        stripe_configured: stripeConfigured,
        usage_summary: { total_calls: 0, active_keys: 0, unread_alerts: 0 },
      });
    }

    const data = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const [keys, pqls, alerts, subs, briefings, usage] = await Promise.all([
        db.query<ApiKeyRow>(
          `SELECT id, org_id, label, key_prefix, owner_email, tier, monthly_call_limit,
                  calls_this_month, circuit_breaker_tripped, billing_status, monthly_price_cents,
                  stripe_customer_id, stripe_subscription_id, active, last_used_at, created_at
             FROM app.api_keys ORDER BY created_at DESC LIMIT 30`,
        ),
        db.query<BrokeragePqlRow>("SELECT * FROM app.brokerage_pql_signals ORDER BY pql_score DESC, updated_at DESC LIMIT 30"),
        db.query<FounderAlertRow>("SELECT * FROM app.founder_alerts ORDER BY CASE WHEN status = 'unread' THEN 0 ELSE 1 END, created_at DESC LIMIT 30"),
        db.query<BillingSubscriptionRow>("SELECT * FROM app.billing_subscriptions ORDER BY created_at DESC LIMIT 30"),
        db.query<PrivateBriefingRow>("SELECT * FROM app.private_briefing_requests ORDER BY created_at DESC LIMIT 30"),
        db.query<{ total_calls: string; total_units: string }>(
          "SELECT count(*)::text AS total_calls, coalesce(sum(cost_units),0)::text AS total_units FROM app.usage_events",
        ),
      ]);
      return {
        keys: keys.rows,
        pqls: pqls.rows,
        alerts: alerts.rows,
        subs: subs.rows,
        briefings: briefings.rows,
        totalCalls: Number(usage.rows[0]?.total_calls ?? 0),
        totalUnits: Number(usage.rows[0]?.total_units ?? 0),
      };
    });

    return c.json({
      ok: true,
      plans: publicPlans,
      api_keys: data.keys,
      pql_accounts: data.pqls,
      founder_alerts: data.alerts,
      subscriptions: data.subs,
      briefings: data.briefings,
      stripe_configured: stripeConfigured,
      founder_webhook_configured: webhookConfigured,
      usage_summary: {
        total_calls: data.totalCalls,
        total_units: data.totalUnits,
        active_keys: data.keys.filter((k) => k.active).length,
        hot_pql_count: data.pqls.filter((p) => p.stage === "hot_pql" || p.pql_score >= 80).length,
        unread_alerts: data.alerts.filter((a) => a.status === "unread").length,
        active_subscriptions: data.subs.filter((s) => s.status === "active").length,
        open_briefings: data.briefings.filter((b) => b.status === "new" || b.status === "demo_ready").length,
      },
    });
  });

  // =========================================================================
  // 1. SELF-SERVE API KEY MINTING, PQL CLUSTERING & 2+ DOMAIN FOUNDER ALERTS
  // =========================================================================

  r.post("/api-keys", async (c) => {
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "mint API keys",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    const b = (await c.req.json().catch(() => ({}))) as {
      label?: string;
      owner_email?: string;
      tier?: string;
      monthly_call_limit?: number;
      firm_name?: string;
    };
    const label = String(b.label ?? "").trim() || "Personal FactLot MCP Key";
    const ownerEmail = String(b.owner_email ?? "").trim().toLowerCase();
    if (!ownerEmail || !ownerEmail.includes("@")) {
      return c.json({ ok: false, error: "A valid owner_email is required to mint an API key." }, 400);
    }
    // Self-serve minting ONLY creates free-tier keys; paid tiers upgrade exclusively via verified Stripe webhooks!
    const tier = b.tier === "free_agent" ? "free_agent" : "free_dev";
    const maxForTier = TIER_LIMITS[tier]!;
    const rawLimit = Number(b.monthly_call_limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(maxForTier, Math.round(rawLimit)) : maxForTier;

    const rawSecret = `fl_live_${randomBytes(16).toString("hex")}`;
    const prefix = rawSecret.slice(0, 15);
    const hash = sha256Hex(rawSecret);
    const id = `key_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;

    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const keyRow = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const ins = await db.query<ApiKeyRow>(
        `INSERT INTO app.api_keys (id, org_id, label, key_prefix, key_hash, owner_email, tier, monthly_call_limit)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id, org_id, label, key_prefix, owner_email, tier, monthly_call_limit,
                   calls_this_month, circuit_breaker_tripped, billing_status, monthly_price_cents,
                   active, last_used_at, created_at`,
        [id, ctx.orgId, label, prefix, hash, ownerEmail, tier, limit],
      );
      return ins.rows[0];
    });

    const { pql, founderAlert } = await recordCorporateDomainSignup(opts.appPool, ctx.orgId, ownerEmail, b.firm_name);

    return c.json(
      {
        ok: true,
        api_key: keyRow,
        plaintext_key_once: rawSecret,
        pql_account: pql,
        founder_alert: founderAlert,
        mcp_snippet: {
          mcpServers: {
            factlot: {
              url: "https://app.factlot.com/mcp",
              headers: { "x-factlot-api-key": rawSecret },
            },
          },
        },
      },
      201,
    );
  });

  r.delete("/api-keys/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "revoke API keys",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const del = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query("DELETE FROM app.api_keys WHERE id = $1 RETURNING id", [id]);
      return res.rows[0];
    });
    if (!del) return c.json({ ok: false, error: "API key not found" }, 404);
    return c.json({ ok: true, id });
  });

  // =========================================================================
  // 2. USAGE METERING & HARD CIRCUIT-BREAKER PROTECTION (HTTP 429)
  // =========================================================================

  r.post("/meter", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
    });
    const b = (await c.req.json().catch(() => ({}))) as {
      api_key?: string;
      api_key_id?: string;
      event_kind?: string;
      tool_name?: string;
      cost_units?: number;
    };
    const rawUnits = Number(b.cost_units ?? 1);
    const units = Number.isFinite(rawUnits) ? Math.max(1, Math.min(500, Math.round(rawUnits))) : 1;
    const kind = ["mcp_tool_call", "parcel_dossier", "calc_pdf_report", "ai_concierge_turn", "a2a_task", "custody_certify"].includes(String(b.event_kind))
      ? String(b.event_kind)
      : "mcp_tool_call";
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    // Path A: Atomic cross-org metering by API key hash (works for EVERY org — demo + real customer orgs — zero TOCTOU race!)
    if (b.api_key) {
      const mRes = await opts.appPool.query<{
        outcome: string;
        key_id: string | null;
        org_id: string | null;
        label: string | null;
        key_prefix: string | null;
        owner_email: string | null;
        tier: string | null;
        monthly_call_limit: number;
        calls_this_month: number;
        circuit_breaker_tripped: boolean;
      }>("SELECT * FROM app.meter_api_key_by_hash($1, $2, $3, $4)", [
        sha256Hex(b.api_key),
        kind,
        String(b.tool_name ?? "mcp_tool"),
        units,
      ]);
      const row = mRes.rows[0];
      if (!row || row.outcome === "not_found") {
        return c.json({ ok: false, error: "Invalid or revoked FactLot API key." }, 401);
      }
      if (row.outcome === "quota_exceeded") {
        return c.json(
          {
            ok: false,
            error: `Circuit Breaker Active: Monthly quota (${row.monthly_call_limit} calls on ${row.tier}) reached. Upgrade to FactLot Pro ($49/seat/mo) or Team & Brokerage ($599/mo).`,
            code: "QUOTA_EXCEEDED_CIRCUIT_BREAKER",
            tier: row.tier,
            calls_this_month: row.calls_this_month,
            monthly_call_limit: row.monthly_call_limit,
            upgrade_plans: ["api_starter", "solo_pro", "api_pro"],
          },
          429,
        );
      }
      return c.json({
        ok: true,
        api_key: {
          id: row.key_id,
          org_id: row.org_id,
          label: row.label,
          key_prefix: row.key_prefix,
          owner_email: row.owner_email,
          tier: row.tier,
          monthly_call_limit: row.monthly_call_limit,
          calls_this_month: row.calls_this_month,
          circuit_breaker_tripped: row.circuit_breaker_tripped,
        },
        remaining_calls: row.monthly_call_limit - row.calls_this_month,
      });
    }

    // Path B: Org-scoped UI "Meter +1" button by api_key_id (atomic conditional UPDATE)
    const meterGuard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "meter API key by workspace ID",
    });
    if (!meterGuard.ok) return c.json(meterGuard.body, meterGuard.status);
    if (!b.api_key_id) return c.json({ ok: false, error: "api_key or api_key_id is required" }, 400);
    const out = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const upd = await db.query<ApiKeyRow>(
        `UPDATE app.api_keys
            SET calls_this_month = calls_this_month + $1,
                circuit_breaker_tripped = false,
                last_used_at = now()
          WHERE id = $2 AND active = true AND calls_this_month + $1 <= monthly_call_limit
          RETURNING id, org_id, label, key_prefix, owner_email, tier, monthly_call_limit,
                    calls_this_month, circuit_breaker_tripped, billing_status, monthly_price_cents,
                    active, last_used_at, created_at`,
        [units, b.api_key_id],
      );
      if (upd.rows[0]) {
        const k = upd.rows[0];
        await db.query(
          `INSERT INTO app.usage_events (id, org_id, api_key_id, actor_email, event_kind, tool_name, cost_units, estimated_cost_cents)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [`usg_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`, ctx.orgId, k.id, k.owner_email, kind, String(b.tool_name ?? "mcp_tool"), units, units * 2],
        );
        return { status: 200 as const, api_key: k, remaining_calls: k.monthly_call_limit - k.calls_this_month };
      }

      const cur = await db.query<ApiKeyRow>("SELECT * FROM app.api_keys WHERE id = $1 AND active = true LIMIT 1", [b.api_key_id]);
      if (!cur.rows[0]) return { error: "Invalid or revoked FactLot API key.", status: 401 as const };
      await db.query("UPDATE app.api_keys SET circuit_breaker_tripped = true, last_used_at = now() WHERE id = $1", [cur.rows[0].id]);
      return {
        error: `Circuit Breaker Active: Monthly quota (${cur.rows[0].monthly_call_limit} calls on ${cur.rows[0].tier}) reached.`,
        code: "QUOTA_EXCEEDED_CIRCUIT_BREAKER",
        tier: cur.rows[0].tier,
        calls_this_month: cur.rows[0].calls_this_month,
        monthly_call_limit: cur.rows[0].monthly_call_limit,
        status: 429 as const,
      };
    });

    if ("error" in out) {
      return c.json({ ok: false, error: out.error, code: out.code, tier: out.tier, calls_this_month: out.calls_this_month, monthly_call_limit: out.monthly_call_limit }, out.status);
    }
    return c.json({ ok: true, api_key: out.api_key, remaining_calls: out.remaining_calls });
  });

  // =========================================================================
  // 3. STRIPE CHECKOUT, BILLING PORTAL & HMAC-VERIFIED WEBHOOKS
  // =========================================================================

  r.post("/billing/checkout", async (c) => {
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "start billing checkout",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    const b = (await c.req.json().catch(() => ({}))) as {
      plan_code?: string;
      api_key_id?: string;
      customer_email?: string;
      success_url?: string;
      cancel_url?: string;
    };
    const rawPlanCode = String(b.plan_code ?? "");
    const planCode = (
      rawPlanCode === "pro_seat" ? "solo_pro" : rawPlanCode === "brokerage_team" ? "api_pro" : rawPlanCode
    ) as keyof typeof STRIPE_PLANS;
    const plan = STRIPE_PLANS[planCode];
    if (!plan) {
      return c.json({ ok: false, error: "Invalid plan_code. Choose solo_pro ($49/seat/mo) or api_pro ($599/mo Team)." }, 400);
    }
    const customerEmail = String(b.customer_email ?? ctx.email ?? "").trim().toLowerCase();
    if (!customerEmail || !customerEmail.includes("@")) {
      return c.json({ ok: false, error: "A valid customer_email is required for Stripe Checkout." }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const origin = new URL(c.req.url).origin;
    const safeReturn = (u: string | undefined, fallback: string) => {
      if (!u) return fallback;
      try {
        const parsed = new URL(u);
        if (parsed.protocol === "https:" || parsed.hostname === "localhost") return u;
      } catch {
        // ignore invalid URL
      }
      return fallback;
    };
    const successUrl = safeReturn(b.success_url, `${origin}/#growth?checkout=success&plan=${plan.code}`);
    const cancelUrl = safeReturn(b.cancel_url, `${origin}/#growth?checkout=canceled&plan=${plan.code}`);

    const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() || "";
    const subId = `sub_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    let stripeSessionId = `cs_preview_${randomBytes(10).toString("hex")}`;
    let checkoutUrl = `${origin}/#growth?preview_session=${stripeSessionId}&plan=${plan.code}`;
    let billingMode: "stripe_live" | "stripe_test" | "preview_mode" = "preview_mode";

    if (stripeKey) {
      const form = new URLSearchParams();
      form.set("mode", "subscription");
      form.set("customer_email", customerEmail);
      form.set("success_url", successUrl);
      form.set("cancel_url", cancelUrl);
      form.set("metadata[org_id]", ctx.orgId);
      form.set("metadata[plan_code]", plan.code);
      if (b.api_key_id) form.set("metadata[api_key_id]", b.api_key_id);

      const configuredPriceId = process.env[plan.price_env]?.trim();
      if (configuredPriceId) {
        form.set("line_items[0][price]", configuredPriceId);
        form.set("line_items[0][quantity]", "1");
      } else {
        form.set("line_items[0][price_data][currency]", "usd");
        form.set("line_items[0][price_data][unit_amount]", String(plan.monthly_price_cents));
        form.set("line_items[0][price_data][recurring][interval]", "month");
        form.set("line_items[0][price_data][product_data][name]", `FactLot ${plan.name}`);
        form.set("line_items[0][price_data][product_data][description]", plan.description);
        form.set("line_items[0][quantity]", "1");
      }

      const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
        signal: AbortSignal.timeout(12_000),
      });
      const stripeJson = (await stripeRes.json().catch(() => ({}))) as {
        id?: string;
        url?: string;
        error?: { message?: string };
      };
      if (!stripeRes.ok || !stripeJson.id || !stripeJson.url) {
        return c.json({ ok: false, error: stripeJson.error?.message || "Stripe Checkout creation failed." }, 502);
      }
      stripeSessionId = stripeJson.id;
      checkoutUrl = stripeJson.url;
      billingMode = stripeKey.startsWith("sk_live_") ? "stripe_live" : "stripe_test";
    }

    const row = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const ins = await db.query<BillingSubscriptionRow>(
        `INSERT INTO app.billing_subscriptions
          (id, org_id, api_key_id, customer_email, plan_code, plan_name, monthly_price_cents,
           monthly_call_limit, stripe_checkout_session_id, checkout_url, billing_mode, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'checkout_pending')
         RETURNING *`,
        [
          subId,
          ctx.orgId,
          b.api_key_id || null,
          customerEmail,
          plan.code,
          plan.name,
          plan.monthly_price_cents,
          plan.monthly_call_limit,
          stripeSessionId,
          checkoutUrl,
          billingMode,
        ],
      );
      if (b.api_key_id) {
        await db.query(
          "UPDATE app.api_keys SET billing_status = 'checkout_pending' WHERE id = $1",
          [b.api_key_id],
        );
      }
      return ins.rows[0];
    });

    return c.json(
      {
        ok: true,
        mode: billingMode,
        session_id: stripeSessionId,
        checkout_url: checkoutUrl,
        subscription: row,
        setup_note:
          billingMode === "preview_mode"
            ? "Stripe Preview Mode active. Mount STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET in Cloud Secret Manager to activate live Stripe Hosted Checkout."
            : undefined,
      },
      201,
    );
  });

  /** Demo-only preview checkout completion (strictly disabled whenever STRIPE_SECRET_KEY is configured!). */
  r.post("/billing/complete-demo-checkout", async (c) => {
    if (process.env.STRIPE_SECRET_KEY?.trim() || !opts.allowDemoWrites) {
      return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Disabled in read-only demo or live Stripe mode — upgrades occur via verified Stripe webhooks." }, 403);
    }
    const ctx = await resolveCtx(c);
    if (!ctx.isDemo) {
      return c.json({ ok: false, error: "Preview checkout completion is restricted to demo workspaces." }, 403);
    }
    const b = (await c.req.json().catch(() => ({}))) as { session_id?: string };
    const sessionId = String(b.session_id ?? "").trim();
    if (!sessionId.startsWith("cs_preview_")) {
      return c.json({ ok: false, error: "Valid preview session_id is required." }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const res = await opts.appPool.query(
      "SELECT * FROM app.apply_stripe_checkout_completed($1, $2, $3)",
      [sessionId, `cus_preview_${randomBytes(4).toString("hex")}`, `sub_preview_${randomBytes(4).toString("hex")}`],
    );
    if (!res.rows[0]) return c.json({ ok: false, error: "Checkout session not found" }, 404);
    return c.json({
      ok: true,
      upgraded: res.rows[0],
      message: `Upgraded to ${res.rows[0].plan_code} (${res.rows[0].monthly_call_limit.toLocaleString()} calls/mo) and reset API circuit breaker.`,
    });
  });

  /** Real Stripe Webhook receiver (HMAC-SHA256 Stripe-Signature verified with timingSafeEqual). */
  r.post("/billing/webhook", async (c) => {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!webhookSecret) {
      return c.json({ ok: false, error: "STRIPE_WEBHOOK_SECRET is not configured on this server." }, 503);
    }
    const rawBody = await c.req.text();
    const sig = c.req.header("stripe-signature") ?? "";
    if (!verifyStripeSignature(rawBody, sig, webhookSecret)) {
      return c.json({ ok: false, error: "Invalid Stripe-Signature header." }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const event = JSON.parse(rawBody) as {
      type?: string;
      data?: { object?: Record<string, unknown> };
    };
    const obj = event.data?.object ?? {};

    if (event.type === "checkout.session.completed") {
      const sessionId = String(obj.id ?? "");
      const customerId = String(obj.customer ?? "");
      const subscriptionId = String(obj.subscription ?? "");
      if (sessionId) {
        await opts.appPool.query("SELECT * FROM app.apply_stripe_checkout_completed($1, $2, $3)", [
          sessionId,
          customerId,
          subscriptionId,
        ]);
      }
    } else if (event.type === "customer.subscription.deleted") {
      const subscriptionId = String(obj.id ?? "");
      if (subscriptionId) {
        await opts.appPool.query("SELECT app.apply_stripe_subscription_canceled($1)", [subscriptionId]);
      }
    }

    return c.json({ ok: true, received: true, event_type: event.type ?? "unknown" });
  });

  /** Stripe Billing Portal session creator for active paid subscribers. */
  r.post("/billing/portal", async (c) => {
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "open Stripe billing portal",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    const stripeKey = process.env.STRIPE_SECRET_KEY?.trim();
    if (!stripeKey) {
      return c.json({ ok: false, error: "Mount STRIPE_SECRET_KEY to open the live Stripe Customer Billing Portal." }, 503);
    }
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const sub = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<BillingSubscriptionRow>(
        "SELECT * FROM app.billing_subscriptions WHERE stripe_customer_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1",
      );
      return res.rows[0];
    });
    if (!sub?.stripe_customer_id) {
      return c.json({ ok: false, error: "No active Stripe customer found for this workspace." }, 404);
    }
    const origin = new URL(c.req.url).origin;
    const form = new URLSearchParams({
      customer: sub.stripe_customer_id,
      return_url: `${origin}/#growth`,
    });
    const rStripe = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${stripeKey}`, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const j = (await rStripe.json().catch(() => ({}))) as { url?: string; error?: { message?: string } };
    if (!rStripe.ok || !j.url) {
      return c.json({ ok: false, error: j.error?.message || "Failed to create Stripe Billing Portal session." }, 502);
    }
    return c.json({ ok: true, portal_url: j.url });
  });

  r.delete("/billing/subscriptions/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "delete billing subscription record",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const del = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query("DELETE FROM app.billing_subscriptions WHERE id = $1 RETURNING id", [id]);
      return res.rows[0];
    });
    if (!del) return c.json({ ok: false, error: "Subscription record not found" }, 404);
    return c.json({ ok: true, id });
  });

  // =========================================================================
  // 4. AUTOMATED 2+ DOMAIN FOUNDER PQL ALERTS
  // =========================================================================

  r.get("/alerts", async (c) => {
    const ctx = await resolveCtx(c);
    if (ctx.forbiddenRequestedOrgId) {
      return c.json(
        {
          ok: false,
          code: "FORBIDDEN_ORG_MEMBERSHIP",
          error: `Forbidden: authenticated user is not an active member of requested X-FactLot-Org-Id "${ctx.forbiddenRequestedOrgId}".`,
        },
        403,
      );
    }
    if (ctx.isDemo && !opts.allowDemoWrites) {
      return c.json(
        {
          ok: false,
          code: "AUTH_REQUIRED",
          error: "Sign in as a workspace principal to inspect organization PQL alerts.",
        },
        401,
      );
    }
    if (ctx.role !== "broker" && ctx.role !== "owner") {
      return c.json({ ok: false, code: "ROLE_FORBIDDEN", error: "Only workspace principals may view organization alerts." }, 403);
    }
    if (!opts.appPool) {
      return c.json({ ok: true, unread_count: 0, alerts: [] });
    }
    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<FounderAlertRow>(
        "SELECT * FROM app.founder_alerts ORDER BY CASE WHEN status = 'unread' THEN 0 ELSE 1 END, created_at DESC LIMIT 50",
      );
      return res.rows;
    });
    return c.json({
      ok: true,
      unread_count: rows.filter((a) => a.status === "unread").length,
      alerts: rows,
    });
  });

  r.post("/alerts/:id/ack", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "acknowledge founder alerts",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    const b = (await c.req.json().catch(() => ({}))) as { status?: string };
    const status = b.status === "briefing_booked" ? "briefing_booked" : "acknowledged";
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const row = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<FounderAlertRow>(
        `UPDATE app.founder_alerts
            SET status = $1, acknowledged_at = now()
          WHERE id = $2 RETURNING *`,
        [status, id],
      );
      return res.rows[0];
    });
    if (!row) return c.json({ ok: false, error: "Founder alert not found" }, 404);
    return c.json({ ok: true, alert: row });
  });

  r.delete("/alerts/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "delete founder alerts",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const del = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query("DELETE FROM app.founder_alerts WHERE id = $1 RETURNING id", [id]);
      return res.rows[0];
    });
    if (!del) return c.json({ ok: false, error: "Founder alert not found" }, 404);
    return c.json({ ok: true, id });
  });

  // =========================================================================
  // 5. PQL ACCOUNT GRAPH MANAGEMENT (FOUNDER PRODUCT-LED SALES)
  // =========================================================================

  r.patch("/pqls/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "update PQL account stage",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    const b = (await c.req.json().catch(() => ({}))) as { stage?: string; notes?: string };
    const stage = ["detected", "hot_pql", "demo_built", "briefing_scheduled", "proposal_sent", "closed_flagship"].includes(String(b.stage))
      ? String(b.stage)
      : null;
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const row = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<BrokeragePqlRow>(
        `UPDATE app.brokerage_pql_signals
            SET stage = COALESCE($1, stage),
                notes = COALESCE($2, notes),
                updated_at = now()
          WHERE id = $3 RETURNING *`,
        [stage, typeof b.notes === "string" ? b.notes : null, id],
      );
      return res.rows[0];
    });
    if (!row) return c.json({ ok: false, error: "PQL account not found" }, 404);
    return c.json({ ok: true, pql_account: row });
  });

  r.delete("/pqls/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "delete PQL account",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const del = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query("DELETE FROM app.brokerage_pql_signals WHERE id = $1 RETURNING id", [id]);
      return res.rows[0];
    });
    if (!del) return c.json({ ok: false, error: "PQL not found" }, 404);
    return c.json({ ok: true, id });
  });

  // =========================================================================
  // 6. PRIVATE INSTITUTIONAL BRIEFING INTAKE (UNPUBLISHED FLAGSHIP OFFER)
  // =========================================================================

  r.post("/briefings", async (c) => {
    const ctx = await resolveCtx(c);
    if (ctx.isDemo && !opts.allowDemoWrites) {
      return c.json(
        {
          ok: false,
          code: "DEMO_READ_ONLY",
          error: "Live demo is read-only. Sign in to submit a tracked Private Briefing request from your workspace.",
        },
        403,
      );
    }
    const b = (await c.req.json().catch(() => ({}))) as {
      contact_name?: string;
      contact_email?: string;
      firm_name?: string;
      custom_domain?: string;
      stakeholder_type?: string;
      metro?: string;
      team_size?: number;
      current_stack?: string;
      notes?: string;
    };
    const contactName = String(b.contact_name ?? "").trim();
    const contactEmail = String(b.contact_email ?? "").trim();
    const firmName = String(b.firm_name ?? "").trim();
    if (!contactName || !contactEmail || !firmName) {
      return c.json({ ok: false, error: "contact_name, contact_email, and firm_name are required" }, 400);
    }
    if (!opts.appPool) return c.json({ ok: false, error: "Database unavailable" }, 503);

    const rawSize = Number(b.team_size ?? 10);
    const teamSize = Number.isFinite(rawSize) ? Math.max(1, Math.min(500, Math.round(rawSize))) : 10;
    const stakeholderType = ["brokerage", "owner_operator", "property_manager", "lender", "investor_fund", "enterprise_api"].includes(String(b.stakeholder_type))
      ? String(b.stakeholder_type)
      : "brokerage";
    const domain = String(b.custom_domain ?? "").trim() || (contactEmail.includes("@") ? contactEmail.split("@")[1] : null);
    const legacyAnnualDollars = teamSize * 7800;
    const estSavingsCents = Math.max(1200000, Math.round(legacyAnnualDollars * 0.68) * 100);
    const demoUrl = buildRebrandedDemoUrl(firmName, domain);
    const id = `brf_${Date.now().toString(36)}_${randomBytes(2).toString("hex")}`;

    const res = await opts.appPool.query<PrivateBriefingRow>(
      "SELECT * FROM app.submit_private_briefing($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
      [
        ctx.orgId,
        id,
        contactName,
        contactEmail,
        firmName,
        domain,
        stakeholderType,
        String(b.metro ?? "Greater Houston").trim(),
        teamSize,
        String(b.current_stack ?? "CoStar + Buildout + Agency Website").trim(),
        estSavingsCents,
        demoUrl,
        String(b.notes ?? "").trim() || null,
      ],
    );

    return c.json(
      {
        ok: true,
        briefing: res.rows[0],
        message: "Private Institutional Briefing received — we have auto-generated a live preview of your firm's AI-native platform.",
      },
      201,
    );
  });

  r.delete("/briefings/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "delete briefing request",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    if (!opts.appPool) return c.json({ ok: false }, 503);
    const del = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query("DELETE FROM app.private_briefing_requests WHERE id = $1 RETURNING id", [id]);
      return res.rows[0];
    });
    if (!del) return c.json({ ok: false, error: "Briefing not found" }, 404);
    return c.json({ ok: true, id });
  });

  return r;
}
