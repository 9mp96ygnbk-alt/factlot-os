/**
 * Central 10-Stakeholder RBAC Policy & Read-Only Demo Guard (Red Team D6-A & Section 8).
 *
 * Guarantees:
 *  1. Unauthenticated visitors (`ctx.isDemo === true`) can read showcase views, run stateless
 *     deterministic calculators, and open/verify cryptographic Packet links, but CANNOT mutate
 *     shared demo workspaces or sign executive approvals by typing a name (`403 DEMO_READ_ONLY`).
 *  2. Authenticated users (`ctx.isDemo === false`) are strictly checked against the 10-role
 *     permission matrix (`broker`, `agent`, `assistant`, `owner`, `pm`, `tenant`, `lender`,
 *     `tax_consultant`, `attorney`, `investor`) on EVERY route.
 *  3. Intra-firm data redaction: `agent` and `assistant` never see firm integration secrets or
 *     other agents' commission splits/caps.
 */
import {
  hasPermission,
  canRolePerformPacketAction,
  type Permission,
  type StakeholderRole,
  type PacketType,
} from "@factlot-platform/contracts";
import type { WorkspaceRequestContext } from "./workspace-store.ts";

export interface GuardCheckResult {
  ok: boolean;
  status?: 401 | 403;
  body?: { ok: false; code: string; error: string };
}

/**
 * Blocks unauthenticated mutations on the public demo unless `allowDemoWrites` is explicitly
 * enabled in isolated unit-test harnesses.
 */
export function guardMutation(
  ctx: WorkspaceRequestContext,
  opts: {
    allowDemoWrites?: boolean;
    requiredPermission?: Permission;
    allowedRoles?: readonly StakeholderRole[];
    actionLabel?: string;
  } = {},
): GuardCheckResult {
  if (ctx.forbiddenRequestedOrgId) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "FORBIDDEN_ORG_MEMBERSHIP",
        error: `Forbidden: authenticated user is not an active member of requested X-FactLot-Org-Id "${ctx.forbiddenRequestedOrgId}".`,
      },
    };
  }

  if (ctx.isDemo && !opts.allowDemoWrites) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "DEMO_READ_ONLY",
        error:
          "Live demo is read-only so verified records stay intact. Sign in or create a free workspace to save changes, seal packets, or sign approvals.",
      },
    };
  }

  if (opts.allowedRoles && !opts.allowedRoles.includes(ctx.role)) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "ROLE_FORBIDDEN",
        error: `Forbidden: role "${ctx.role}" cannot ${opts.actionLabel ?? "perform this action"}.`,
      },
    };
  }

  if (opts.requiredPermission && !hasPermission(ctx.role, opts.requiredPermission)) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "PERMISSION_DENIED",
        error: `Forbidden: role "${ctx.role}" lacks required permission "${opts.requiredPermission}"${opts.actionLabel ? ` (${opts.actionLabel})` : ""}.`,
      },
    };
  }

  return { ok: true };
}

/**
 * Guards workspace READ routes so outside parties (`lender`, `attorney`, `investor`,
 * `tax_consultant`, `tenant`) can never inspect raw Owner or Brokerage workspaces when signed in.
 * Unauthenticated demo showcase reads remain accessible for public evaluation.
 */
export function guardWorkspaceRead(
  ctx: WorkspaceRequestContext,
  opts: {
    requiredPermission?: Permission;
    allowedRoles?: readonly StakeholderRole[];
    surfaceLabel: string;
  },
): GuardCheckResult {
  if (ctx.forbiddenRequestedOrgId) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "FORBIDDEN_ORG_MEMBERSHIP",
        error: `Forbidden: authenticated user is not an active member of requested X-FactLot-Org-Id "${ctx.forbiddenRequestedOrgId}".`,
      },
    };
  }

  if (ctx.isDemo) return { ok: true };

  if (opts.allowedRoles && !opts.allowedRoles.includes(ctx.role)) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "WORKSPACE_ISOLATED",
        error: `Forbidden: role "${ctx.role}" does not have direct access to ${opts.surfaceLabel}. Use your Packet Inbox for shared facts.`,
      },
    };
  }

  if (opts.requiredPermission && !hasPermission(ctx.role, opts.requiredPermission)) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "WORKSPACE_ISOLATED",
        error: `Forbidden: role "${ctx.role}" lacks "${opts.requiredPermission}" to view ${opts.surfaceLabel}.`,
      },
    };
  }

  return { ok: true };
}

/**
 * Guards Packet lifecycle actions (`draft`, `seal`, `send`, `approve`) per packet type and role.
 */
export function guardPacketAction(
  ctx: WorkspaceRequestContext,
  packetType: PacketType,
  action: "draft" | "seal" | "send" | "approve",
  opts: { allowDemoWrites?: boolean } = {},
): GuardCheckResult {
  if (ctx.forbiddenRequestedOrgId) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "FORBIDDEN_ORG_MEMBERSHIP",
        error: `Forbidden: authenticated user is not an active member of requested X-FactLot-Org-Id "${ctx.forbiddenRequestedOrgId}".`,
      },
    };
  }

  if (ctx.isDemo && !opts.allowDemoWrites) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "DEMO_READ_ONLY",
        error:
          "Live demo is read-only. Sign in or create a free workspace to draft, seal, or send FactLot Packets.",
      },
    };
  }

  if (!canRolePerformPacketAction(ctx.role, packetType, action)) {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        code: "PACKET_ROLE_FORBIDDEN",
        error: `Forbidden: role "${ctx.role}" cannot ${action} a "${packetType}" packet.`,
      },
    };
  }

  return { ok: true };
}

/**
 * Redacts intra-firm sensitive fields on brokerage workspace payloads for non-managing-broker roles:
 *  - `agent` sees their own split/cap (matched by email) and `null` for other agents' splits/caps.
 *  - `assistant` sees `null` for all agents' splits/caps anddeal fee amounts.
 */
export function redactBrokerWorkspaceForRole<
  T extends {
    agents?: Array<Record<string, unknown>>;
    deals?: Array<Record<string, unknown>>;
    listings?: Array<Record<string, unknown>>;
    incoming_mandates?: Array<Record<string, unknown>>;
  },
>(payload: T, ctx: WorkspaceRequestContext): T {
  if (ctx.isDemo || ctx.role === "broker") return payload;

  const callerEmail = (ctx.email ?? "").trim().toLowerCase();
  const canSeeFees = hasPermission(ctx.role, "crm.deals.fees_view");
  const canManageCommissions = hasPermission(ctx.role, "crm.commissions.manage");

  const agents = Array.isArray(payload.agents)
    ? payload.agents.map((ag) => {
        const isSelf = callerEmail && String(ag.email ?? "").trim().toLowerCase() === callerEmail;
        if (canManageCommissions || (ctx.role === "agent" && isSelf)) return ag;
        return {
          ...ag,
          split_pct: null,
          annual_cap_dollars: null,
          ytd_house_dollars: null,
          splits_redacted: true,
        };
      })
    : payload.agents;

  const deals =
    !canSeeFees && Array.isArray(payload.deals)
      ? payload.deals.map((d) => {
          const rep =
            d.representation_agreement && typeof d.representation_agreement === "object"
              ? { ...(d.representation_agreement as Record<string, unknown>), commission_pct: undefined }
              : d.representation_agreement;
          return {
            ...d,
            fee: null,
            fee_redacted: true,
            commission_schedule: null,
            ...(rep !== undefined ? { representation_agreement: rep } : {}),
          };
        })
      : payload.deals;

  const listings =
    !canSeeFees && Array.isArray(payload.listings)
      ? payload.listings.map((l) => {
          if (!l.listing_agreement || typeof l.listing_agreement !== "object") return l;
          const la = { ...(l.listing_agreement as Record<string, unknown>) };
          delete la.commission_pct;
          delete la.cooperating_pct;
          delete la.override_reason;
          return { ...l, listing_agreement: la };
        })
      : payload.listings;

  const incomingMandates =
    !canSeeFees && Array.isArray(payload.incoming_mandates)
      ? payload.incoming_mandates.map((m) => ({
          ...m,
          fee: null,
          fee_cents: null,
          fee_redacted: true,
        }))
      : payload.incoming_mandates;

  return {
    ...payload,
    ...(agents !== undefined ? { agents } : {}),
    ...(deals !== undefined ? { deals } : {}),
    ...(listings !== undefined ? { listings } : {}),
    ...(incomingMandates !== undefined ? { incoming_mandates: incomingMandates } : {}),
  };
}
