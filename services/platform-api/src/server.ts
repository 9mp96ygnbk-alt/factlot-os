/**
 * FactLot Unified Multi-Tenant Platform API & Custom-Domain Brokerage Site Engine.
 *
 * Dual-pool physical isolation:
 *  - `PLATFORM_APP_DB_URL`  -> role `platform_app_rw` (FORCE ROW LEVEL SECURITY on org_id)
 *  - `PLATFORM_SITE_DB_URL` -> role `platform_site_ro` (public_site views + submit_lead ONLY)
 */
import { Hono } from "hono";
import { cors } from "hono/cors";
import { serve } from "@hono/node-server";
import { createPool, type DbPool } from "@factlot-platform/db";
import { resolveAuthFromRequest, type AuthContext } from "./auth.ts";
import { createPublicSiteRoutes, type PublicOrg, type PublicListing } from "./public-site.ts";
import { createAuthRoutes } from "./routes-auth.ts";
import { createMediaRoutes } from "./routes-media.ts";
import { createBrokerRoutes } from "./routes-broker.ts";
import { createOwnerRoutes } from "./routes-owner.ts";
import { createStakeholderRoutes } from "./routes-stakeholders.ts";
import { createFlowRoutes } from "./routes-flows.ts";
import { createGrowthRoutes } from "./routes-growth.ts";
import { createPacketRoutes } from "./routes-packets.ts";

export interface PlatformServerOpts {
  appPool?: DbPool | null;
  sitePool?: DbPool | null;
  firebaseProjectId?: string;
  custodyServiceUrl?: string;
  testBypassAuth?: AuthContext;
  allowDemoWrites?: boolean;
  mockSiteOrg?: PublicOrg;
  mockSiteListings?: PublicListing[];
}

export function createPlatformApp(opts: PlatformServerOpts = {}) {
  const app = new Hono();
  const appPool =
    opts.appPool !== undefined
      ? opts.appPool
      : process.env.PLATFORM_APP_DB_URL
        ? createPool(process.env.PLATFORM_APP_DB_URL, 10)
        : null;
  const sitePool =
    opts.sitePool !== undefined
      ? opts.sitePool
      : process.env.PLATFORM_SITE_DB_URL
        ? createPool(process.env.PLATFORM_SITE_DB_URL, 6)
        : null;

  app.use(
    "/api/*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "X-FactLot-Org-Id", "X-FactLot-Api-Key"],
    }),
  );

  app.onError((err, c) => {
    console.error(JSON.stringify({ msg: "unhandled_platform_error", error: err.message }));
    return c.json({ ok: false, error: "Request could not be processed. Please verify input parameters." }, 500);
  });

  const getAuth = (c: { req: { raw: Request } }) =>
    resolveAuthFromRequest(c.req.raw, appPool, {
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
    });

  app.get("/health", async (c) => {
    let appDbOk = false;
    let siteDbOk = false;
    if (appPool) {
      try {
        await appPool.query("SELECT 1");
        appDbOk = true;
      } catch {
        appDbOk = false;
      }
    }
    if (sitePool) {
      try {
        await sitePool.query("SELECT 1");
        siteDbOk = true;
      } catch {
        siteDbOk = false;
      }
    }
    return c.json({
      ok: true,
      service: "factlot-platform-api",
      app_db_connected: appDbOk,
      site_db_connected: siteDbOk,
    });
  });
  app.get("/healthz", (c) => c.redirect("/health", 307));

  const allowDemoWrites = Boolean(opts.allowDemoWrites);

  app.route(
    "/api/v1/auth",
    createAuthRoutes({
      appPool,
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
      allowDemoWrites,
    }),
  );
  app.route(
    "/api/v1/media",
    createMediaRoutes({
      appPool,
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
      allowDemoWrites,
    }),
  );
  app.route(
    "/api/v1/broker",
    createBrokerRoutes({
      appPool,
      sitePool,
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
      allowDemoWrites,
      getAuth,
    }),
  );
  app.route(
    "/api/v1/owner",
    createOwnerRoutes({
      appPool,
      custodyServiceUrl: opts.custodyServiceUrl,
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
      allowDemoWrites,
      getAuth,
    }),
  );
  app.route(
    "/api/v1/stakeholders",
    createStakeholderRoutes({
      appPool,
      sitePool,
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
      allowDemoWrites,
    }),
  );
  app.route(
    "/api/v1/flows",
    createFlowRoutes({
      appPool,
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
      allowDemoWrites,
    }),
  );
  app.route(
    "/api/v1/growth",
    createGrowthRoutes({
      appPool,
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
      allowDemoWrites,
    }),
  );
  const packetRoutes = createPacketRoutes({
    appPool,
    firebaseProjectId: opts.firebaseProjectId,
    testBypassAuth: opts.testBypassAuth,
    allowDemoWrites,
  });
  app.route("/api/v1/packets", packetRoutes);

  // Fetch-agent & browser SSR / JSON short-links (`/p/:token`)
  app.get("/p/:token", (c) => {
    const token = c.req.param("token");
    const u = new URL(c.req.url);
    u.pathname = `/ssr/${encodeURIComponent(token)}`;
    const forwarded = new Request(u.toString(), c.req.raw);
    return packetRoutes.fetch(forwarded);
  });

  // Explicit JSON 404 for unknown `/api/*` routes (Finding #10)
  app.all("/api/*", (c) =>
    c.json({ ok: false, code: "NOT_FOUND", error: `API endpoint not found: ${c.req.method} ${new URL(c.req.url).pathname}` }, 404),
  );

  // Custom-domain SSR brokerage websites (explicit `/site` prefix OR Host-header root dispatch)
  const siteRoutes = createPublicSiteRoutes({
    sitePool,
    mockOrg: opts.mockSiteOrg,
    mockListings: opts.mockSiteListings,
    allowDemoWrites,
  });
  app.route("/site", siteRoutes);
  app.route("/", siteRoutes);

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? "8080");
  const app = createPlatformApp();
  serve({ fetch: app.fetch, port }, () => {
    console.log(JSON.stringify({ msg: "factlot-platform-api listening", port }));
  });
}
