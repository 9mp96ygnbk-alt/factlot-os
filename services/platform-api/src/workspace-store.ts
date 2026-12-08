/**
 * Multi-Tenant PostgreSQL 17 Workspace Store (FORCE ROW LEVEL SECURITY).
 *
 * - Authenticated users (Firebase RS256 Bearer token) operate strictly inside their
 *   own RLS-isolated `org_id` in `app.workspace_state`.
 * - Unauthenticated visitors seamlessly explore the pre-seeded Houston Demo orgs
 *   (Bayou Commercial Partners & Gulf Coast Industrial Holdings) — also persisted in Postgres.
 * - When `appPool` is null (isolated unit tests), falls back to an in-memory Map keyed by org_id.
 */
import { withOrg, type DbPool } from "@factlot-platform/db";
import type { StakeholderRole } from "@factlot-platform/contracts";
import { verifyFirebaseToken, type AuthContext } from "./auth.ts";

export const DEMO_BROKER_ORG_ID = "00000000-0000-4000-8000-000000000001";
export const DEMO_OWNER_ORG_ID = "00000000-0000-4000-8000-000000000002";
export const DEMO_TAX_ORG_ID = "00000000-0000-4000-8000-000000000003";

export function isDemoOrgId(orgId: string | null | undefined): boolean {
  return orgId === DEMO_BROKER_ORG_ID || orgId === DEMO_OWNER_ORG_ID || orgId === DEMO_TAX_ORG_ID;
}

export interface UserOrgSummary {
  org_id: string;
  slug: string;
  name: string;
  kind: string;
  role: StakeholderRole;
  title?: string | null;
  license_number?: string | null;
  trec_broker_license?: string | null;
  site_theme?: string | null;
  custom_domain?: string | null;
  domain_status?: string | null;
}

export interface WorkspaceRequestContext {
  orgId: string;
  role: StakeholderRole;
  userId: string | null;
  firebaseUid: string | null;
  email: string | null;
  emailVerified?: boolean;
  displayName: string | null;
  isDemo: boolean;
  org: UserOrgSummary | null;
  forbiddenRequestedOrgId?: string | null;
}

const memoryFallback = new Map<string, unknown>();

export async function listUserOrgsFromDb(
  appPool: DbPool | null,
  firebaseUid: string,
): Promise<{
  user: { id: string; firebase_uid: string; email: string; display_name: string } | null;
  orgs: UserOrgSummary[];
}> {
  if (!appPool) return { user: null, orgs: [] };
  const res = await appPool.query<{ data: { user: { id: string; firebase_uid: string; email: string; display_name: string } | null; orgs: UserOrgSummary[] } }>(
    "SELECT app.list_user_orgs($1) AS data",
    [firebaseUid],
  );
  const data = res.rows[0]?.data;
  return {
    user: data?.user ?? null,
    orgs: Array.isArray(data?.orgs) ? data.orgs : [],
  };
}

export async function resolveWorkspaceContext(
  req: Request,
  appPool: DbPool | null,
  opts: {
    kind: "broker" | "owner";
    firebaseProjectId?: string;
    testBypassAuth?: AuthContext;
  },
): Promise<WorkspaceRequestContext> {
  const defaultDemoOrgId = opts.kind === "broker" ? DEMO_BROKER_ORG_ID : DEMO_OWNER_ORG_ID;
  const defaultDemoRole: StakeholderRole = opts.kind === "broker" ? "broker" : "owner";

  if (opts.testBypassAuth) {
    return {
      orgId: opts.testBypassAuth.orgId,
      role: opts.testBypassAuth.role,
      userId: opts.testBypassAuth.userId,
      firebaseUid: opts.testBypassAuth.firebaseUid,
      email: opts.testBypassAuth.email,
      emailVerified: opts.testBypassAuth.emailVerified ?? true,
      displayName: opts.testBypassAuth.email,
      isDemo: false,
      org: null,
    };
  }

  const authHeader = req.headers.get("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return {
      orgId: defaultDemoOrgId,
      role: defaultDemoRole,
      userId: null,
      firebaseUid: null,
      email: null,
      displayName: null,
      isDemo: true,
      org: null,
    };
  }

  const token = authHeader.slice(7).trim();
  const projectId =
    opts.firebaseProjectId ?? process.env.FIREBASE_PROJECT_ID ?? process.env.GCP_PROJECT_ID ?? "";
  if (!token || !projectId) {
    return {
      orgId: defaultDemoOrgId,
      role: defaultDemoRole,
      userId: null,
      firebaseUid: null,
      email: null,
      displayName: null,
      isDemo: true,
      org: null,
    };
  }

  try {
    const claims = await verifyFirebaseToken(token, projectId);
    const { user, orgs } = await listUserOrgsFromDb(appPool, claims.uid);
    const explicitHeaderOrg = (req.headers.get("x-factlot-org-id") ?? "").trim();
    const requestedOrgId = explicitHeaderOrg || claims.orgId || "";

    // Fail-closed cross-tenant header check: if client explicitly supplies X-FactLot-Org-Id for a non-demo org
    // and the authenticated user is NOT an active member of that org, mark forbiddenRequestedOrgId!
    if (explicitHeaderOrg && !isDemoOrgId(explicitHeaderOrg) && !orgs.some((o) => o.org_id === explicitHeaderOrg)) {
      return {
        orgId: defaultDemoOrgId,
        role: defaultDemoRole,
        userId: user?.id ?? null,
        firebaseUid: claims.uid,
        email: claims.email,
        emailVerified: claims.emailVerified === true,
        displayName: user?.display_name ?? claims.email,
        isDemo: false,
        org: null,
        forbiddenRequestedOrgId: explicitHeaderOrg,
      };
    }

    // Explicit org match first, then preferred org kind, then first org
    const chosen =
      (requestedOrgId ? orgs.find((o) => o.org_id === requestedOrgId) : undefined) ??
      orgs.find((o) => (opts.kind === "broker" ? o.kind === "brokerage" : o.kind !== "brokerage")) ??
      orgs[0] ??
      null;

    if (chosen && user) {
      return {
        orgId: chosen.org_id,
        role: chosen.role,
        userId: user.id,
        firebaseUid: claims.uid,
        email: user.email,
        emailVerified: claims.emailVerified === true && user.email.toLowerCase() === claims.email.toLowerCase(),
        displayName: user.display_name,
        isDemo: false,
        org: chosen,
      };
    }

    // Authenticated Firebase user who hasn't completed onboarding yet -> demo read fallback
    return {
      orgId: defaultDemoOrgId,
      role: defaultDemoRole,
      userId: user?.id ?? null,
      firebaseUid: claims.uid,
      email: claims.email,
      emailVerified: claims.emailVerified === true,
      displayName: user?.display_name ?? claims.email,
      isDemo: true,
      org: null,
    };
  } catch {
    return {
      orgId: defaultDemoOrgId,
      role: defaultDemoRole,
      userId: null,
      firebaseUid: null,
      email: null,
      displayName: null,
      isDemo: true,
      org: null,
    };
  }
}

export async function loadWorkspaceState<T>(
  appPool: DbPool | null,
  orgId: string,
  kind: "broker" | "owner",
  seedFn: () => T,
): Promise<T> {
  const memKey = `${orgId}:${kind}`;
  if (!appPool) {
    if (!memoryFallback.has(memKey)) {
      memoryFallback.set(memKey, seedFn());
    }
    return memoryFallback.get(memKey) as T;
  }

  return withOrg(appPool, orgId, async (client) => {
    const res = await client.query<{ state: T }>(
      "SELECT state FROM app.workspace_state WHERE org_id = $1 AND kind = $2 LIMIT 1",
      [orgId, kind],
    );
    if (res.rows[0]?.state && Object.keys(res.rows[0].state as Record<string, unknown>).length > 0) {
      return res.rows[0].state;
    }
    const seeded = seedFn();
    await client.query(
      `INSERT INTO app.workspace_state (org_id, kind, state, updated_at)
       VALUES ($1, $2, $3::jsonb, now())
       ON CONFLICT (org_id, kind) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
      [orgId, kind, JSON.stringify(seeded)],
    );
    return seeded;
  });
}

export async function saveWorkspaceState<T>(
  appPool: DbPool | null,
  orgId: string,
  kind: "broker" | "owner",
  state: T,
): Promise<void> {
  const memKey = `${orgId}:${kind}`;
  if (!appPool) {
    memoryFallback.set(memKey, state);
    return;
  }
  await withOrg(appPool, orgId, async (client) => {
    await client.query(
      `INSERT INTO app.workspace_state (org_id, kind, state, updated_at)
       VALUES ($1, $2, $3::jsonb, now())
       ON CONFLICT (org_id, kind) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
      [orgId, kind, JSON.stringify(state)],
    );
  });
}
