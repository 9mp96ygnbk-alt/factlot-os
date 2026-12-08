/**
 * Authentication, Self-Serve Organization Onboarding & Agent Invite Routes.
 * Mounted at `/api/v1/auth`.
 */
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { withOrg, type DbPool } from "@factlot-platform/db";
import { verifyFirebaseToken, type AuthContext } from "./auth.ts";
import { guardMutation } from "./rbac-policy.ts";
import { DEMO_BROKER_ORG_ID, listUserOrgsFromDb, resolveWorkspaceContext } from "./workspace-store.ts";
import { recordCorporateDomainSignup } from "./routes-growth.ts";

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
      // Auto-register the founding principal on an Owner organization's authorized signers roster
      if (workspace?.org_id && workspace?.role === "owner" && claims.email) {
        const ownerOrgId = String(workspace.org_id);
        const principalName = displayName || claims.email.split("@")[0] || "Managing Principal";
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
      // Non-blocking PQL account graphing + 2+ agent founder alert trigger on corporate signups
      if (claims.email && !claims.email.endsWith("@factlot-test.example")) {
        await recordCorporateDomainSignup(deps.appPool, DEMO_BROKER_ORG_ID, claims.email, orgName || null).catch(() => {});
      }
      const updated = await listUserOrgsFromDb(deps.appPool, claims.uid);
      return c.json({ ok: true, workspace, user: updated.user, orgs: updated.orgs }, 201);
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
    return c.json(
      {
        ok: true,
        invite: row,
        invite_url: `${origin}/#invite=${code}`,
      },
      201,
    );
  });

  return r;
}
