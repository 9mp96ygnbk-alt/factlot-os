/**
 * Cloud Storage Media Upload & Authenticated/Public Serving Routes.
 * Stores brokerage property photography, agent portraits, and Offering Memorandum PDFs
 * durably in GCS (`factlot-media-us-...`) with per-tenant metadata in `app.media_assets`.
 *
 * Mounted at `/api/v1/media`.
 */
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { withOrg, type DbPool } from "@factlot-platform/db";
import type { AuthContext } from "./auth.ts";
import { guardMutation } from "./rbac-policy.ts";
import { resolveWorkspaceContext } from "./workspace-store.ts";

const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "application/pdf",
]);
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getGcpAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.token;
  }
  const res = await fetch(
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(4000) },
  );
  if (!res.ok) throw new Error(`Metadata token fetch failed (${res.status})`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in || 300) * 1000,
  };
  return cachedToken.token;
}

export interface MediaRouteDeps {
  appPool: DbPool | null;
  mediaBucket?: string;
  firebaseProjectId?: string;
  testBypassAuth?: AuthContext;
  allowDemoWrites?: boolean;
}

export function createMediaRoutes(deps: MediaRouteDeps) {
  const r = new Hono();
  const bucket = deps.mediaBucket ?? process.env.MEDIA_BUCKET ?? "";

  /** Upload a property photo (JPG/PNG/WebP) or Offering Memorandum PDF to GCS. */
  r.post("/upload", async (c) => {
    const ctx = await resolveWorkspaceContext(c.req.raw, deps.appPool, {
      kind: "broker",
      firebaseProjectId: deps.firebaseProjectId,
      testBypassAuth: deps.testBypassAuth,
    });
    const guard = guardMutation(ctx, {
      allowDemoWrites: deps.allowDemoWrites,
      allowedRoles: ["broker", "agent", "assistant", "owner", "pm", "tax_consultant"],
      actionLabel: "upload workspace media",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    if (!bucket) return c.json({ ok: false, error: "MEDIA_BUCKET not configured" }, 503);

    let filename = "upload.bin";
    let contentType = "";
    let bytes: Uint8Array;

    const reqCt = c.req.header("content-type") ?? "";
    if (reqCt.includes("multipart/form-data")) {
      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return c.json({ ok: false, error: "Missing multipart file field 'file'" }, 400);
      }
      filename = file.name || "upload.jpg";
      contentType = (file.type || "").toLowerCase();
      bytes = new Uint8Array(await file.arrayBuffer());
    } else {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      filename = String(body.filename ?? "upload.jpg").trim();
      contentType = String(body.content_type ?? "").trim().toLowerCase();
      const rawB64 = String(body.data_base64 ?? "").replace(/^data:[^;]+;base64,/, "");
      if (!rawB64) return c.json({ ok: false, error: "Missing file or data_base64" }, 400);
      bytes = new Uint8Array(Buffer.from(rawB64, "base64"));
    }

    if (contentType === "image/jpg") contentType = "image/jpeg";
    if (!ALLOWED_TYPES.has(contentType)) {
      return c.json(
        { ok: false, error: `Unsupported content type '${contentType}'. Allowed: JPG, PNG, WebP, PDF.` },
        400,
      );
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) {
      return c.json({ ok: false, error: "File size must be between 1 byte and 10 MB." }, 400);
    }

    const safeName = filename.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120) || "asset";
    const assetId = randomUUID();
    const gcsKey = `orgs/${ctx.orgId}/${assetId}-${safeName}`;

    try {
      const token = await getGcpAccessToken();
      const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(gcsKey)}`;
      const upRes = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": contentType,
        },
        body: Buffer.from(bytes),
      });
      if (!upRes.ok) {
        const errText = await upRes.text();
        return c.json({ ok: false, error: `Cloud Storage upload failed (${upRes.status}): ${errText.slice(0, 200)}` }, 502);
      }

      if (deps.appPool) {
        await withOrg(deps.appPool, ctx.orgId, async (client) => {
          await client.query(
            `INSERT INTO app.media_assets (id, org_id, gcs_key, filename, content_type, size_bytes, is_public, uploaded_by)
             VALUES ($1, $2, $3, $4, $5, $6, true, $7)`,
            [assetId, ctx.orgId, gcsKey, safeName, contentType, bytes.byteLength, ctx.userId],
          );
        });
      }

      return c.json(
        {
          ok: true,
          media: {
            id: assetId,
            url: `/api/v1/media/${assetId}`,
            filename: safeName,
            content_type: contentType,
            size_bytes: bytes.byteLength,
          },
        },
        201,
      );
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : "Upload failed" }, 500);
    }
  });

  /** Stream a public brokerage media asset (property photo or OM PDF) directly from private GCS. */
  r.get("/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ ok: false, error: "Invalid media ID" }, 400);
    if (!bucket || !deps.appPool) return c.json({ ok: false, error: "Media storage unavailable" }, 503);

    const rowRes = await deps.appPool.query<{
      gcs_key: string;
      filename: string;
      content_type: string;
      size_bytes: string;
    }>("SELECT gcs_key, filename, content_type, size_bytes FROM app.get_public_media($1)", [id]);
    const asset = rowRes.rows[0];
    if (!asset) return c.json({ ok: false, error: "Media asset not found" }, 404);

    try {
      const token = await getGcpAccessToken();
      const objUrl = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(asset.gcs_key)}?alt=media`;
      const gcsRes = await fetch(objUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!gcsRes.ok) return c.json({ ok: false, error: "Media object missing in storage" }, 404);
      const buf = await gcsRes.arrayBuffer();
      return new Response(buf, {
        status: 200,
        headers: {
          "content-type": asset.content_type,
          "content-disposition": `inline; filename="${asset.filename.replace(/"/g, "")}"`,
          "cache-control": "public, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : "Media fetch failed" }, 500);
    }
  });

  return r;
}
