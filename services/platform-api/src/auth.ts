/**
 * Firebase Auth RS256 JWT Verification + Org/Role Context Resolution.
 * Verifies Google Identity Platform / Firebase ID tokens against Google's JWK set.
 */
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { StakeholderRole } from "@factlot-platform/contracts";
import { STAKEHOLDER_ROLES } from "@factlot-platform/contracts";
import type { DbPool } from "@factlot-platform/db";

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"),
);

export interface AuthContext {
  firebaseUid: string;
  userId: string;
  email: string;
  emailVerified?: boolean;
  orgId: string;
  role: StakeholderRole;
}

export async function verifyFirebaseToken(
  token: string,
  firebaseProjectId: string,
): Promise<{ uid: string; email: string; emailVerified: boolean; orgId?: string; role?: StakeholderRole }> {
  const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
    issuer: `https://securetoken.google.com/${firebaseProjectId}`,
    audience: firebaseProjectId,
    algorithms: ["RS256"],
  });
  const uid = typeof payload.sub === "string" ? payload.sub : "";
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  if (!uid || !email) throw new Error("Firebase token missing sub or email");
  const emailVerified = payload.email_verified === true;
  const rawRole = typeof payload.role === "string" ? payload.role : undefined;
  const role = rawRole && (STAKEHOLDER_ROLES as readonly string[]).includes(rawRole)
    ? (rawRole as StakeholderRole)
    : undefined;
  const orgId = typeof payload.org_id === "string" ? payload.org_id : undefined;
  return { uid, email, emailVerified, orgId, role };
}

/**
 * Resolves Firebase user + active org membership against PostgreSQL.
 * Note: app.users is global (no RLS); membership check uses requested orgId via SET LOCAL.
 */
export async function resolveAuthFromRequest(
  req: Request,
  pool: DbPool | null,
  opts: { firebaseProjectId?: string; testBypassAuth?: AuthContext },
): Promise<AuthContext | null> {
  if (opts.testBypassAuth) return opts.testBypassAuth;
  const header = req.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  const projectId = opts.firebaseProjectId ?? process.env.FIREBASE_PROJECT_ID ?? process.env.GCP_PROJECT_ID ?? "";
  if (!token || !projectId) return null;

  const claims = await verifyFirebaseToken(token, projectId);
  const requestedOrg = req.headers.get("x-factlot-org-id") ?? claims.orgId ?? "";
  if (!pool) {
    if (!requestedOrg || !claims.role) return null;
    return {
      firebaseUid: claims.uid,
      userId: claims.uid,
      email: claims.email,
      emailVerified: claims.emailVerified,
      orgId: requestedOrg,
      role: claims.role,
    };
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const uRes = await client.query<{ id: string }>(
      "SELECT id FROM app.users WHERE firebase_uid = $1 AND active = true LIMIT 1",
      [claims.uid],
    );
    const userId = uRes.rows[0]?.id;
    if (!userId || !requestedOrg) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query("SELECT set_config('app.org_id', $1, true)", [requestedOrg]);
    const mRes = await client.query<{ role: StakeholderRole }>(
      "SELECT role FROM app.org_memberships WHERE org_id = $1 AND user_id = $2 AND active = true LIMIT 1",
      [requestedOrg, userId],
    );
    await client.query("COMMIT");
    const role = mRes.rows[0]?.role;
    if (!role) return null;
    return { firebaseUid: claims.uid, userId, email: claims.email, emailVerified: claims.emailVerified, orgId: requestedOrg, role };
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    return null;
  } finally {
    client.release();
  }
}
