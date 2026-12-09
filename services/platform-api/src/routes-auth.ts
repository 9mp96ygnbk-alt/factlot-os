/**
 * Authentication, Self-Serve Organization Onboarding & Agent Invite Routes.
 * Mounted at `/api/v1/auth`.
 */
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { withOrg, type DbPool } from "@factlot-platform/db";
import { verifyFirebaseToken, type AuthContext } from "./auth.ts";
import { guardMutation } from "./rbac-policy.ts";
import {
  DEMO_BROKER_ORG_ID,
  listUserOrgsFromDb,
  loadWorkspaceState,
  resolveWorkspaceContext,
  saveWorkspaceState,
} from "./workspace-store.ts";
import { recordCorporateDomainSignup } from "./routes-growth.ts";
import { ensureOrgPacketSealIdentity } from "./routes-packets.ts";

export interface AuthRouteDeps {
  appPool: DbPool | null;
  firebaseProjectId?: string;
  testBypassAuth?: AuthContext;
  allowDemoWrites?: boolean;
}

export function createAuthRoutes(deps: AuthRouteDeps) {
  const r = new Hono();
  const projectId =
    deps.firebaseProjectId ?? process.env.FIREBASE_PROJECT_ID ?? process.env.GCP_PROJECT_ID ?? "";

  async function requireFirebaseUser(req: Request) {
    const header = req.headers.get("authorization") ?? "";
    if (!header.startsWith("Bearer ")) return null;
    const token = header.slice(7).trim();
    if (!token || !projectId) return null;
    try {
      return await verifyFirebaseToken(token, projectId);
    } catch {
      return null;
    }
  }

  /** Inspect current signed-in user + all RLS organizations they belong to. */
  r.get("/me", async (c) => {
    const claims = await requireFirebaseUser(c.req.raw);
    if (!claims) {
      return c.json({ ok: true, authenticated: false, user: null, orgs: [] });
    }
    const data = await listUserOrgsFromDb(deps.appPool, claims.uid);
    return c.json({
      ok: true,
      authenticated: true,
      firebase_uid: claims.uid,
      email: claims.email,
      email_verified: claims.emailVerified === true,
      user: data.user,
      orgs: data.orgs,
      needs_onboarding: data.orgs.length === 0,
    });
  });

  /** Create a new Commercial Brokerage or Owner organization, OR join an existing firm via invite code. */
  r.post("/onboard", async (c) => {
    const claims = await requireFirebaseUser(c.req.raw);
    if (!claims) return c.json({ ok: false, error: "Sign in required before onboarding" }, 401);
    if (!deps.appPool) return c.json({ ok: false, error: "Database not connected" }, 503);

    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const displayName = String(b.display_name ?? "").trim();
    const orgName = String(b.org_name ?? "").trim();
    const orgKind = String(b.org_kind ?? "brokerage").trim();
    const slug = String(b.slug ?? "").trim();
    const customDomain = String(b.custom_domain ?? "").trim();
    const trecLicense = String(b.trec_license ?? "").trim();
    const siteTheme = String(b.site_theme ?? "portfolio").trim();
    const inviteCode = String(b.invite_code ?? "").trim();
    const officeAddress = String(b.office_address ?? "").trim() || "Houston, TX";
    const phone = String(b.phone ?? "").trim() || "(713) 555-0100";
    const specialty =
      String(b.specialty ?? "").trim() || "Commercial Investment Sales & Agency Leasing";
    const principalTitle = String(b.principal_title ?? "").trim() || "Managing Principal & Broker";

    if (!inviteCode && orgName.length < 2) {
      return c.json({ ok: false, error: "Firm / organization name is required (min 2 characters)" }, 400);
    }

    try {
      const res = await deps.appPool.query<{ result: Record<string, unknown> }>(
        "SELECT app.onboard_workspace($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) AS result",
        [
          claims.uid,
          claims.email,
          displayName || claims.email.split("@")[0] || "Principal",
          orgName,
          orgKind,
          slug,
          customDomain,
          trecLicense,
          siteTheme,
          inviteCode,
        ],
      );
      const workspace = res.rows[0]?.result;
      const provisionedOrgId = workspace?.org_id ? String(workspace.org_id) : "";
      const provisionedSlug = workspace?.slug ? String(workspace.slug) : "";
      const principalName = displayName || claims.email.split("@")[0] || "Managing Principal";

      // Persist clean-slate brokerage workspace_state immediately so public website, 2026 TREC IABS 1-2 & CMS are live on second 1
      if (provisionedOrgId && workspace?.kind === "brokerage") {
        const domain = customDomain || `${provisionedSlug || "firm"}.factlot.com`;
        const cleanTheme = ["portfolio", "principal", "gallery", "index"].includes(siteTheme)
          ? siteTheme
          : "portfolio";
        const iabsUrl = `/api/v1/broker/public-site/iabs?slug=${encodeURIComponent(provisionedSlug || "firm")}`;
        const joinedViaInvite = Boolean(workspace?.joined_via_invite);
        const memberRole = String(workspace?.role ?? "broker");

        if (!joinedViaInvite) {
          const cleanBrokerWs = {
            firm: {
              name: String(workspace?.name ?? orgName),
              domain,
              theme: cleanTheme,
              trec_broker_license: trecLicense || "TX #Pending",
              trec_iabs_url: iabsUrl,
              trec_cpn_url: "https://www.trec.texas.gov/forms/consumer-protection-notice",
              office_address: officeAddress,
              phone,
              require_listing_agreement: true,
              seo_title: `${String(workspace?.name ?? orgName)} — Greater Houston Commercial Real Estate`,
              seo_description: `${String(workspace?.name ?? orgName)} verified commercial offerings, 4-page brochures, and HCAD provenance powered by FactLot.`,
              concierge_enabled: true,
              ai_crawlers_allowed: true,
            },
            agents: [
              {
                id: `ag_${Date.now().toString(36)}`,
                name: principalName,
                title: principalTitle,
                role: "managing_broker",
                specialty,
                license_number: trecLicense || "TX #Pending",
                email: claims.email || `broker@${domain}`,
                phone,
                split_pct: 80,
                annual_cap_dollars: 25000,
                ytd_house_dollars: 0,
                bio: `${principalTitle} at ${String(workspace?.name ?? orgName)}, serving Greater Houston commercial real estate principals.`,
                show_on_website: true,
                active: true,
                created_at: new Date().toISOString(),
              },
            ],
            listings: [],
            inquiries: [],
            deals: [],
            drafts: [],
            activity: [
              {
                id: `act_${Date.now().toString(36)}`,
                time: new Date().toISOString().slice(11, 16) + " UTC",
                action_text: `Onboarded ${String(workspace?.name ?? orgName)} clean-slate brokerage workspace (${trecLicense || "TX #Pending"})`,
                badge: "Day-1 Ready",
                badge_class: "green",
              },
            ],
            comparables: [],
            contacts: [],
          };
          await saveWorkspaceState(deps.appPool, provisionedOrgId, "broker", cleanBrokerWs).catch(() => {});
        } else if (["broker", "agent", "assistant"].includes(memberRole)) {
          const existingWs = await loadWorkspaceState<Record<string, unknown>>(
            deps.appPool,
            provisionedOrgId,
            "broker",
            () => ({ agents: [], listings: [], inquiries: [], deals: [], drafts: [], activity: [], comparables: [], contacts: [] }),
          ).catch(() => null);
          if (existingWs && Array.isArray(existingWs.agents)) {
            const alreadyInRoster = existingWs.agents.some(
              (a) => String((a as { email?: string }).email ?? "").toLowerCase() === String(claims.email ?? "").toLowerCase(),
            );
            if (!alreadyInRoster) {
              existingWs.agents.push({
                id: `ag_${Date.now().toString(36)}`,
                name: principalName,
                title: memberRole === "broker" ? "Broker Associate" : memberRole === "assistant" ? "Transaction Coordinator" : "Commercial Advisor, Sales Agent",
                role: memberRole === "broker" ? "managing_broker" : "sales_agent",
                specialty,
                license_number: trecLicense || "TX #Pending",
                email: claims.email,
                phone,
                split_pct: 75,
                annual_cap_dollars: 25000,
                ytd_house_dollars: 0,
                bio: `Licensed commercial advisor at ${String(workspace?.name ?? "Brokerage")}.`,
                show_on_website: memberRole !== "assistant",
                active: true,
                created_at: new Date().toISOString(),
              });
              await saveWorkspaceState(deps.appPool, provisionedOrgId, "broker", existingWs).catch(() => {});
            }
          }
        }
      }

      // Auto-register the founding principal on an Owner organization's authorized signers roster
      if (provisionedOrgId && workspace?.role === "owner" && claims.email) {
        const ownerOrgId = provisionedOrgId;
        await withOrg(deps.appPool, ownerOrgId, async (client) => {
          const existing = await client.query(
            "SELECT id FROM app.owner_authorized_signers WHERE lower(email) = lower($1) LIMIT 1",
            [claims.email],
          );
          if (existing.rows.length === 0) {
            await client.query(
              `INSERT INTO app.owner_authorized_signers (
                 id, org_id, full_name, title, email, single_approval_limit_cents,
                 can_certify_packages, can_approve_capex, can_appoint_tax_agent, active
               ) VALUES ($1, $2::uuid, $3, 'Managing Principal', $4, 5000000, true, true, true, true)`,
              [`sig_${randomBytes(5).toString("hex")}`, ownerOrgId, principalName, claims.email],
            );
          }
        }).catch(() => {});
      }

      // Provision dedicated per-organization Ed25519 sender seal identity immediately
      const sealIdentity = provisionedOrgId
        ? await ensureOrgPacketSealIdentity(provisionedOrgId, deps.appPool).catch(() => null)
        : null;

      // Non-blocking PQL account graphing + 2+ agent founder alert trigger on corporate signups
      if (claims.email && !claims.email.endsWith("@factlot-test.example")) {
        await recordCorporateDomainSignup(deps.appPool, DEMO_BROKER_ORG_ID, claims.email, orgName || null).catch(() => {});
      }
      const updated = await listUserOrgsFromDb(deps.appPool, claims.uid);
      return c.json(
        {
          ok: true,
          workspace,
          seal_identity: sealIdentity,
          links: provisionedSlug
            ? {
                broker_os_url: "/#broker",
                public_site_url: `/broker-site.html?slug=${encodeURIComponent(provisionedSlug)}`,
                listings_directory_url: `/listings?org=${encodeURIComponent(provisionedSlug)}`,
                iabs_url: `/api/v1/broker/public-site/iabs?slug=${encodeURIComponent(provisionedSlug)}`,
              }
            : null,
          user: updated.user,
          orgs: updated.orgs,
        },
        201,
      );
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : "Onboarding failed" }, 400);
    }
  });

  /** List team invites for the active workspace (Managing Broker / Owner only). */
  r.get("/invites", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, deps.appPool, {
      kind: "broker",
      firebaseProjectId: deps.firebaseProjectId,
      testBypassAuth: deps.testBypassAuth,
    });
    if (!deps.appPool || ctx.isDemo || (ctx.role !== "broker" && ctx.role !== "owner")) {
      return c.json({ ok: true, invites: [] });
    }
    const rows = await withOrg(deps.appPool, ctx.orgId, async (client) => {
      const res = await client.query(
        `SELECT id, email, display_name, role, title, license_number, invite_code, status, created_at, accepted_at
           FROM app.agent_invites
          ORDER BY created_at DESC
          LIMIT 50`,
      );
      return res.rows;
    });
    return c.json({ ok: true, invites: rows });
  });

  /** Create a shareable invite link so licensed real estate agents can join this brokerage workspace. */
  r.post("/invites", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, deps.appPool, {
      kind: "broker",
      firebaseProjectId: deps.firebaseProjectId,
      testBypassAuth: deps.testBypassAuth,
    });
    const guard = guardMutation(ctx, {
      allowDemoWrites: deps.allowDemoWrites,
      allowedRoles: ["broker", "owner"],
      actionLabel: "invite team members",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    if (!deps.appPool) return c.json({ ok: false, error: "Database not connected" }, 503);

    const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const email = String(b.email ?? "").trim().toLowerCase();
    if (!email || !email.includes("@")) {
      return c.json({ ok: false, error: "Valid agent email is required" }, 400);
    }
    const displayName = String(b.display_name ?? b.name ?? "").trim();
    const validRoles = ["broker", "agent", "assistant", "owner", "pm", "tenant", "lender", "tax_consultant", "attorney", "investor"];
    let role = validRoles.includes(String(b.role)) ? String(b.role) : "agent";
    if (!ctx.isDemo && role === "broker" && ctx.role !== "broker") role = "agent";
    if (!ctx.isDemo && role === "owner" && ctx.role !== "owner") role = "pm";
    const title = String(b.title ?? "Commercial Advisor").trim();
    const licenseNumber = String(b.license_number ?? "").trim();
    const code = `INV-${randomBytes(5).toString("hex").toUpperCase()}`;

    const row = await withOrg(deps.appPool, ctx.orgId, async (client) => {
      const res = await client.query(
        `INSERT INTO app.agent_invites (org_id, email, display_name, role, title, license_number, invite_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, email, display_name, role, title, license_number, invite_code, status, created_at`,
        [ctx.orgId, email, displayName || null, role, title || null, licenseNumber || null, code],
      );
      return res.rows[0];
    });

    const origin = new URL(c.req.url).origin;
    const firmParam = ctx.org?.name ? `&firm=${encodeURIComponent(ctx.org.name)}` : "";
    const roleParam = `&role=${encodeURIComponent(role)}`;
    return c.json(
      {
        ok: true,
        invite: row,
        invite_url: `${origin}/onboard#invite=${encodeURIComponent(code)}${firmParam}${roleParam}`,
        legacy_invite_url: `${origin}/#invite=${code}`,
      },
      201,
    );
  });

  return r;
}
