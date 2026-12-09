/**
 * Sealed FactLot Packet Engine (`/api/v1/packets`).
 *
 * Implements the unified FactLot Packet system across all 10 CRE stakeholder roles:
 *  - Canonical `@factlot/tools` `fact_package` v1 (RFC 8785 JCS + RFC 6962 Merkle tree + WebCrypto Ed25519)
 *  - Signed Packet Envelope (`purpose_code`, `purpose_text`, honest 6-badge provenance labels,
 *    input-provenance calculation warnings, `@factlot/calc` traces, attestation, and `v(n-1) -> v(n)` diff)
 *  - 10-role `PACKET_ROLE_MATRIX` enforcement (`draft`, `seal`, `approve`, `send`)
 *  - Texas non-disclosure honesty (sale/asking prices in TX can never be labeled `public_record`),
 *    verbatim 22 TAC §535.17(c) TREC BPO/CMA disclaimer on `listing_pitch`, and cross-purpose conflict checks
 *  - Zero-account recipient endpoints (`/open/:token`) with SHA-256 hashed tokens, mandatory NDA gate
 *    before revealing confidential Offering Packet facts, 6-digit email verification code flow,
 *    strict bidder isolation, per-fact Q&A/disputes, version-pinned confirmations/reliance/LOIs,
 *    and 3 genuinely sealed read-only demo showcase packets.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { webcrypto } from "node:crypto";
import { Hono } from "hono";
import {
  PACKET_TYPES,
  STAKEHOLDER_ROLES,
  canRolePerformPacketAction,
  type PacketType,
  type StakeholderRole,
} from "@factlot-platform/contracts";
import { withOrg, type DbPool } from "@factlot-platform/db";
import {
  STATUTORY_NOTICES,
  TREC_BPO_CMA_STATEMENT,
  evaluateCopyGuard,
} from "@factlot-platform/guardrails";
import {
  camReconciliation,
  compareProposals,
  directCap,
  netEffectiveRent,
  txUnequalAppraisal,
  walt,
} from "@factlot/calc";
import {
  canonicalJson,
  createFactPackage,
  signFactPackage,
  verifyFactPackage,
} from "@factlot/tools";
import type { AuthContext } from "./auth.ts";
import { guardMutation, guardPacketAction, guardWorkspaceRead } from "./rbac-policy.ts";
import {
  DEMO_BROKER_ORG_ID,
  DEMO_OWNER_ORG_ID,
  DEMO_TAX_ORG_ID,
  loadWorkspaceState,
  resolveWorkspaceContext,
  saveWorkspaceState,
  type WorkspaceRequestContext,
} from "./workspace-store.ts";
import { verifyPacketParcelIntegrity } from "./parcel-registry.ts";

export type HonestLabel =
  | "public_record"
  | "checked_by_person"
  | "calculated"
  | "extracted"
  | "reported"
  | "inferred";

export const HONEST_LABEL_DISPLAY: Record<HonestLabel, string> = {
  public_record: "Public record",
  checked_by_person: "Checked by a person",
  calculated: "Calculated",
  extracted: "Extracted",
  reported: "Reported",
  inferred: "Inferred",
};

const HONEST_TO_SCHEMA_METHOD: Record<
  HonestLabel,
  "public_record" | "human_verified" | "computed" | "extracted" | "reported" | "inferred"
> = {
  public_record: "public_record",
  checked_by_person: "human_verified",
  calculated: "computed",
  extracted: "extracted",
  reported: "reported",
  inferred: "inferred",
};

/** Appendix B Standard Packet Purpose Statements. */
export const PACKET_PURPOSE_TEMPLATES: Record<PacketType, string> = {
  listing_pitch: `Broker listing pitch and Comparative Market Analysis / Broker Price Opinion prepared for owner review. ${TREC_BPO_CMA_STATEMENT}`,
  tenant_comparison:
    "Side-by-side commercial lease proposal comparison prepared for tenant space selection and negotiation. Deterministic discounted cash-flow arithmetic only; not legal or accounting advice.",
  owner_review_portfolio:
    "Periodic portfolio operations, occupancy, and lease rollover review prepared for property ownership.",
  owner_review_tax: `Texas property tax appraisal review and unequal-appraisal benchmark prepared for owner protest authorization. ${STATUTORY_NOTICES.texasTaxProtest}`,
  offering_package:
    "Confidential commercial real estate Offering Packet prepared for prospective purchaser / tenant underwriting subject to executed non-disclosure terms. Figures carry their stated provenance labels; verify independently before relying.",
  estoppel:
    "Tenant lease estoppel certificate packet scoped to one tenant lease (zero co-tenant rent figures included), prepared for tenant certification of lease documents, dates, options, rent, CAM status, security deposit, offsets, and default status as of the stated date.",
  rent_roll:
    "Property-wide rent roll packet stating leased suites, rentable areas, base rents, lease dates, and provenance labels as of the stated date.",
  rent_statement:
    "Tenant rent and ledger statement prepared by property management for the stated billing period.",
  cam_reconciliation:
    "Annual Common Area Maintenance (CAM) and operating-expense recovery reconciliation with deterministic calculation trace for tenant review.",
  tax_evidence: `Texas Appraisal Review Board (ARB) hearing evidence packet containing public-record roll facts and Tex. Tax Code §41.43(b)(3) / §42.26(a)(3) unequal-appraisal arithmetic. ${STATUTORY_NOTICES.texasTaxProtest}`,
};

export const ENVELOPE_SIGNING_PREFIX = "factlot.packet_envelope.v1:";

export interface PacketFactInput {
  label: string;
  predicate?: string;
  subject?: string;
  value: string | number | boolean | null | Record<string, unknown> | unknown[];
  unit?: string;
  as_of?: string;
  honest_label: HonestLabel;
  source_citation: string;
  document_id?: string;
  document_sha256?: string;
  page?: number;
  section?: string;
  quote?: string;
  verified_by?: string;
  formula?: string;
  input_labels?: HonestLabel[];
}

export interface NormalizedFactLabelRow {
  fact_index: number;
  label: string;
  predicate: string;
  subject: string;
  value: unknown;
  unit: string | null;
  as_of: string;
  honest_label: HonestLabel;
  badge_text: string;
  source_citation: string;
  document_id: string;
  formula: string | null;
  verified_by: string | null;
  input_labels: HonestLabel[];
  input_warning: string | null;
}

export interface PacketChangeSummary {
  from_version: number;
  to_version: number;
  summary_text: string;
  changed: Array<{
    fact_index: number;
    label: string;
    previous_value: unknown;
    current_value: unknown;
    previous_honest_label: HonestLabel;
    current_honest_label: HonestLabel;
  }>;
  added: Array<{ fact_index: number; label: string; current_value: unknown }>;
  removed: Array<{ label: string; previous_value: unknown }>;
}

export interface PacketConflictWarning {
  code: "CROSS_PURPOSE_VALUE_DIVERGENCE";
  other_packet_id: string;
  other_packet_type: PacketType;
  other_version: number;
  other_value_dollars: number;
  this_value_dollars: number;
  divergence_pct: number;
  message: string;
}

interface SealedVersionRecord {
  id: string;
  packet_id: string;
  org_id: string;
  version: number;
  purpose_code: PacketType;
  purpose_text: string;
  as_of_date: string;
  note: string;
  attestation: string;
  facts_json: Record<string, unknown>[];
  fact_labels_json: NormalizedFactLabelRow[];
  calc_receipts_json: Record<string, unknown>[];
  label_summary_json: Record<HonestLabel, number>;
  conflicts_json: PacketConflictWarning[];
  change_summary_json: PacketChangeSummary | null;
  fact_package_json: Record<string, unknown>;
  merkle_root: string;
  package_digest: string;
  envelope_json: Record<string, unknown>;
  envelope_digest: string;
  signature_json: {
    key_id: string;
    public_key: string;
    signer_scope?: "sender_organization" | "platform_root";
    signer_org_id?: string;
    signer_org_name?: string;
    package_signature: Record<string, unknown>;
    envelope_signature: {
      algorithm: "Ed25519";
      key_id: string;
      public_key: string;
      signing_prefix: string;
      value: string;
    };
  };
  sealed_by_user_id: string | null;
  sealed_by_name: string;
  sealed_by_role: StakeholderRole;
  sealed_at: string;
}

interface PacketRecord {
  id: string;
  org_id: string;
  org_name: string;
  packet_type: PacketType;
  title: string;
  subject_id: string;
  parcel_record_id: string | null;
  property_id: string | null;
  listing_id: string | null;
  deal_id: string | null;
  lease_id: string | null;
  status: string;
  current_version: number;
  approved_version: number;
  draft_payload_json: Record<string, unknown> | null;
  forwarding_allowed: boolean;
  requires_approval: boolean;
  approved_by_user_id: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  recall_reason: string | null;
  recalled_by_name: string | null;
  recalled_at: string | null;
  created_by_user_id: string | null;
  created_by_name: string;
  created_by_role: StakeholderRole;
  archived_at: string | null;
  retention_until: string | null;
  created_at: string;
  updated_at: string;
}

interface PacketRecipientRecord {
  id: string;
  packet_id: string;
  org_id: string;
  recipient_org_id: string | null;
  recipient_name: string;
  recipient_email: string;
  recipient_role: StakeholderRole;
  recipient_firm: string | null;
  token_hash: string;
  email_otp_hash: string | null;
  email_otp_expires_at: string | null;
  email_otp_attempts?: number;
  email_verified_at: string | null;
  expires_at: string;
  nda_required: boolean;
  nda_accepted_at: string | null;
  nda_signer_name: string | null;
  forwarded_from_recipient_id: string | null;
  status: string;
  sent_version: number;
  last_version_seen: number | null;
  confirmed_version: number | null;
  relied_version: number | null;
  response_json: Record<string, unknown> | null;
  claimed_at: string | null;
  created_at: string;
  updated_at: string;
  is_demo_showcase?: boolean;
}

interface PacketEventRecord {
  id: string;
  packet_id: string;
  org_id: string;
  recipient_id: string | null;
  version: number | null;
  event_kind: string;
  actor_name: string;
  actor_email: string | null;
  actor_role: string | null;
  fact_index: number | null;
  detail_json: Record<string, unknown>;
  billable: boolean;
  created_at: string;
}

// ============================================================================
// DETERMINISTIC ED25519 SIGNING KEYPAIR (WebCrypto PKCS#8 DER from 32-byte seed)
// ============================================================================

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const EPHEMERAL_DEV_SIGNING_SEED = randomBytes(32);
const EPHEMERAL_SESSION_PROOF_SECRET = randomBytes(32);

interface PacketSignerHandle {
  keyId: string;
  orgId: string | null;
  publicKeyB64Url: string;
  privateKey: webcrypto.CryptoKey;
}

let activePacketKeystorePool: DbPool | null = null;
const cachedSignersByScope = new Map<string, Promise<PacketSignerHandle>>();

async function getRootSigningSeedBytes(): Promise<Buffer> {
  const configuredHex = (process.env.PACKET_SIGNING_KEY_HEX ?? "").trim();
  let resolvedHex = /^[0-9a-fA-F]{64}$/.test(configuredHex) ? configuredHex : "";
  if (!resolvedHex && activePacketKeystorePool) {
    const candidateHex = randomBytes(32).toString("hex");
    const ks = await activePacketKeystorePool.query<{ seed: string }>(
      "SELECT app.get_or_init_packet_signing_seed($1) AS seed",
      [candidateHex],
    );
    const dbHex = (ks.rows[0]?.seed ?? "").trim();
    if (/^[0-9a-fA-F]{64}$/.test(dbHex)) {
      resolvedHex = dbHex;
    }
  }
  if (!resolvedHex && process.env.NODE_ENV === "production") {
    throw new Error("PACKET_SIGNING_KEY_HEX (64 hex chars) or Cloud SQL keystore must be configured in production.");
  }
  return resolvedHex ? Buffer.from(resolvedHex, "hex") : EPHEMERAL_DEV_SIGNING_SEED;
}

/**
 * Resolves a dedicated per-organization sender Ed25519 signing keypair when `orgId` is supplied,
 * or the platform root verification keypair when `orgId` is omitted.
 */
async function getPacketSigner(orgId?: string | null): Promise<PacketSignerHandle> {
  const cleanOrgId = typeof orgId === "string" && /^[0-9a-f-]{36}$/i.test(orgId.trim())
    ? orgId.trim().toLowerCase()
    : null;
  const cacheKey = cleanOrgId ? `org:${cleanOrgId}` : "root";
  let pending = cachedSignersByScope.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      let seedBytes: Buffer;
      if (cleanOrgId) {
        let orgDbHex = "";
        if (activePacketKeystorePool) {
          try {
            const candidateHex = randomBytes(32).toString("hex");
            const ks = await activePacketKeystorePool.query<{ seed: string }>(
              "SELECT app.get_or_init_packet_org_signing_seed($1::uuid, $2::text) AS seed",
              [cleanOrgId, candidateHex],
            );
            const dbHex = (ks.rows[0]?.seed ?? "").trim();
            if (/^[0-9a-fA-F]{64}$/.test(dbHex)) {
              orgDbHex = dbHex;
            }
          } catch {
            // Graceful fallback during rolling deploy before migration 0016 executes
          }
        }
        if (orgDbHex) {
          seedBytes = Buffer.from(orgDbHex, "hex");
        } else {
          const rootSeed = await getRootSigningSeedBytes();
          seedBytes = createHmac("sha256", rootSeed).update(`factlot.sender_org_ed25519.v1:${cleanOrgId}`).digest();
        }
      } else {
        seedBytes = await getRootSigningSeedBytes();
      }

      const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seedBytes]);
      const privateKey = await globalThis.crypto.subtle.importKey(
        "pkcs8",
        pkcs8,
        { name: "Ed25519" },
        true,
        ["sign"],
      );
      const jwk = await globalThis.crypto.subtle.exportKey("jwk", privateKey);
      if (!jwk.x) throw new Error("Failed to export Ed25519 JWK public key");
      const keyFingerprint = createHash("sha256").update(jwk.x).digest("hex").slice(0, 16);
      const orgShort = cleanOrgId ? cleanOrgId.replace(/-/g, "").slice(-8) : "";
      return {
        keyId: cleanOrgId ? `fl_sender_${orgShort}_${keyFingerprint.slice(0, 12)}` : `fl_seal_${keyFingerprint}`,
        orgId: cleanOrgId,
        publicKeyB64Url: jwk.x,
        privateKey,
      };
    })().catch((err) => {
      cachedSignersByScope.delete(cacheKey);
      throw err;
    });
    cachedSignersByScope.set(cacheKey, pending);
  }
  return pending;
}

/** Ensures a newly onboarded organization has its dedicated Ed25519 sender seal identity minted & returns public metadata. */
export async function ensureOrgPacketSealIdentity(
  orgId: string,
  appPool?: DbPool | null,
): Promise<{ key_id: string; public_key: string }> {
  if (appPool && !activePacketKeystorePool) {
    activePacketKeystorePool = appPool;
  }
  const signer = await getPacketSigner(orgId);
  return { key_id: signer.keyId, public_key: signer.publicKeyB64Url };
}

async function mintViewerSessionProof(tokenHash: string): Promise<string> {
  const secret = await getRootSigningSeedBytes().catch(() => EPHEMERAL_SESSION_PROOF_SECRET);
  return createHmac("sha256", secret).update(`factlot.viewer_otp_session.v1:${tokenHash}`).digest("hex");
}

function viewerCookieName(tokenHash: string): string {
  return `fl_pkt_v_${tokenHash.slice(0, 16)}`;
}

async function hasValidViewerSessionProof(req: Request, tokenHash: string): Promise<boolean> {
  const expected = await mintViewerSessionProof(tokenHash);
  const headerProof = (req.headers.get("x-factlot-recipient-proof") ?? "").trim();
  const cookieHeader = req.headers.get("cookie") ?? "";
  const cName = viewerCookieName(tokenHash);
  let cookieProof = "";
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === cName) {
      cookieProof = part.slice(eq + 1).trim();
      break;
    }
  }
  const candidate = headerProof || cookieProof;
  if (!/^[0-9a-f]{64}$/i.test(candidate)) return false;
  const a = Buffer.from(candidate.toLowerCase(), "hex");
  const b = Buffer.from(expected.toLowerCase(), "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function mintRecordId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function toBase64url(b: Uint8Array): string {
  return Buffer.from(b).toString("base64url");
}

function fromBase64url(s: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(s) || s.replace(/=+$/, "").length % 4 === 1) return undefined;
  return new Uint8Array(Buffer.from(s.replace(/=+$/, ""), "base64url"));
}

function ctxOrgName(ctx: WorkspaceRequestContext): string {
  if (ctx.org?.name) return ctx.org.name;
  if (ctx.orgId === DEMO_OWNER_ORG_ID) return "Gulf Coast Industrial Holdings LLC";
  if (ctx.orgId === DEMO_TAX_ORG_ID) return "Bayou Property Tax Advisors LLC";
  return "Bayou Commercial Partners";
}

function ctxActorName(ctx: WorkspaceRequestContext, fallback = "Authorized Signer"): string {
  if (ctx.displayName?.trim()) return ctx.displayName.trim();
  if (ctx.email?.trim()) return ctx.email.split("@")[0] || fallback;
  return ctxOrgName(ctx) || fallback;
}

function maskEmail(email: string): string {
  const clean = String(email || "").trim();
  const at = clean.indexOf("@");
  if (at <= 0) return "***";
  return `${clean[0]}***${clean.slice(at)}`;
}

async function signEnvelopeDigest(envelopeDigest: string, orgId?: string | null): Promise<{
  algorithm: "Ed25519";
  key_id: string;
  public_key: string;
  signing_prefix: string;
  value: string;
}> {
  const signer = await getPacketSigner(orgId);
  const sigBytes = new Uint8Array(
    await globalThis.crypto.subtle.sign(
      { name: "Ed25519" },
      signer.privateKey,
      new TextEncoder().encode(`${ENVELOPE_SIGNING_PREFIX}${envelopeDigest}`),
    ),
  );
  return {
    algorithm: "Ed25519",
    key_id: signer.keyId,
    public_key: signer.publicKeyB64Url,
    signing_prefix: ENVELOPE_SIGNING_PREFIX,
    value: toBase64url(sigBytes),
  };
}

async function verifyEnvelopeSignature(
  envelopeDigest: string,
  sig: Record<string, unknown> | null | undefined,
  expectedPublicKey?: string,
): Promise<{ valid: boolean; reason: string }> {
  if (!sig || sig.algorithm !== "Ed25519" || typeof sig.public_key !== "string" || typeof sig.value !== "string") {
    return { valid: false, reason: "Missing or malformed Ed25519 envelope_signature" };
  }
  if (expectedPublicKey && sig.public_key !== expectedPublicKey) {
    return { valid: false, reason: "Envelope signature public_key does not match expected public_key" };
  }
  const pubBytes = fromBase64url(sig.public_key);
  const sigBytes = fromBase64url(sig.value);
  if (!pubBytes || pubBytes.length !== 32 || !sigBytes || sigBytes.length !== 64) {
    return { valid: false, reason: "Invalid base64url key or signature length" };
  }
  try {
    const pubKey = await globalThis.crypto.subtle.importKey(
      "raw",
      pubBytes as BufferSource,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const ok = await globalThis.crypto.subtle.verify(
      { name: "Ed25519" },
      pubKey,
      sigBytes as BufferSource,
      new TextEncoder().encode(`${ENVELOPE_SIGNING_PREFIX}${envelopeDigest}`),
    );
    return ok
      ? { valid: true, reason: "Ed25519 envelope signature verified" }
      : { valid: false, reason: "Ed25519 envelope signature mismatch (envelope tampered)" };
  } catch {
    return { valid: false, reason: "Ed25519 verification failed" };
  }
}

// ============================================================================
// FACT NORMALIZATION, TEXAS NON-DISCLOSURE HONESTY & VERSION DIFFING
// ============================================================================

const SALE_PRICE_LABEL_RE =
  /\b(?:sale[_\s-]?price|purchase[_\s-]?price|contract[_\s-]?price|asking[_\s-]?price|closing[_\s-]?price|sold[_\s-]?price|bpo[_\s-]?price|estimated[_\s-]?sale[_\s-]?price|comparable[_\s-]?sale|sale[_\s-]?comp|transaction[_\s-]?price|acquisition[_\s-]?price|disposition[_\s-]?price|consideration)\b|price\s*\/\s*sf/i;

function normalizeSubjectUrn(rawSubject: string | undefined, fallbackId: string): string {
  const candidate = String(rawSubject || fallbackId || "").trim();
  if (/^fl:[a-z0-9_]+:[^\s:]+(?::[^\s]+)?$/i.test(candidate)) return candidate;
  const slug =
    (candidate || "record")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "record";
  return `fl:parcel:${slug}`;
}

function normalizePredicate(rawPredicate: string | undefined, label: string, index: number): string {
  const p = String(rawPredicate ?? "").trim().toLowerCase();
  if (/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(p) && p.startsWith("packet.")) {
    return p;
  }
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^([0-9])/, "f_$1")
    .slice(0, 48);
  return `packet.${slug || `fact_${index + 1}`}`;
}

function buildInputWarning(honestLabel: HonestLabel, inputLabels: HonestLabel[]): string | null {
  if (honestLabel !== "calculated" || inputLabels.length === 0) return null;
  const unique = [...new Set(inputLabels)];
  const nonPublic = unique.filter((l) => l === "reported" || l === "inferred" || l === "extracted");
  if (nonPublic.length === 0) return null;
  const names = nonPublic.map((l) => HONEST_LABEL_DISPLAY[l]).join(" / ");
  return `Formula verified; calculated from ${names} inputs`;
}

function normalizeAndValidatePacketFacts(opts: {
  rawFacts: unknown;
  subjectId: string;
  asOfDate: string;
  sealedAtIso: string;
  sealerName: string;
  isTexasSubject: boolean;
}):
  | {
      ok: true;
      schemaFacts: Record<string, unknown>[];
      factLabels: NormalizedFactLabelRow[];
      labelSummary: Record<HonestLabel, number>;
    }
  | { ok: false; code: string; error: string } {
  if (!Array.isArray(opts.rawFacts) || opts.rawFacts.length === 0) {
    return {
      ok: false,
      code: "MISSING_FACTS",
      error: "A FactLot Packet requires at least 1 explicit fact with a provenance label and source citation (zero invented defaults).",
    };
  }
  if (opts.rawFacts.length > 250) {
    return { ok: false, code: "TOO_MANY_FACTS", error: "A single packet version supports up to 250 facts." };
  }

  const labelSummary: Record<HonestLabel, number> = {
    public_record: 0,
    checked_by_person: 0,
    calculated: 0,
    extracted: 0,
    reported: 0,
    inferred: 0,
  };
  const schemaFacts: Record<string, unknown>[] = [];
  const factLabels: NormalizedFactLabelRow[] = [];

  for (let i = 0; i < opts.rawFacts.length; i++) {
    const raw = opts.rawFacts[i] as Partial<PacketFactInput> | null;
    if (!raw || typeof raw !== "object") {
      return { ok: false, code: "INVALID_FACT", error: `Fact #${i + 1} must be an object.` };
    }
    const label = String(raw.label ?? "").trim();
    if (!label) {
      return { ok: false, code: "MISSING_FACT_LABEL", error: `Fact #${i + 1} is missing a field label.` };
    }
    if (raw.value === undefined || raw.value === null || (typeof raw.value === "string" && raw.value.trim() === "")) {
      return {
        ok: false,
        code: "MISSING_FACT_VALUE",
        error: `Fact #${i + 1} ("${label}") has an empty value. FactLot never fills missing figures with placeholder defaults.`,
      };
    }

    const honestLabel = String(raw.honest_label ?? "").trim() as HonestLabel;
    if (!Object.hasOwn(HONEST_TO_SCHEMA_METHOD, honestLabel)) {
      return {
        ok: false,
        code: "INVALID_HONEST_LABEL",
        error: `Fact #${i + 1} ("${label}") must carry an explicit provenance label: public_record, checked_by_person, calculated, extracted, reported, or inferred.`,
      };
    }

    const citation = String(raw.source_citation ?? "").trim();
    if (!citation && honestLabel !== "calculated") {
      return {
        ok: false,
        code: "MISSING_SOURCE_CITATION",
        error: `Fact #${i + 1} ("${label}") must cite its source document or public record.`,
      };
    }

    // Texas Non-Disclosure Honesty Rule (Red Team T37 & F16): sale prices in TX are NEVER public_record!
    if (
      opts.isTexasSubject &&
      honestLabel === "public_record" &&
      (SALE_PRICE_LABEL_RE.test(label) || SALE_PRICE_LABEL_RE.test(String(raw.predicate ?? "")))
    ) {
      return {
        ok: false,
        code: "TX_NONDISCLOSURE_HONESTY",
        error: `Texas is a non-disclosure state: "${label}" cannot be labeled "Public record". Label it as "Reported", "Extracted", or "Checked by a person" with its source citation.`,
      };
    }

    const subject = normalizeSubjectUrn(raw.subject, opts.subjectId);
    const predicate = normalizePredicate(raw.predicate, label, i);
    const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.as_of ?? "")) ? String(raw.as_of) : opts.asOfDate;
    const docSlug =
      String(raw.document_id ?? "")
        .trim()
        .replace(/[^a-zA-Z0-9:._-]+/g, "-") ||
      `fl:document:src-${sha256Hex(`${citation || label}:${i}`).slice(0, 20)}`;
    const formula =
      honestLabel === "calculated"
        ? String(raw.formula ?? "").trim() || "calc.packet_arithmetic@1"
        : null;
    const verifiedBy =
      honestLabel === "checked_by_person"
        ? String(raw.verified_by ?? "").trim() || opts.sealerName
        : null;
    const inputLabels = Array.isArray(raw.input_labels)
      ? raw.input_labels.filter((x): x is HonestLabel => Object.hasOwn(HONEST_TO_SCHEMA_METHOD, String(x)))
      : [];
    const inputWarning = buildInputWarning(honestLabel, inputLabels);

    const sourceEntry: Record<string, unknown> = {
      document_id: docSlug,
      title: citation || (formula ? `Deterministic formula ${formula}` : label),
      ...(typeof raw.page === "number" && Number.isInteger(raw.page) && raw.page > 0 ? { page: raw.page } : {}),
      ...(typeof raw.section === "string" && raw.section.trim() ? { section: raw.section.trim() } : {}),
      ...(typeof raw.quote === "string" && raw.quote.trim() ? { quote: raw.quote.trim() } : {}),
      ...(typeof raw.document_sha256 === "string" && /^[a-f0-9]{64}$/.test(raw.document_sha256)
        ? { sha256: raw.document_sha256 }
        : {}),
    };

    const schemaFact: Record<string, unknown> = {
      id: `fact_${i + 1}`,
      subject,
      predicate,
      value: raw.value,
      ...(typeof raw.unit === "string" && raw.unit.trim() ? { unit: raw.unit.trim() } : {}),
      as_of: asOf,
      provenance: {
        method: HONEST_TO_SCHEMA_METHOD[honestLabel],
        sources: [sourceEntry],
        producer: { name: "factlot-packets", version: "1.0.0" },
        ...(formula ? { formula } : {}),
        ...(verifiedBy ? { verified_by: verifiedBy, verified_at: opts.sealedAtIso } : {}),
      },
    };

    schemaFacts.push(schemaFact);
    factLabels.push({
      fact_index: i,
      label,
      predicate,
      subject,
      value: raw.value,
      unit: typeof raw.unit === "string" && raw.unit.trim() ? raw.unit.trim() : null,
      as_of: asOf,
      honest_label: honestLabel,
      badge_text: HONEST_LABEL_DISPLAY[honestLabel],
      source_citation: citation || (formula ? `Calculated via ${formula}` : "Packet entry"),
      document_id: docSlug,
      formula,
      verified_by: verifiedBy,
      input_labels: inputLabels,
      input_warning: inputWarning,
    });
    labelSummary[honestLabel] += 1;
  }

  return { ok: true, schemaFacts, factLabels, labelSummary };
}

function computeVersionDiff(
  prevVersion: number,
  prevLabels: NormalizedFactLabelRow[],
  nextVersion: number,
  nextLabels: NormalizedFactLabelRow[],
): PacketChangeSummary {
  const prevByLabel = new Map<string, NormalizedFactLabelRow>();
  for (const row of prevLabels) prevByLabel.set(row.label.toLowerCase(), row);
  const nextByLabel = new Map<string, NormalizedFactLabelRow>();
  for (const row of nextLabels) nextByLabel.set(row.label.toLowerCase(), row);

  const changed: PacketChangeSummary["changed"] = [];
  const added: PacketChangeSummary["added"] = [];
  const removed: PacketChangeSummary["removed"] = [];

  for (const row of nextLabels) {
    const key = row.label.toLowerCase();
    const prev = prevByLabel.get(key);
    if (!prev) {
      added.push({ fact_index: row.fact_index, label: row.label, current_value: row.value });
    } else if (
      canonicalJson(prev.value) !== canonicalJson(row.value) ||
      prev.honest_label !== row.honest_label
    ) {
      changed.push({
        fact_index: row.fact_index,
        label: row.label,
        previous_value: prev.value,
        current_value: row.value,
        previous_honest_label: prev.honest_label,
        current_honest_label: row.honest_label,
      });
    }
  }

  for (const prev of prevLabels) {
    if (!nextByLabel.has(prev.label.toLowerCase())) {
      removed.push({ label: prev.label, previous_value: prev.value });
    }
  }

  const parts: string[] = [];
  if (changed.length) parts.push(`${changed.length} updated (${changed.map((c) => c.label).slice(0, 3).join(", ")})`);
  if (added.length) parts.push(`${added.length} added`);
  if (removed.length) parts.push(`${removed.length} removed`);
  const summaryText =
    parts.length > 0
      ? `v${prevVersion} -> v${nextVersion}: ${parts.join("; ")}`
      : `v${prevVersion} -> v${nextVersion}: Re-sealed as of updated date with identical fact values`;

  return {
    from_version: prevVersion,
    to_version: nextVersion,
    summary_text: summaryText,
    changed,
    added,
    removed,
  };
}

function extractHeadlineValueDollars(factLabels: NormalizedFactLabelRow[]): number | null {
  const VALUE_KEY_RE =
    /\b(?:estimated sale price|indicated value|asking price|target protest value|median adjusted value|direct cap value|market value|price)\b/i;
  for (const f of factLabels) {
    if (!VALUE_KEY_RE.test(f.label)) continue;
    if (typeof f.value === "number" && f.value >= 100_000) return f.value;
    if (typeof f.value === "string") {
      const cleaned = Number(f.value.replace(/[$,\s]/g, ""));
      if (Number.isFinite(cleaned) && cleaned >= 100_000) return cleaned;
    }
  }
  return null;
}

/** Optional deterministic `@factlot/calc` runner inside Packet composition. */
function runOptionalPacketCalculators(
  calcInput: Record<string, unknown> | undefined,
  asOfDate: string,
): {
  calcReceipts: Record<string, unknown>[];
  derivedFacts: PacketFactInput[];
} {
  const calcReceipts: Record<string, unknown>[] = [];
  const derivedFacts: PacketFactInput[] = [];
  if (!calcInput || typeof calcInput !== "object") return { calcReceipts, derivedFacts };

  const inputBasis: HonestLabel =
    calcInput.inputs_honest_label === "public_record" ||
    calcInput.inputs_honest_label === "checked_by_person" ||
    calcInput.inputs_honest_label === "extracted"
      ? (calcInput.inputs_honest_label as HonestLabel)
      : "reported";

  if (calcInput.comp_grid && typeof calcInput.comp_grid === "object") {
    calcReceipts.push({
      calculator: "exhibit.comp_grid@1",
      input: calcInput.comp_grid,
      result: calcInput.comp_grid,
      warnings: [],
    });
  }

  if (calcInput.direct_cap && typeof calcInput.direct_cap === "object") {
    const res = directCap(calcInput.direct_cap as Parameters<typeof directCap>[0]);
    calcReceipts.push({ calculator: "calc.direct_cap@1", input: calcInput.direct_cap, result: res.value, warnings: res.warnings, steps: res.steps });
    const indicatedVal = res.value.as_is_value ?? res.value.stabilized_value;
    const dcLabels: HonestLabel[] = [...new Set<HonestLabel>([inputBasis, "inferred"])];
    if (typeof indicatedVal === "number") {
      derivedFacts.push({
        label: "Direct Capitalization Indicated Price",
        predicate: "packet.direct_cap_value",
        value: Math.round(indicatedVal),
        unit: "USD",
        as_of: asOfDate,
        honest_label: "calculated",
        formula: "calc.direct_cap@1",
        source_citation: "Deterministic @factlot/calc directCap (NOI less CapEx reserve ÷ broker cap rate)",
        input_labels: dcLabels,
      });
    }
  }

  if (calcInput.net_effective_rent && typeof calcInput.net_effective_rent === "object") {
    const res = netEffectiveRent(calcInput.net_effective_rent as Parameters<typeof netEffectiveRent>[0]);
    calcReceipts.push({ calculator: "calc.net_effective_rent@1", input: calcInput.net_effective_rent, result: res.value, warnings: res.warnings });
    const nerVal = res.value.discounted_net_effective_rent_psf ?? res.value.net_effective_rent_psf;
    if (typeof nerVal === "number") {
      derivedFacts.push({
        label: "Net Effective Rent ($/SF/yr)",
        predicate: "packet.net_effective_rent_psf_yr",
        value: Number(nerVal.toFixed(2)),
        unit: "USD/sf/yr",
        as_of: asOfDate,
        honest_label: "calculated",
        formula: "calc.net_effective_rent@1",
        source_citation: "Deterministic @factlot/calc netEffectiveRent",
        input_labels: [inputBasis],
      });
    }
  }

  if (calcInput.compare_proposals && typeof calcInput.compare_proposals === "object") {
    const res = compareProposals(calcInput.compare_proposals as Parameters<typeof compareProposals>[0]);
    calcReceipts.push({ calculator: "calc.compare_proposals@2", input: calcInput.compare_proposals, result: res.value, warnings: res.warnings });
    const ranked = (res.value as { ranked?: Array<{ name?: string; discounted_ner_psf_yr?: number; effective_cost_psf_yr?: number }> }).ranked;
    if (Array.isArray(ranked)) {
      ranked.forEach((p, idx) => {
        const metric = p.effective_cost_psf_yr ?? p.discounted_ner_psf_yr;
        if (typeof metric === "number") {
          derivedFacts.push({
            label: `Proposal Rank #${idx + 1}: ${p.name ?? `Option ${idx + 1}`} (Discounted $/SF/yr)`,
            predicate: `packet.proposal_rank_${idx + 1}`,
            value: Number(metric.toFixed(2)),
            unit: "USD/sf/yr",
            as_of: asOfDate,
            honest_label: "calculated",
            formula: "calc.compare_proposals@2",
            source_citation: "Deterministic @factlot/calc compareProposals",
            input_labels: [inputBasis],
          });
        }
      });
    }
  }

  if (calcInput.tx_unequal_appraisal && typeof calcInput.tx_unequal_appraisal === "object") {
    const txInput = calcInput.tx_unequal_appraisal as Parameters<typeof txUnequalAppraisal>[0];
    const res = txUnequalAppraisal(txInput);
    calcReceipts.push({ calculator: "calc.tx_unequal_appraisal@1", input: calcInput.tx_unequal_appraisal, result: res.value, warnings: res.warnings, steps: res.steps });
    const hasAdjustments = Array.isArray(txInput.comparables) && txInput.comparables.some((cp) => Array.isArray(cp.adjustments) && cp.adjustments.length > 0);
    const txInputLabels: HonestLabel[] = hasAdjustments ? ["public_record", "inferred"] : ["public_record"];
    const val = res.value as { median_adjusted_value?: number; subject_minus_median?: number };
    if (typeof val.median_adjusted_value === "number") {
      derivedFacts.push({
        label: "Tex. Tax Code §42.26(a)(3) Median Adjusted Comparable Value",
        predicate: "packet.tx_median_adjusted_value",
        value: Math.round(val.median_adjusted_value),
        unit: "USD",
        as_of: asOfDate,
        honest_label: "calculated",
        formula: "calc.tx_unequal_appraisal@1",
        source_citation: "Deterministic @factlot/calc txUnequalAppraisal (Tex. Tax Code §§41.43(b)(3), 42.26(a)(3))",
        input_labels: txInputLabels,
      });
    }
    if (typeof val.subject_minus_median === "number") {
      derivedFacts.push({
        label: "Subject Appraised Roll Value Minus Comparable Median",
        predicate: "packet.tx_subject_minus_median",
        value: Math.round(val.subject_minus_median),
        unit: "USD",
        as_of: asOfDate,
        honest_label: "calculated",
        formula: "calc.tx_unequal_appraisal@1",
        source_citation: "Deterministic @factlot/calc txUnequalAppraisal",
        input_labels: txInputLabels,
      });
    }
  }

  if (calcInput.cam_reconciliation && typeof calcInput.cam_reconciliation === "object") {
    const res = camReconciliation(calcInput.cam_reconciliation as Parameters<typeof camReconciliation>[0]);
    calcReceipts.push({ calculator: "calc.cam_reconciliation@2", input: calcInput.cam_reconciliation, result: res.value, warnings: res.warnings });
    const bal = (res.value as { balance_due?: number }).balance_due;
    if (typeof bal === "number") {
      derivedFacts.push({
        label: "Annual CAM Reconciliation Balance Due / (Credit)",
        predicate: "packet.cam_balance_due",
        value: Number(bal.toFixed(2)),
        unit: "USD",
        as_of: asOfDate,
        honest_label: "calculated",
        formula: "calc.cam_reconciliation@2",
        source_citation: "Deterministic @factlot/calc camReconciliation",
        input_labels: [inputBasis],
      });
    }
  }

  if (calcInput.walt && typeof calcInput.walt === "object") {
    const res = walt(calcInput.walt as Parameters<typeof walt>[0]);
    calcReceipts.push({ calculator: "calc.walt@1", input: calcInput.walt, result: res.value, warnings: res.warnings });
    const yrs = (res.value as { walt_years?: number }).walt_years;
    if (typeof yrs === "number") {
      derivedFacts.push({
        label: "Weighted Average Lease Term (WALT)",
        predicate: "packet.walt_years",
        value: Number(yrs.toFixed(2)),
        unit: "years",
        as_of: asOfDate,
        honest_label: "calculated",
        formula: "calc.walt@1",
        source_citation: "Deterministic @factlot/calc walt",
        input_labels: [inputBasis],
      });
    }
  }

  return { calcReceipts, derivedFacts };
}

async function buildSealedVersionArtifacts(opts: {
  packetId: string;
  orgId: string;
  orgName: string;
  packetType: PacketType;
  title: string;
  subjectId: string;
  version: number;
  purposeText: string;
  asOfDate: string;
  note: string;
  attestation: string;
  sealerUserId: string | null;
  sealerName: string;
  sealerRole: StakeholderRole;
  schemaFacts: Record<string, unknown>[];
  factLabels: NormalizedFactLabelRow[];
  calcReceipts: Record<string, unknown>[];
  labelSummary: Record<HonestLabel, number>;
  conflicts: PacketConflictWarning[];
  changeSummary: PacketChangeSummary | null;
  sealedAtIso?: string;
}): Promise<SealedVersionRecord> {
  const sealedAt = opts.sealedAtIso ?? new Date().toISOString();
  const created = createFactPackage({
    title: `${opts.title} (v${opts.version})`,
    created_at: sealedAt,
    created_by: `${opts.orgName} — ${opts.sealerName} (${opts.sealerRole})`,
    facts: opts.schemaFacts,
  }) as {
    package: Record<string, unknown>;
    digest: string;
  };

  const signer = await getPacketSigner(opts.orgId);
  const signedPkg = (await signFactPackage(
    created.package as Parameters<typeof signFactPackage>[0],
    signer.privateKey,
    signer.keyId,
  )) as Record<string, unknown>;

  const integrity = signedPkg.integrity as { merkle_root: string; digest: string };
  const envelopeJson: Record<string, unknown> = {
    format: "factlot.packet_envelope",
    envelope_version: 1,
    packet_id: opts.packetId,
    packet_version: opts.version,
    packet_type: opts.packetType,
    title: opts.title,
    subject_id: opts.subjectId,
    sender_org_id: opts.orgId,
    sender_org_name: opts.orgName,
    sender_signing_key_id: signer.keyId,
    sealed_by_name: opts.sealerName,
    sealed_by_role: opts.sealerRole,
    sealed_at: sealedAt,
    as_of_date: opts.asOfDate,
    purpose_code: opts.packetType,
    purpose_text: opts.purposeText,
    note: opts.note,
    attestation: opts.attestation,
    fact_package_merkle_root: integrity.merkle_root,
    fact_package_digest: integrity.digest,
    label_summary: opts.labelSummary,
    fact_labels: opts.factLabels,
    calc_receipts: opts.calcReceipts,
    change_summary: opts.changeSummary,
  };
  const envelopeDigest = sha256Hex(canonicalJson(envelopeJson));
  const envelopeSignature = await signEnvelopeDigest(envelopeDigest, opts.orgId);

  return {
    id: `${opts.packetId}_v${opts.version}`,
    packet_id: opts.packetId,
    org_id: opts.orgId,
    version: opts.version,
    purpose_code: opts.packetType,
    purpose_text: opts.purposeText,
    as_of_date: opts.asOfDate,
    note: opts.note,
    attestation: opts.attestation,
    facts_json: opts.schemaFacts,
    fact_labels_json: opts.factLabels,
    calc_receipts_json: opts.calcReceipts,
    label_summary_json: opts.labelSummary,
    conflicts_json: opts.conflicts,
    change_summary_json: opts.changeSummary,
    fact_package_json: signedPkg,
    merkle_root: integrity.merkle_root,
    package_digest: integrity.digest,
    envelope_json: envelopeJson,
    envelope_digest: envelopeDigest,
    signature_json: {
      key_id: signer.keyId,
      public_key: signer.publicKeyB64Url,
      signer_scope: signer.orgId ? "sender_organization" : "platform_root",
      signer_org_id: opts.orgId,
      signer_org_name: opts.orgName,
      package_signature: signedPkg.signature as Record<string, unknown>,
      envelope_signature: envelopeSignature,
    },
    sealed_by_user_id: opts.sealerUserId,
    sealed_by_name: opts.sealerName,
    sealed_by_role: opts.sealerRole,
    sealed_at: sealedAt,
  };
}

// ============================================================================
// PRE-SEEDED READ-ONLY DEMO SHOWCASE PACKETS (GENUINELY SEALED WITH ED25519!)
// ============================================================================

const DEMO_SHOWCASE_TOKENS = new Set([
  "demo_pitch_portway_v1",
  "demo_estoppel_sabine_v1",
  "demo_tax_energy_v1",
]);

interface DemoShowcaseBundle {
  packets: Map<string, PacketRecord>;
  versions: Map<string, SealedVersionRecord[]>;
  recipientsByHash: Map<string, PacketRecipientRecord>;
  events: Map<string, PacketEventRecord[]>;
}

let cachedDemoShowcasePromise: Promise<DemoShowcaseBundle> | null = null;
let demoShowcasePersistedPromise: Promise<void> | null = null;

/**
 * Computes a deterministic SHA-256 hash chain (`GENESIS -> e[0] -> e[1] -> ...`) and
 * monotonic forward chronology flag over the ordered audit events of a packet payload.
 */
function attachAuditHashChainToPayload<T extends Record<string, unknown>>(payload: T): T {
  const pkt = payload.packet as { id?: string } | undefined;
  const rawEvents = Array.isArray(payload.events) ? (payload.events as Array<Record<string, unknown>>) : null;
  if (!pkt?.id || !rawEvents) return payload;

  let prevHash = "GENESIS";
  let prevMs = -Infinity;
  let monotonic = true;
  const chainedEvents = rawEvents.map((ev, idx) => {
    const rawTs = String(ev.created_at ?? "");
    const parsedMs = Date.parse(rawTs);
    const isoTime = Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : rawTs;
    if (Number.isFinite(parsedMs)) {
      if (parsedMs < prevMs) monotonic = false;
      prevMs = parsedMs;
    }
    const idStr = String(ev.id ?? `evt_${idx + 1}`);
    const verStr = ev.version !== null && ev.version !== undefined ? String(ev.version) : "";
    const kindStr = String(ev.event_kind ?? "");
    const actorStr = String(ev.actor_name ?? "");
    const preimage = `${prevHash}|${pkt.id}|${idStr}|${verStr}|${kindStr}|${actorStr}|${isoTime}`;
    const eventHash = sha256Hex(preimage);
    const out = {
      ...ev,
      created_at: isoTime,
      prev_event_hash: prevHash,
      event_hash: eventHash,
    };
    prevHash = eventHash;
    return out;
  });

  return {
    ...payload,
    events: chainedEvents,
    audit_chain: {
      algorithm: "SHA-256",
      genesis: "GENESIS",
      head: prevHash,
      event_count: chainedEvents.length,
      chronologically_monotonic: monotonic,
    },
  };
}

async function getDemoShowcaseBundle(): Promise<DemoShowcaseBundle> {
  if (!cachedDemoShowcasePromise) {
    cachedDemoShowcasePromise = (async () => {
      const packets = new Map<string, PacketRecord>();
      const versions = new Map<string, SealedVersionRecord[]>();
      const recipientsByHash = new Map<string, PacketRecipientRecord>();
      const events = new Map<string, PacketEventRecord[]>();
      const futureExpiry = "2030-12-31T23:59:59.000Z";

      // 1. Portway Logistics Center — Exclusive Disposition Listing Pitch & BPO (demo_pitch_portway_v1)
      //    Unified Story on real owner-withheld Harris County parcel par_BDHND3J3CFSFE (APN 1286270010001):
      //    162,288 SF 2023 tilt-wall building ($20,222,072 HCAD 2026 roll); Suite 100 (68,400 SF) leased to Sabine;
      //    Suite 200 (93,888 SF) marketed at $10.75/SF NNN; Stabilized NOI $1,472,000 - $32,000 reserve / 6.25% cap = $23,040,000 BPO.
      const pitchPktId = "pkt_demo_pitch_portway";
      const pitchSubject = "fl:parcel:us-tx-48201-1286270010001";
      const pitchSealedAt = "2026-11-25T15:00:00.000Z";
      const pitchCalc = runOptionalPacketCalculators(
        {
          inputs_honest_label: "reported",
          comp_grid: {
            title: "Houston North Beltway / Port Feeder Industrial Comparable Sales & Rent Roll Summary",
            subject_summary: {
              property_name: "Portway Logistics Center — Building A",
              address: "500 N Sam Houston Pkwy W, Houston, TX 77067",
              parcel_record_id: "par_BDHND3J3CFSFE",
              apn: "1286270010001",
              building_sf: 162288,
              year_built: 2023,
              hcad_2026_roll_usd: 20222072,
              bpo_indicated_price_usd: 23040000,
              bpo_psf_usd: 141.97,
              in_place_occupancy_pct: 42.15,
              stabilized_occupancy_pct: 95.0,
              walt_years: 4.59,
            },
            rent_roll_rows: [
              {
                suite: "Suite 100",
                tenant: "Sabine River Industrial Supply, Inc.",
                area_sf: 68400,
                share_pct: 42.15,
                rate_psf_yr: "$9.50 / SF NNN",
                annual_rent_usd: 649800,
                lease_expiration: "2031-06-30",
                status: "Leased · Estoppel v2 Tenant-Certified",
                badge: "Checked by a person",
              },
              {
                suite: "Suite 200",
                tenant: "Available / Active Leasing (Bayou Commercial Exclusive)",
                area_sf: 93888,
                share_pct: 57.85,
                rate_psf_yr: "$10.75 / SF NNN (Asking)",
                annual_rent_usd: 1009296,
                lease_expiration: "Pro-Forma 60-Mo Term",
                status: "For Lease · Stabilized at 95% Bldg Occ.",
                badge: "Reported",
              },
            ],
            comparable_sales: [
              {
                comp_no: "Comp #1",
                property_name: "Beltway North Cross-Dock I",
                address: "780 N Sam Houston Pkwy W, Houston, TX 77067",
                close_date: "2026-09-18",
                area_sf: 155000,
                sale_price_usd: 22320000,
                price_psf_usd: 144.0,
                cap_rate_pct: 6.15,
                tenancy: "95% NNN Leased (2 Tenants, 32' Clear)",
                parties: "Sunbelt Industrial Income REIT / North Beltway Logistics LP",
                badge: "Reported",
                source: "Seller's Broker Closing Abstract Q3 2026 (Texas non-disclosure)",
              },
              {
                comp_no: "Comp #2",
                property_name: "Greenspoint Intermodal Distribution II",
                address: "16150 Aldine Westfield Rd, Houston, TX 77032",
                close_date: "2026-08-05",
                area_sf: 168000,
                sale_price_usd: 23436000,
                price_psf_usd: 139.5,
                cap_rate_pct: 6.35,
                tenancy: "92% NNN Leased (2-Suite Tilt-Wall, 32' Clear)",
                parties: "Gulf Coast Logistics Fund IV / Aldine Industrial Holdings LLC",
                badge: "Checked by a person",
                source: "Redacted Commercial Closing Settlement Statement (ALTA) in Bayou Commercial prior deal file",
              },
            ],
            reconciliation_note:
              "Subject indicated BPO of $23,040,000 ($141.97/SF at a 6.25% stabilized cap rate) brackets cleanly between Comp #2 ($139.50/SF, 6.35% cap) and Comp #1 ($144.00/SF, 6.15% cap). Note: HCAD 2026 assessed value is $20,222,072 ($124.61/SF); forwarding is disabled on this pitch packet to protect ownership's tax posture.",
          },
          direct_cap: {
            noi: 1_472_000,
            noi_basis: "stabilized",
            cap_rate: 0.0625,
            capex_reserve_annual: 32_000,
            area_sf: 162_288,
          },
          walt: {
            as_of: "2026-11-25",
            leases: [
              {
                id: "suite-100",
                tenant: "Sabine River Industrial Supply, Inc.",
                area_sf: 68_400,
                annual_rent: 649_800,
                expiration_date: "2031-06-30",
              },
            ],
          },
        },
        "2026-11-25",
      );
      const pitchNorm = normalizeAndValidatePacketFacts({
        rawFacts: [
          {
            label: "Harris County Appraisal District (HCAD) 2026 Appraised Roll Value",
            subject: pitchSubject,
            value: 20_222_072,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD 2026 Certified Commercial Roll · APN 1286270010001 (par_BDHND3J3CFSFE)",
          },
          {
            label: "Gross Building Area (2-Suite Tilt-Wall Industrial, 32' Clear, Built 2023)",
            subject: pitchSubject,
            value: 162_288,
            unit: "sf",
            honest_label: "public_record",
            source_citation: "HCAD Commercial Improvement Record · APN 1286270010001 (162,288 SF Gross, 10.76 Acres)",
          },
          {
            label: "In-Place Tenancy — Suite 100 (Sabine River Industrial Supply, Inc.)",
            subject: pitchSubject,
            value: "68,400 Rentable SF (42.15% of building) leased at $9.50/SF/yr NNN ($649,800/yr) through 2031-06-30",
            honest_label: "checked_by_person",
            verified_by: "Jordan Vance, Designated Managing Broker (TREC Demo #900000-DEMO)",
            source_citation: "Executed Industrial Net Lease & Tenant-Certified Estoppel Packet v2",
          },
          {
            label: "Available Lease-Up Space — Suite 200 (Active Exclusive Marketing)",
            subject: pitchSubject,
            value: "93,888 Rentable SF (57.85% of building) marketed at $10.75/SF/yr NNN (95% stabilized occupancy basis)",
            honest_label: "reported",
            source_citation: "Bayou Commercial Partners Exclusive Leasing Schedule (Suite 100 + Suite 200 = 162,288 SF)",
          },
          {
            label: "Stabilized Net Operating Income (NOI Basis: Stabilized Year-1)",
            subject: pitchSubject,
            value: 1_472_000,
            unit: "USD",
            honest_label: "reported",
            source_citation: "Owner 2026 T-12 P&L Statement + Suite 200 NNN Lease-Up Pro-Forma at 95% Occupancy (unaudited)",
          },
          {
            label: "Broker Opinion Capitalization Rate (6.25% Going-In / Stabilized)",
            subject: pitchSubject,
            value: "6.25% (interpolated between Comp #1 at 6.15% and Comp #2 at 6.35%)",
            honest_label: "inferred",
            source_citation: "Broker opinion by Jordan Vance (TREC Demo #900000-DEMO) citing Q3 2026 North Beltway comps",
          },
          {
            label: "Broker Opinion Structural Capital Reserve ($0.20/SF/yr)",
            subject: pitchSubject,
            value: 32_000,
            unit: "USD",
            honest_label: "inferred",
            source_citation: "Broker underwriting reserve ($0.197/SF rounded to $32,000/yr across 162,288 SF) by Jordan Vance",
          },
          {
            label: "Comparable Sale #1 — Beltway North Cross-Dock I (780 N Sam Houston Pkwy W)",
            subject: pitchSubject,
            value: "$22,320,000 ($144.00/SF · 155,000 SF · Closed 2026-09-18 · 6.15% Cap · 95% NNN Leased)",
            honest_label: "reported",
            source_citation: "Seller's Broker Closing Abstract Q3 2026 (Texas non-disclosure; broker-reported)",
          },
          {
            label: "Comparable Sale #2 — Greenspoint Intermodal Distribution II (16150 Aldine Westfield Rd)",
            subject: pitchSubject,
            value: "$23,436,000 ($139.50/SF · 168,000 SF · Closed 2026-08-05 · 6.35% Cap · 92% NNN Leased)",
            honest_label: "checked_by_person",
            verified_by: "Jordan Vance, Designated Managing Broker (TREC Demo #900000-DEMO)",
            source_citation: "Redacted Commercial Closing Settlement Statement (ALTA) from Bayou Commercial prior deal file",
          },
          ...pitchCalc.derivedFacts,
        ],
        subjectId: pitchSubject,
        asOfDate: "2026-11-25",
        sealedAtIso: pitchSealedAt,
        sealerName: "Jordan Vance, Designated Managing Broker (TREC Demo #900000-DEMO)",
        isTexasSubject: true,
      });
      if (!pitchNorm.ok) throw new Error(pitchNorm.error);
      const pitchV1 = await buildSealedVersionArtifacts({
        packetId: pitchPktId,
        orgId: DEMO_BROKER_ORG_ID,
        orgName: "Bayou Commercial Partners",
        packetType: "listing_pitch",
        title: "Portway Logistics Center — Exclusive Disposition Listing Pitch & BPO",
        subjectId: pitchSubject,
        version: 1,
        purposeText: PACKET_PURPOSE_TEMPLATES.listing_pitch,
        asOfDate: "2026-11-25",
        note: "Prepared for Gulf Coast Industrial Holdings LLC. Separates 2026 HCAD certified roll facts ($20,222,072 / 162,288 SF) from Suite 100/200 tenancy, badged broker cap-rate judgment (6.25%), and North Beltway comparable sales. Forwarding is disabled to protect owner property-tax posture.",
        attestation:
          "I attest that each fact in this packet carries its stated provenance label and source citation, and that this Broker Price Opinion ($23,040,000) is issued under 22 TAC §535.17(c) and is not an appraisal.",
        sealerUserId: null,
        sealerName: "Jordan Vance (Designated Managing Broker, TREC Demo #900000-DEMO)",
        sealerRole: "broker",
        schemaFacts: pitchNorm.schemaFacts,
        factLabels: pitchNorm.factLabels,
        calcReceipts: pitchCalc.calcReceipts,
        labelSummary: pitchNorm.labelSummary,
        conflicts: [],
        changeSummary: null,
        sealedAtIso: pitchSealedAt,
      });
      packets.set(pitchPktId, {
        id: pitchPktId,
        org_id: DEMO_BROKER_ORG_ID,
        org_name: "Bayou Commercial Partners",
        packet_type: "listing_pitch",
        title: "Portway Logistics Center — Exclusive Disposition Listing Pitch & BPO",
        subject_id: pitchSubject,
        parcel_record_id: "par_BDHND3J3CFSFE",
        property_id: "prop_portway",
        listing_id: "lst_1",
        deal_id: "d1",
        lease_id: null,
        status: "verified",
        current_version: 1,
        approved_version: 1,
        draft_payload_json: null,
        forwarding_allowed: false,
        requires_approval: false,
        approved_by_user_id: null,
        approved_by_name: "Jordan Vance",
        approved_at: pitchV1.sealed_at,
        recall_reason: null,
        recalled_by_name: null,
        recalled_at: null,
        created_by_user_id: null,
        created_by_name: "Jordan Vance",
        created_by_role: "broker",
        archived_at: null,
        retention_until: null,
        created_at: pitchV1.sealed_at,
        updated_at: "2026-11-26T10:20:00.000Z",
      });
      versions.set(pitchPktId, [pitchV1]);
      recipientsByHash.set(sha256Hex("demo_pitch_portway_v1"), {
        id: "rcp_demo_pitch_owner",
        packet_id: pitchPktId,
        org_id: DEMO_BROKER_ORG_ID,
        recipient_org_id: DEMO_OWNER_ORG_ID,
        recipient_name: "Elena Rostova, Managing Principal",
        recipient_email: "elena@gulfcoastindustrial.example",
        recipient_role: "owner",
        recipient_firm: "Gulf Coast Industrial Holdings LLC",
        token_hash: sha256Hex("demo_pitch_portway_v1"),
        email_otp_hash: null,
        email_otp_expires_at: null,
        email_verified_at: null,
        expires_at: futureExpiry,
        nda_required: false,
        nda_accepted_at: null,
        nda_signer_name: null,
        forwarded_from_recipient_id: null,
        status: "verified",
        sent_version: 1,
        last_version_seen: 1,
        confirmed_version: null,
        relied_version: null,
        response_json: null,
        claimed_at: null,
        created_at: pitchV1.sealed_at,
        updated_at: "2026-11-26T10:20:00.000Z",
        is_demo_showcase: true,
      });
      events.set(pitchPktId, [
        {
          id: "evt_demo_pitch_1",
          packet_id: pitchPktId,
          org_id: DEMO_BROKER_ORG_ID,
          recipient_id: null,
          version: 1,
          event_kind: "sealed",
          actor_name: "Jordan Vance (Designated Managing Broker, TREC Demo #900000-DEMO)",
          actor_email: null,
          actor_role: "broker",
          fact_index: null,
          detail_json: { merkle_root: pitchV1.merkle_root, envelope_digest: pitchV1.envelope_digest },
          billable: false,
          created_at: pitchV1.sealed_at,
        },
        {
          id: "evt_demo_pitch_2",
          packet_id: pitchPktId,
          org_id: DEMO_BROKER_ORG_ID,
          recipient_id: "rcp_demo_pitch_owner",
          version: 1,
          event_kind: "verified",
          actor_name: "Elena Rostova, Managing Principal — Gulf Coast Industrial Holdings LLC",
          actor_email: null,
          actor_role: "owner",
          fact_index: null,
          detail_json: { verified_version: 1, note: "Verified HCAD roll match and reviewed $23.04M BPO comp grid." },
          billable: false,
          created_at: "2026-11-26T10:20:00.000Z",
        },
      ]);

      // 2. Suite 100 Tenant Lease Estoppel Packet v1 -> v2 Diff Showcase (demo_estoppel_sabine_v1)
      //    Full 12-item lender-grade commercial estoppel with strictly forward chronological timestamps
      //    (Nov 18 14:00Z -> Nov 19 10:15Z -> Nov 19 16:30Z -> Nov 20 15:05Z) and Tenant CFO certification.
      const estPktId = "pkt_demo_estoppel_sabine";
      const estSubject = "fl:lease:us-tx-portway-suite-100";
      const estV1SealedAt = "2026-11-18T14:00:00.000Z";
      const estDisputedAt = "2026-11-19T10:15:00.000Z";
      const estV2SealedAt = "2026-11-19T16:30:00.000Z";
      const estConfirmedAt = "2026-11-20T15:05:00.000Z";

      const estBaseFacts: PacketFactInput[] = [
        {
          label: "Tenant Legal Entity & Leased Suite",
          subject: estSubject,
          value: "Sabine River Industrial Supply, Inc. (Texas Corporation) — Suite 100",
          honest_label: "extracted",
          source_citation: "Industrial Net Lease Agreement dated 2022-07-01, §1.1 (Parties)",
        },
        {
          label: "Complete Schedule of Lease Documents & Amendments",
          subject: estSubject,
          value: "Industrial Net Lease dated 2022-07-01 and First Amendment dated 2024-03-15; no other oral or written modifications exist",
          honest_label: "extracted",
          source_citation: "Lease File Index & First Amendment Recitals (pages 1–2)",
        },
        {
          label: "Leased Premises Area & Pro-Rata Building Share",
          subject: estSubject,
          value: "68,400 Rentable SF (42.15% pro-rata share of 162,288 SF Portway Logistics Center Bldg A)",
          honest_label: "extracted",
          source_citation: "Industrial Net Lease §1.2 & Exhibit A Site Plan (par_BDHND3J3CFSFE)",
        },
        {
          label: "Lease Commencement & Expiration Dates",
          subject: estSubject,
          value: "Commenced 2022-07-01 · Expires 2031-06-30 (108-month primary term)",
          honest_label: "extracted",
          source_citation: "First Amendment §2 (Term Extension to June 30, 2031)",
        },
        {
          label: "Renewal, Expansion & Early Termination Options",
          subject: estSubject,
          value: "Two (2) 5-year renewal options at 95% prevailing market rate (9-month prior written notice); no early termination right",
          honest_label: "extracted",
          source_citation: "Industrial Net Lease Rider 1 (Renewal Options) & §24",
        },
        {
          label: "Purchase Options, Right of First Refusal (ROFR) or ROFO",
          subject: estSubject,
          value: "None — Tenant holds no option to purchase, ROFR, or ROFO on the Property",
          honest_label: "extracted",
          source_citation: "Industrial Net Lease §28.4 (No Purchase Rights)",
        },
        {
          label: "Current Monthly Base Rent & Escalation Schedule",
          subject: estSubject,
          value: "$54,150.00 / month ($9.50/SF/yr NNN; $649,800.00/yr), escalating 3.00% annually each July 1",
          honest_label: "extracted",
          source_citation: "First Amendment §3 (Base Rent Schedule: 68,400 SF × $9.50 ÷ 12 = $54,150.00)",
        },
        {
          label: "Rent Paid-Through Date & Prepaid Rent",
          subject: estSubject,
          value: "Base rent and estimated NNN charges paid through 2026-11-30; $0.00 rent prepaid more than 30 days in advance",
          honest_label: "reported",
          source_citation: "Property Management Accounts Receivable Trial Balance as of 2026-11-18",
        },
        {
          label: "Security Deposit Held by Landlord",
          subject: estSubject,
          value: 50_000,
          unit: "USD",
          honest_label: "reported",
          source_citation: "Legacy PM Security Deposit Sub-Ledger (prior to First Amendment §6 supplement)",
        },
        {
          label: "CAM / NNN Operating Expense Reconciliation Status",
          subject: estSubject,
          value: "2025 NNN reconciliation settled in full ($0.00 open audit or dispute); 2026 estimated NNN billed at $2.85/SF/yr (5% controllable CAM cap)",
          honest_label: "reported",
          source_citation: "2025 Annual CAM Settlement Statement & Lease §7.4",
        },
        {
          label: "Tenant Improvements, Landlord Work & Offset Claims",
          subject: estSubject,
          value: "All Landlord construction obligations and $444,600 TI allowance ($6.50/SF) completed and paid in full; $0.00 unpaid allowances, defenses, or rent offsets",
          honest_label: "extracted",
          source_citation: "Executed TI Acceptance & Final Lien Waiver Certificate dated 2024-06-10",
        },
        {
          label: "Assignment / Sublease, Corporate Guaranty, Default & SNDA",
          subject: estSubject,
          value: "No assignment or sublease; Continuing Guaranty by Sabine River Holdings Corp. in full force; no uncured Landlord or Tenant default; Tenant will execute lender's standard SNDA within 10 business days",
          honest_label: "reported",
          source_citation: "Exhibit D Continuing Guaranty & Lease §19 (Subordination / Estoppel)",
        },
      ];

      const estV1Norm = normalizeAndValidatePacketFacts({
        rawFacts: estBaseFacts,
        subjectId: estSubject,
        asOfDate: "2026-11-18",
        sealedAtIso: estV1SealedAt,
        sealerName: "Elena Rostova (Owner Principal)",
        isTexasSubject: true,
      });
      if (!estV1Norm.ok) throw new Error(estV1Norm.error);
      const estV1 = await buildSealedVersionArtifacts({
        packetId: estPktId,
        orgId: DEMO_OWNER_ORG_ID,
        orgName: "Gulf Coast Industrial Holdings LLC",
        packetType: "estoppel",
        title: "Suite 100 Tenant Lease Estoppel — Sabine River Industrial Supply, Inc.",
        subjectId: estSubject,
        version: 1,
        purposeText: PACKET_PURPOSE_TEMPLATES.estoppel,
        asOfDate: "2026-11-18",
        note: "Suite 100 tenant lease estoppel within 2-suite Portway Logistics Center Bldg A (68,400 SF of 162,288 SF; zero co-tenant rent figures included).",
        attestation: "Draft estoppel schedule extracted from Suite 100 lease file and delivered to Tenant CFO for line-by-line certification or dispute.",
        sealerUserId: null,
        sealerName: "Elena Rostova (Owner Principal)",
        sealerRole: "owner",
        schemaFacts: estV1Norm.schemaFacts,
        factLabels: estV1Norm.factLabels,
        calcReceipts: [],
        labelSummary: estV1Norm.labelSummary,
        conflicts: [],
        changeSummary: null,
        sealedAtIso: estV1SealedAt,
      });

      const tenantCertifier = "Carla Morales, CFO — Sabine River Industrial Supply, Inc. (Tenant Certification)";
      const estV2Facts: PacketFactInput[] = estBaseFacts.map((f, idx) => {
        if (idx === 8) {
          return {
            ...f,
            value: 62_500,
            honest_label: "checked_by_person" as const,
            verified_by: tenantCertifier,
            source_citation: "First Amendment §6 Security Deposit Supplement Wire Receipt ($50,000 + $12,500 = $62,500.00 certified by Tenant CFO & Landlord)",
          };
        }
        return {
          ...f,
          honest_label: "checked_by_person" as const,
          verified_by: tenantCertifier,
        };
      });
      const estV2Norm = normalizeAndValidatePacketFacts({
        rawFacts: estV2Facts,
        subjectId: estSubject,
        asOfDate: "2026-11-19",
        sealedAtIso: estV2SealedAt,
        sealerName: "Elena Rostova (Owner Principal)",
        isTexasSubject: true,
      });
      if (!estV2Norm.ok) throw new Error(estV2Norm.error);
      const estDiff = computeVersionDiff(1, estV1.fact_labels_json, 2, estV2Norm.factLabels);
      const estV2 = await buildSealedVersionArtifacts({
        packetId: estPktId,
        orgId: DEMO_OWNER_ORG_ID,
        orgName: "Gulf Coast Industrial Holdings LLC",
        packetType: "estoppel",
        title: "Suite 100 Tenant Lease Estoppel — Sabine River Industrial Supply, Inc.",
        subjectId: estSubject,
        version: 2,
        purposeText: PACKET_PURPOSE_TEMPLATES.estoppel,
        asOfDate: "2026-11-19",
        note: "v2 updates Fact #9 (Security Deposit Held) from $50,000 to $62,500 per Tenant CFO dispute citing First Amendment §6, with all 12 lender items certified by Tenant CFO Carla Morales. Serves as the cryptographic reconciliation record feeding the closing lender's executed estoppel certificate.",
        attestation: "Re-sealed as v2 after verifying First Amendment §6 wire receipt ($62,500.00) and certified by Tenant CFO Carla Morales on 2026-11-20.",
        sealerUserId: null,
        sealerName: "Elena Rostova (Owner Principal)",
        sealerRole: "owner",
        schemaFacts: estV2Norm.schemaFacts,
        factLabels: estV2Norm.factLabels,
        calcReceipts: [],
        labelSummary: estV2Norm.labelSummary,
        conflicts: [],
        changeSummary: estDiff,
        sealedAtIso: estV2SealedAt,
      });
      packets.set(estPktId, {
        id: estPktId,
        org_id: DEMO_OWNER_ORG_ID,
        org_name: "Gulf Coast Industrial Holdings LLC",
        packet_type: "estoppel",
        title: "Suite 100 Tenant Lease Estoppel — Sabine River Industrial Supply, Inc.",
        subject_id: estSubject,
        parcel_record_id: "par_BDHND3J3CFSFE",
        property_id: "prop_portway",
        listing_id: null,
        deal_id: "d1",
        lease_id: "lse_sabine_100",
        status: "confirmed",
        current_version: 2,
        approved_version: 2,
        draft_payload_json: null,
        forwarding_allowed: false,
        requires_approval: false,
        approved_by_user_id: null,
        approved_by_name: "Elena Rostova",
        approved_at: estV2.sealed_at,
        recall_reason: null,
        recalled_by_name: null,
        recalled_at: null,
        created_by_user_id: null,
        created_by_name: "Elena Rostova",
        created_by_role: "owner",
        archived_at: null,
        retention_until: null,
        created_at: estV1.sealed_at,
        updated_at: estConfirmedAt,
      });
      versions.set(estPktId, [estV1, estV2]);
      recipientsByHash.set(sha256Hex("demo_estoppel_sabine_v1"), {
        id: "rcp_demo_est_lender",
        packet_id: estPktId,
        org_id: DEMO_OWNER_ORG_ID,
        recipient_org_id: null,
        recipient_name: "David Chen, VP Commercial Real Estate Credit",
        recipient_email: "dchen@gulfcoastbank-demo.example",
        recipient_role: "lender",
        recipient_firm: "Gulf Coast Commercial Bank N.A. (Sample)",
        token_hash: sha256Hex("demo_estoppel_sabine_v1"),
        email_otp_hash: null,
        email_otp_expires_at: null,
        email_verified_at: null,
        expires_at: futureExpiry,
        nda_required: false,
        nda_accepted_at: null,
        nda_signer_name: null,
        forwarded_from_recipient_id: null,
        status: "confirmed",
        sent_version: 1,
        last_version_seen: 2,
        confirmed_version: 2,
        relied_version: null,
        response_json: null,
        claimed_at: null,
        created_at: estV1.sealed_at,
        updated_at: estConfirmedAt,
        is_demo_showcase: true,
      });
      events.set(estPktId, [
        {
          id: "evt_demo_est_1",
          packet_id: estPktId,
          org_id: DEMO_OWNER_ORG_ID,
          recipient_id: null,
          version: 1,
          event_kind: "sealed",
          actor_name: "Elena Rostova (Owner — Gulf Coast Industrial Holdings LLC)",
          actor_email: null,
          actor_role: "owner",
          fact_index: null,
          detail_json: { merkle_root: estV1.merkle_root, note: "Sealed initial 12-item Suite 100 estoppel schedule (v1)." },
          billable: false,
          created_at: estV1SealedAt,
        },
        {
          id: "evt_demo_est_2",
          packet_id: estPktId,
          org_id: DEMO_OWNER_ORG_ID,
          recipient_id: "rcp_demo_est_lender",
          version: 1,
          event_kind: "disputed",
          actor_name: "Carla Morales, CFO — Sabine River Industrial Supply, Inc.",
          actor_email: null,
          actor_role: "tenant",
          fact_index: 8,
          detail_json: {
            reason: "Fact #9 Security Deposit Held: First Amendment §6 wired an additional $12,500 deposit supplement on 2024-03-18; total deposit held by Landlord is $62,500.00, not $50,000.00.",
          },
          billable: false,
          created_at: estDisputedAt,
        },
        {
          id: "evt_demo_est_3",
          packet_id: estPktId,
          org_id: DEMO_OWNER_ORG_ID,
          recipient_id: null,
          version: 2,
          event_kind: "updated",
          actor_name: "Elena Rostova (Owner — Gulf Coast Industrial Holdings LLC)",
          actor_email: null,
          actor_role: "owner",
          fact_index: 8,
          detail_json: {
            change_summary: "Updated Security Deposit Held from $50,000 to $62,500 per First Amendment §6 wire receipt",
            merkle_root: estV2.merkle_root,
          },
          billable: false,
          created_at: estV2SealedAt,
        },
        {
          id: "evt_demo_est_4",
          packet_id: estPktId,
          org_id: DEMO_OWNER_ORG_ID,
          recipient_id: "rcp_demo_est_lender",
          version: 2,
          event_kind: "confirmed",
          actor_name: "Carla Morales, CFO — Sabine River Industrial Supply, Inc.",
          actor_email: null,
          actor_role: "tenant",
          fact_index: null,
          detail_json: {
            signer_name: "Carla Morales",
            signer_title: "Chief Financial Officer, Sabine River Industrial Supply, Inc.",
            signature_consent: "Electronic Estoppel Certification (ESIGN / Texas UETA) verified via 6-digit email OTP",
            confirmed_version: 2,
            note: "Tenant certifies all 12 items of Suite 100 Lease Estoppel v2 (including $62,500.00 security deposit and $0.00 offsets) as true and accurate.",
          },
          billable: true,
          created_at: estConfirmedAt,
        },
      ]);

      // 3. West Loop Corporate Plaza — 2026 Tex. Tax Code §42.26 Judicial Appeal & 2027 Roll Review (demo_tax_energy_v1)
      //    Anchored to real owner-withheld Harris County office parcel par_FJ8GKHHG6WZ2G (1510 W Loop S, APN 1360760010004,
      //    113,299 SF, $19,995,281 2026 HCAD roll) + 5 real Harris County office comparables from cre_record!
      //    Sealed by distinct tax firm org DEMO_TAX_ORG_ID (Bayou Property Tax Advisors LLC, TDLR Demo #00042-DEMO).
      const taxPktId = "pkt_demo_tax_energy";
      const taxSubject = "fl:parcel:us-tx-48201-1360760010004";
      const taxSealedAt = "2026-12-02T16:00:00.000Z";
      const taxCalc = runOptionalPacketCalculators(
        {
          inputs_honest_label: "public_record",
          tx_unequal_appraisal: {
            tax_year: 2026,
            subject: {
              id: "hcad-1360760010004",
              label: "West Loop Corporate Plaza (1510 W Loop S)",
              address: "1510 W Loop S, Houston, TX 77027",
              county_fips: "201",
              value: 19_995_281,
              value_basis: "appraised",
              improvement_area_sf: 113_299,
            },
            normalize_by: "improvement_area_sf",
            comparables: [
              {
                id: "hcad-0451400060052",
                label: "2121 Sage Rd (par_8C0404F9GJRGF)",
                address: "2121 Sage Rd, Houston, TX 77056",
                citation: {
                  document_id: "fl:document:tx-harris-cad-2026",
                  locator: "HCAD 2026 Certified Roll · APN 0451400060052 (par_8C0404F9GJRGF)",
                  as_of: "2026-12-02",
                },
                county_fips: "201",
                value: 14_256_648,
                value_basis: "appraised",
                improvement_area_sf: 114_942,
                adjustments: [
                  {
                    label: "Vintage (1978 vs. 2000)",
                    kind: "percent",
                    value: 0.04,
                    reason: "Older 1978 construction vintage vs. subject 2000 West Loop build",
                  },
                ],
              },
              {
                id: "hcad-1449450030005",
                label: "2940 Riverby Rd (par_MGH4239KNQCP5)",
                address: "2940 Riverby Rd, Houston, TX 77020",
                citation: {
                  document_id: "fl:document:tx-harris-cad-2026",
                  locator: "HCAD 2026 Certified Roll · APN 1449450030005 (par_MGH4239KNQCP5)",
                  as_of: "2026-12-02",
                },
                county_fips: "201",
                value: 15_280_828,
                value_basis: "appraised",
                improvement_area_sf: 114_244,
                adjustments: [
                  {
                    label: "Newer Build (2022 vs. 2000)",
                    kind: "percent",
                    value: -0.03,
                    reason: "Superior 2022 construction vintage relative to subject 2000 build",
                  },
                ],
              },
              {
                id: "hcad-1317580010005",
                label: "6390 N Eldridge Pkwy (par_EY1R6EAGQW19H)",
                address: "6390 N Eldridge Pkwy, Houston, TX 77041",
                citation: {
                  document_id: "fl:document:tx-harris-cad-2026",
                  locator: "HCAD 2026 Certified Roll · APN 1317580010005 (par_EY1R6EAGQW19H)",
                  as_of: "2026-12-02",
                },
                county_fips: "201",
                value: 15_316_873,
                value_basis: "appraised",
                improvement_area_sf: 114_696,
                adjustments: [
                  {
                    label: "Submarket vs. 2012 Build Net",
                    kind: "percent",
                    value: 0.025,
                    reason: "NW corridor location discount partially offset by newer 2012 build",
                  },
                ],
              },
              {
                id: "hcad-1409380010003",
                label: "14517 Kirby Dr (par_PX6K6RSHQ4HRJ)",
                address: "14517 Kirby Dr, Houston, TX 77047",
                citation: {
                  document_id: "fl:document:tx-harris-cad-2026",
                  locator: "HCAD 2026 Certified Roll · APN 1409380010003 (par_PX6K6RSHQ4HRJ)",
                  as_of: "2026-12-02",
                },
                county_fips: "201",
                value: 18_333_809,
                value_basis: "appraised",
                improvement_area_sf: 121_404,
                adjustments: [
                  {
                    label: "Newer Campus Build (2019 vs. 2000)",
                    kind: "percent",
                    value: -0.02,
                    reason: "Superior 2019 build vintage relative to subject 2000 build",
                  },
                ],
              },
              {
                id: "hcad-1198560010001",
                label: "4700 W Sam Houston Pkwy N (par_1ZJ0M9KGGAHEP)",
                address: "4700 W Sam Houston Pkwy N, Houston, TX 77041",
                citation: {
                  document_id: "fl:document:tx-harris-cad-2026",
                  locator: "HCAD 2026 Certified Roll · APN 1198560010001 (par_1ZJ0M9KGGAHEP)",
                  as_of: "2026-12-02",
                },
                county_fips: "201",
                value: 14_207_661,
                value_basis: "appraised",
                improvement_area_sf: 130_488,
                adjustments: [
                  {
                    label: "Submarket Tier (Beltway 8 vs. West Loop)",
                    kind: "percent",
                    value: 0.05,
                    reason: "Beltway 8 West submarket rent tier relative to West Loop / Uptown",
                  },
                ],
              },
            ],
          },
        },
        "2026-12-02",
      );
      const taxNorm = normalizeAndValidatePacketFacts({
        rawFacts: [
          {
            label: "Subject 2026 HCAD Certified Appraised Roll Value — 1510 W Loop S",
            subject: taxSubject,
            value: 19_995_281,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD 2026 Certified Commercial Roll · APN 1360760010004 (par_FJ8GKHHG6WZ2G)",
          },
          {
            label: "Subject Improvement Area (Office Tower, Built 2000)",
            subject: taxSubject,
            value: 113_299,
            unit: "sf",
            honest_label: "public_record",
            source_citation: "HCAD Commercial Improvement Record · APN 1360760010004 (113,299 SF · $176.48/SF)",
          },
          {
            label: "Comparable #1 Roll Value — 2121 Sage Rd, Houston 77056 (114,942 SF · $124.03/SF)",
            subject: "fl:parcel:us-tx-48201-0451400060052",
            value: 14_256_648,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD 2026 Certified Roll · APN 0451400060052 (par_8C0404F9GJRGF, Built 1978)",
          },
          {
            label: "Comparable #2 Roll Value — 2940 Riverby Rd, Houston 77020 (114,244 SF · $133.76/SF)",
            subject: "fl:parcel:us-tx-48201-1449450030005",
            value: 15_280_828,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD 2026 Certified Roll · APN 1449450030005 (par_MGH4239KNQCP5, Built 2022)",
          },
          {
            label: "Comparable #3 Roll Value — 6390 N Eldridge Pkwy, Houston 77041 (114,696 SF · $133.54/SF)",
            subject: "fl:parcel:us-tx-48201-1317580010005",
            value: 15_316_873,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD 2026 Certified Roll · APN 1317580010005 (par_EY1R6EAGQW19H, Built 2012)",
          },
          {
            label: "Comparable #4 Roll Value — 14517 Kirby Dr, Houston 77047 (121,404 SF · $151.01/SF)",
            subject: "fl:parcel:us-tx-48201-1409380010003",
            value: 18_333_809,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD 2026 Certified Roll · APN 1409380010003 (par_PX6K6RSHQ4HRJ, Built 2019)",
          },
          {
            label: "Comparable #5 Roll Value — 4700 W Sam Houston Pkwy N, Houston 77041 (130,488 SF · $108.88/SF)",
            subject: "fl:parcel:us-tx-48201-1198560010001",
            value: 14_207_661,
            unit: "USD",
            honest_label: "public_record",
            source_citation: "HCAD 2026 Certified Roll · APN 1198560010001 (par_1ZJ0M9KGGAHEP, Built 1998)",
          },
          {
            label: "TDLR Consultant Vintage & Submarket Characteristic Adjustments (Comps #1–#5)",
            subject: taxSubject,
            value: "+4.0% (Comp #1 1978 vintage), -3.0% (Comp #2 2022 build), +2.5% (Comp #3 NW submarket/2012 net), -2.0% (Comp #4 2019 build), +5.0% (Comp #5 Beltway 8 submarket)",
            honest_label: "inferred",
            source_citation: "Professional characteristic adjustments by Grant Holloway, Senior Property Tax Consultant (TDLR Demo #00042-DEMO)",
          },
          {
            label: "2026 Ch. 42 Judicial Appeal Posture & 2027 Statutory Protest Deadline",
            subject: taxSubject,
            value: "Active 2026 District-Court Appeal (Tex. Tax Code §§42.21, 42.26(a)(3)); 2027 ARB Protest Deadline: May 17, 2027 (May 15 falls on Saturday · §41.44(a)(1) & §1.06)",
            honest_label: "calculated",
            formula: "rules.tx_property_tax_protest_deadline@1",
            source_citation: "Tex. Tax Code §§42.21, 42.26(a)(3), 41.43(b)(3), 41.44(a)(1) & §1.06",
            input_labels: ["public_record"],
          },
          ...taxCalc.derivedFacts,
        ],
        subjectId: taxSubject,
        asOfDate: "2026-12-02",
        sealedAtIso: taxSealedAt,
        sealerName: "Grant Holloway, Senior Property Tax Consultant (TDLR Demo #00042-DEMO)",
        isTexasSubject: true,
      });
      if (!taxNorm.ok) throw new Error(taxNorm.error);
      const taxV1 = await buildSealedVersionArtifacts({
        packetId: taxPktId,
        orgId: DEMO_TAX_ORG_ID,
        orgName: "Bayou Property Tax Advisors LLC",
        packetType: "owner_review_tax",
        title: "West Loop Corporate Plaza — 2026 Tex. Tax Code §42.26 Judicial Appeal & 2027 Roll Review",
        subjectId: taxSubject,
        version: 1,
        purposeText: PACKET_PURPOSE_TEMPLATES.owner_review_tax,
        asOfDate: "2026-12-02",
        note: "December 2026 Ch. 42 district-court settlement conference exhibit (§42.26(a)(3)) and Spring 2027 HCAD notice baseline (§41.43(b)(3)), sealed by a TDLR-registered commercial property tax consultant (Tex. Occ. Code Ch. 1152; paid commercial tax consulting requires TDLR registration).",
        attestation:
          "All 6 parcel roll values (subject + 5 Harris County office comparables) match 2026 HCAD certified records; consultant adjustments are explicitly badged as Inferred judgment.",
        sealerUserId: null,
        sealerName: "Grant Holloway (Senior Property Tax Consultant, TDLR Demo #00042-DEMO)",
        sealerRole: "tax_consultant",
        schemaFacts: taxNorm.schemaFacts,
        factLabels: taxNorm.factLabels,
        calcReceipts: taxCalc.calcReceipts,
        labelSummary: taxNorm.labelSummary,
        conflicts: [],
        changeSummary: null,
        sealedAtIso: taxSealedAt,
      });
      packets.set(taxPktId, {
        id: taxPktId,
        org_id: DEMO_TAX_ORG_ID,
        org_name: "Bayou Property Tax Advisors LLC",
        packet_type: "owner_review_tax",
        title: "West Loop Corporate Plaza — 2026 Tex. Tax Code §42.26 Judicial Appeal & 2027 Roll Review",
        subject_id: taxSubject,
        parcel_record_id: "par_FJ8GKHHG6WZ2G",
        property_id: "prop_energy",
        listing_id: "lst_2",
        deal_id: null,
        lease_id: null,
        status: "sent",
        current_version: 1,
        approved_version: 1,
        draft_payload_json: null,
        forwarding_allowed: true,
        requires_approval: false,
        approved_by_user_id: null,
        approved_by_name: "Grant Holloway",
        approved_at: taxV1.sealed_at,
        recall_reason: null,
        recalled_by_name: null,
        recalled_at: null,
        created_by_user_id: null,
        created_by_name: "Grant Holloway",
        created_by_role: "tax_consultant",
        archived_at: null,
        retention_until: null,
        created_at: taxV1.sealed_at,
        updated_at: "2026-12-03T11:10:00.000Z",
      });
      versions.set(taxPktId, [taxV1]);
      recipientsByHash.set(sha256Hex("demo_tax_energy_v1"), {
        id: "rcp_demo_tax_owner",
        packet_id: taxPktId,
        org_id: DEMO_TAX_ORG_ID,
        recipient_org_id: DEMO_OWNER_ORG_ID,
        recipient_name: "Elena Rostova, Managing Principal",
        recipient_email: "elena@gulfcoastindustrial.example",
        recipient_role: "owner",
        recipient_firm: "Gulf Coast Industrial Holdings LLC",
        token_hash: sha256Hex("demo_tax_energy_v1"),
        email_otp_hash: null,
        email_otp_expires_at: null,
        email_verified_at: null,
        expires_at: futureExpiry,
        nda_required: false,
        nda_accepted_at: null,
        nda_signer_name: null,
        forwarded_from_recipient_id: null,
        status: "opened",
        sent_version: 1,
        last_version_seen: 1,
        confirmed_version: null,
        relied_version: null,
        response_json: null,
        claimed_at: null,
        created_at: taxV1.sealed_at,
        updated_at: "2026-12-03T11:10:00.000Z",
        is_demo_showcase: true,
      });
      events.set(taxPktId, [
        {
          id: "evt_demo_tax_1",
          packet_id: taxPktId,
          org_id: DEMO_TAX_ORG_ID,
          recipient_id: null,
          version: 1,
          event_kind: "sealed",
          actor_name: "Grant Holloway (TDLR Demo #00042-DEMO — Bayou Property Tax Advisors LLC)",
          actor_email: null,
          actor_role: "tax_consultant",
          fact_index: null,
          detail_json: { merkle_root: taxV1.merkle_root, comparables_count: 5 },
          billable: false,
          created_at: taxV1.sealed_at,
        },
        {
          id: "evt_demo_tax_2",
          packet_id: taxPktId,
          org_id: DEMO_TAX_ORG_ID,
          recipient_id: "rcp_demo_tax_owner",
          version: 1,
          event_kind: "opened",
          actor_name: "Elena Rostova, Managing Principal — Gulf Coast Industrial Holdings LLC",
          actor_email: null,
          actor_role: "owner",
          fact_index: null,
          detail_json: { note: "Reviewed 5-comp §42.26 appeal grid ahead of settlement conference." },
          billable: false,
          created_at: "2026-12-03T11:10:00.000Z",
        },
      ]);

      return { packets, versions, recipientsByHash, events };
    })();
  }
  return cachedDemoShowcasePromise;
}

/**
 * Persists the 3 showcase packets into PostgreSQL `ON CONFLICT DO NOTHING` once so that
 * their sealed timestamps, Merkle roots, and Ed25519 signatures are stored permanently in
 * Cloud SQL and NEVER regenerated or rewritten across server restarts ("Seal once, never rewrite").
 */
async function ensureDemoShowcasePersisted(pool: DbPool): Promise<void> {
  if (!demoShowcasePersistedPromise) {
    demoShowcasePersistedPromise = (async () => {
      const bundle = await getDemoShowcaseBundle();
      for (const pkt of bundle.packets.values()) {
        await withOrg(pool, pkt.org_id, async (db) => {
          const exists = await db.query<{ cnt: number }>(
            "SELECT count(*)::int AS cnt FROM app.packets WHERE id = $1",
            [pkt.id],
          );
          if ((exists.rows[0]?.cnt ?? 0) > 0) return;

          await db.query(
            `INSERT INTO app.packets (
               id, org_id, org_name, packet_type, title, subject_id, parcel_record_id,
               property_id, listing_id, deal_id, lease_id, status, current_version, approved_version,
               draft_payload_json, forwarding_allowed, requires_approval,
               approved_by_user_id, approved_by_name, approved_at,
               created_by_user_id, created_by_name, created_by_role, created_at, updated_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NULL,$15,$16,NULL,$17,$18,NULL,$19,$20,$21,$22)
             ON CONFLICT (id) DO NOTHING`,
            [
              pkt.id,
              pkt.org_id,
              pkt.org_name,
              pkt.packet_type,
              pkt.title,
              pkt.subject_id,
              pkt.parcel_record_id,
              pkt.property_id,
              pkt.listing_id,
              pkt.deal_id,
              pkt.lease_id,
              pkt.status,
              pkt.current_version,
              pkt.approved_version,
              pkt.forwarding_allowed,
              pkt.requires_approval,
              pkt.approved_by_name,
              pkt.approved_at,
              pkt.created_by_name,
              pkt.created_by_role,
              pkt.created_at,
              pkt.updated_at,
            ],
          );

          for (const ver of bundle.versions.get(pkt.id) ?? []) {
            await db.query(
              `INSERT INTO app.packet_versions (
                 id, packet_id, org_id, version, purpose_code, purpose_text, as_of_date,
                 note, attestation, facts_json, fact_labels_json, calc_receipts_json,
                 label_summary_json, conflicts_json, change_summary_json, fact_package_json,
                 merkle_root, package_digest, envelope_json, envelope_digest, signature_json,
                 sealed_by_user_id, sealed_by_name, sealed_by_role, sealed_at
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NULL,$22,$23,$24)
               ON CONFLICT (id) DO NOTHING`,
              [
                ver.id,
                ver.packet_id,
                ver.org_id,
                ver.version,
                ver.purpose_code,
                ver.purpose_text,
                ver.as_of_date,
                ver.note,
                ver.attestation,
                JSON.stringify(ver.facts_json),
                JSON.stringify(ver.fact_labels_json),
                JSON.stringify(ver.calc_receipts_json),
                JSON.stringify(ver.label_summary_json),
                JSON.stringify(ver.conflicts_json),
                ver.change_summary_json ? JSON.stringify(ver.change_summary_json) : null,
                JSON.stringify(ver.fact_package_json),
                ver.merkle_root,
                ver.package_digest,
                JSON.stringify(ver.envelope_json),
                ver.envelope_digest,
                JSON.stringify(ver.signature_json),
                ver.sealed_by_name,
                ver.sealed_by_role,
                ver.sealed_at,
              ],
            );
          }

          for (const rcp of bundle.recipientsByHash.values()) {
            if (rcp.packet_id !== pkt.id) continue;
            await db.query(
              `INSERT INTO app.packet_recipients (
                 id, packet_id, org_id, recipient_org_id, recipient_name, recipient_email,
                 recipient_role, recipient_firm, token_hash, email_verified_at, expires_at,
                 nda_required, status, sent_version, last_version_seen, confirmed_version,
                 created_at, updated_at
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
               ON CONFLICT (id) DO NOTHING`,
              [
                rcp.id,
                rcp.packet_id,
                rcp.org_id,
                rcp.recipient_org_id,
                rcp.recipient_name,
                rcp.recipient_email,
                rcp.recipient_role,
                rcp.recipient_firm,
                rcp.token_hash,
                rcp.email_verified_at,
                rcp.expires_at,
                rcp.nda_required,
                rcp.status,
                rcp.sent_version,
                rcp.last_version_seen,
                rcp.confirmed_version,
                rcp.created_at,
                rcp.updated_at,
              ],
            );
          }

          for (const ev of bundle.events.get(pkt.id) ?? []) {
            await db.query(
              `INSERT INTO app.packet_events (
                 id, packet_id, org_id, recipient_id, version, event_kind,
                 actor_name, actor_email, actor_role, fact_index, detail_json, billable, created_at
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
               ON CONFLICT (id) DO NOTHING`,
              [
                ev.id,
                ev.packet_id,
                ev.org_id,
                ev.recipient_id,
                ev.version,
                ev.event_kind,
                ev.actor_name,
                ev.actor_email,
                ev.actor_role,
                ev.fact_index,
                JSON.stringify(ev.detail_json),
                ev.billable,
                ev.created_at,
              ],
            );
          }
        }).catch(() => {
          // If DEMO_TAX_ORG_ID is not yet migrated in app.organizations, falls back cleanly until migration runs
        });
      }
    })().catch(() => {
      demoShowcasePersistedPromise = null;
    });
  }
  return demoShowcasePersistedPromise;
}

// ============================================================================
// IN-MEMORY STORE FOR UNIT TESTS (`appPool === null`)
// ============================================================================

const memPackets = new Map<string, PacketRecord>();
const memPacketVersions = new Map<string, SealedVersionRecord[]>();
const memPacketRecipients = new Map<string, PacketRecipientRecord>();
const memPacketEvents = new Map<string, PacketEventRecord[]>();

function appendMemEvent(evt: PacketEventRecord): void {
  const list = memPacketEvents.get(evt.packet_id) ?? [];
  // Append-only: freeze object so tests verify immutability in memory too
  list.push(Object.freeze({ ...evt }));
  memPacketEvents.set(evt.packet_id, list);
}

function appendMemVersion(ver: SealedVersionRecord): void {
  const list = memPacketVersions.get(ver.packet_id) ?? [];
  if (list.some((v) => v.version === ver.version)) {
    throw new Error(`Immutable violation: packet_version (${ver.packet_id}, v${ver.version}) already exists`);
  }
  list.push(Object.freeze({ ...ver }));
  memPacketVersions.set(ver.packet_id, list);
}

function resolveMemTokenPayload(
  pkt: PacketRecord,
  rcp: PacketRecipientRecord,
  allVersions: SealedVersionRecord[],
  allEvents: PacketEventRecord[],
) {
  if (pkt.archived_at || pkt.approved_version < 1) {
    return null;
  }
  if (rcp.status === "revoked") {
    return { error: "revoked", title: pkt.title, org_name: pkt.org_name };
  }
  if (new Date(rcp.expires_at).getTime() < Date.now()) {
    return { error: "expired", title: pkt.title, org_name: pkt.org_name, expired_at: rcp.expires_at };
  }
  const latest = allVersions.find((v) => v.version === pkt.approved_version);
  if (!latest) return null;

  const ndaLocked = Boolean(rcp.nda_required && !rcp.nda_accepted_at);
  const scopedEvents = allEvents
    .filter(
      (e) =>
        (e.version === null || e.version <= pkt.approved_version) &&
        (e.recipient_id === rcp.id ||
          ["sealed", "updated", "recalled"].includes(e.event_kind) ||
          (pkt.packet_type === "estoppel" && ["confirmed", "disputed"].includes(e.event_kind))),
    )
    .map((e) => ({
      id: e.id,
      version: e.version,
      event_kind: e.event_kind,
      actor_name: e.actor_name,
      actor_role: e.actor_role,
      fact_index: e.fact_index,
      detail: ndaLocked ? {} : e.detail_json,
      created_at: e.created_at,
    }));

  const tenantConfirmations =
    pkt.packet_type === "estoppel" && !ndaLocked
      ? allEvents
          .filter(
            (e) =>
              (e.version === null || e.version <= pkt.approved_version) &&
              ["confirmed", "disputed"].includes(e.event_kind),
          )
          .map((e) => ({
            version: e.version,
            event_kind: e.event_kind,
            actor_name: e.actor_name,
            fact_index: e.fact_index,
            detail: e.detail_json,
            created_at: e.created_at,
          }))
      : [];

  return {
    is_demo_showcase: Boolean(rcp.is_demo_showcase),
    packet: {
      id: pkt.id,
      org_id: pkt.org_id,
      org_name: pkt.org_name,
      packet_type: pkt.packet_type,
      title: pkt.title,
      subject_id: pkt.subject_id,
      parcel_record_id: pkt.parcel_record_id,
      status: pkt.status === "recalled" ? "recalled" : "sent",
      current_version: pkt.approved_version,
      forwarding_allowed: pkt.forwarding_allowed && !rcp.nda_required,
      recall_reason: pkt.recall_reason,
      recalled_by_name: pkt.recalled_by_name,
      recalled_at: pkt.recalled_at,
    },
    recipient: {
      id: rcp.id,
      recipient_name: rcp.recipient_name,
      recipient_email_masked: maskEmail(rcp.recipient_email),
      recipient_role: rcp.recipient_role,
      recipient_firm: rcp.recipient_firm,
      nda_required: rcp.nda_required,
      nda_accepted_at: rcp.nda_accepted_at,
      nda_signer_name: rcp.nda_signer_name,
      email_verified: Boolean(rcp.email_verified_at),
      expires_at: rcp.expires_at,
      status: rcp.status,
      sent_version: rcp.sent_version,
      last_version_seen: rcp.last_version_seen,
      confirmed_version: rcp.confirmed_version,
      relied_version: rcp.relied_version,
      updated_since_last_open: Boolean(rcp.last_version_seen !== null && pkt.approved_version > rcp.last_version_seen),
      reliance_superseded: Boolean(rcp.relied_version !== null && pkt.approved_version > rcp.relied_version),
      response: rcp.response_json,
    },
    nda_locked: ndaLocked,
    version: {
      version: latest.version,
      purpose_code: latest.purpose_code,
      purpose_text: latest.purpose_text,
      as_of_date: latest.as_of_date,
      merkle_root: latest.merkle_root,
      package_digest: latest.package_digest,
      envelope_digest: latest.envelope_digest,
      signature: latest.signature_json,
      label_summary: latest.label_summary_json,
      sealed_by_name: latest.sealed_by_name,
      sealed_by_role: latest.sealed_by_role,
      sealed_at: latest.sealed_at,
      note: ndaLocked ? null : latest.note,
      attestation: ndaLocked ? null : latest.attestation,
      facts: ndaLocked ? null : latest.facts_json,
      fact_labels: ndaLocked ? null : latest.fact_labels_json,
      calc_receipts: ndaLocked ? null : latest.calc_receipts_json,
      change_summary: ndaLocked ? null : latest.change_summary_json,
      fact_package: ndaLocked ? null : latest.fact_package_json,
      envelope: ndaLocked ? null : latest.envelope_json,
    },
    versions_history: allVersions
      .filter((pv) => pv.version <= pkt.approved_version)
      .sort((a, b) => b.version - a.version)
      .map((pv) => ({
        version: pv.version,
        as_of_date: pv.as_of_date,
        merkle_root: pv.merkle_root,
        package_digest: pv.package_digest,
        envelope_digest: pv.envelope_digest,
        sealed_by_name: pv.sealed_by_name,
        sealed_at: pv.sealed_at,
        change_summary: ndaLocked ? null : pv.change_summary_json,
      })),
    events: scopedEvents,
    tenant_confirmations: tenantConfirmations,
  };
}

// ============================================================================
// ROUTE FACTORY
// ============================================================================

export function createPacketRoutes(opts: {
  appPool: DbPool | null;
  firebaseProjectId?: string;
  testBypassAuth?: AuthContext;
  allowDemoWrites?: boolean;
}) {
  if (opts.appPool) {
    activePacketKeystorePool = opts.appPool;
  }
  const r = new Hono();

  const resolveCtx = async (c: { req: { raw: Request } }): Promise<WorkspaceRequestContext> => {
    const brokerCtx = await resolveWorkspaceContext(c.req.raw, opts.appPool, {
      kind: "broker",
      firebaseProjectId: opts.firebaseProjectId,
      testBypassAuth: opts.testBypassAuth,
    });
    return brokerCtx;
  };

  /** Public Ed25519 Seal Verification Keys (Per-Organization Sender Keys + Root Registry) & Purpose Templates. */
  r.get("/public-key", async (c) => {
    const requestedOrgId = c.req.query("org_id")?.trim() || null;
    const signer = await getPacketSigner(requestedOrgId);
    const [brokerKey, ownerKey, taxKey] = await Promise.all([
      getPacketSigner(DEMO_BROKER_ORG_ID),
      getPacketSigner(DEMO_OWNER_ORG_ID),
      getPacketSigner(DEMO_TAX_ORG_ID),
    ]);
    return c.json({
      ok: true,
      algorithm: "Ed25519",
      signing_model: "sender_organization_keypair",
      key_id: signer.keyId,
      org_id: signer.orgId,
      public_key: signer.publicKeyB64Url,
      sender_organization_keys: [
        {
          org_id: DEMO_BROKER_ORG_ID,
          org_name: "Bayou Commercial Partners",
          key_id: brokerKey.keyId,
          public_key: brokerKey.publicKeyB64Url,
        },
        {
          org_id: DEMO_OWNER_ORG_ID,
          org_name: "Gulf Coast Industrial Holdings LLC",
          key_id: ownerKey.keyId,
          public_key: ownerKey.publicKeyB64Url,
        },
        {
          org_id: DEMO_TAX_ORG_ID,
          org_name: "Bayou Property Tax Advisors LLC",
          key_id: taxKey.keyId,
          public_key: taxKey.publicKeyB64Url,
        },
      ],
      package_signing_prefix: "factlot.fact_package.v1:",
      envelope_signing_prefix: ENVELOPE_SIGNING_PREFIX,
      purpose_templates: PACKET_PURPOSE_TEMPLATES,
      honest_labels: HONEST_LABEL_DISPLAY,
      demo_showcase_links: [
        {
          token: "demo_pitch_portway_v1",
          url: "/p/demo_pitch_portway_v1",
          browser_url: "/packet.html?t=demo_pitch_portway_v1",
          verify_seal_url: "/packet.html?verify=pkt_demo_pitch_portway&v=1",
          packet_type: "listing_pitch",
          title: "Portway Logistics Center — Exclusive Disposition Listing Pitch & BPO ($23.04M)",
        },
        {
          token: "demo_estoppel_sabine_v1",
          url: "/p/demo_estoppel_sabine_v1",
          browser_url: "/packet.html?t=demo_estoppel_sabine_v1",
          verify_seal_url: "/packet.html?verify=pkt_demo_estoppel_sabine&v=2",
          packet_type: "estoppel",
          title: "Sabine River Industrial Supply — Suite 100 Tenant Lease Estoppel (v1 -> v2 Diff)",
        },
        {
          token: "demo_tax_energy_v1",
          url: "/p/demo_tax_energy_v1",
          browser_url: "/packet.html?t=demo_tax_energy_v1",
          verify_seal_url: "/packet.html?verify=pkt_demo_tax_energy&v=1",
          packet_type: "owner_review_tax",
          title: "West Loop Corporate Plaza — 2026 Tex. Tax Code §42.26 Judicial Appeal & 2027 Roll Review",
        },
      ],
    });
  });

  /**
   * Token-Free Public Seal Verification (`GET /verify-seal/:packetId/:version?`).
   * Used by PDF print footers and QR/seal fingerprints so third parties can verify cryptographic
   * seal integrity (Merkle root, package/envelope SHA-256 digests, and sender organization's
   * Ed25519 signatures) WITHOUT exposing any recipient `?t=` capability token or confidential facts!
   */
  const handleVerifySeal = async (packetIdRaw: string, versionRaw?: string) => {
    const packetId = String(packetIdRaw ?? "").trim();
    const requestedVer = versionRaw ? Number(versionRaw) : null;
    if (!packetId) return null;

    // 1. Check showcase bundle first
    const demoBundle = await getDemoShowcaseBundle();
    if (demoBundle.packets.has(packetId)) {
      const pkt = demoBundle.packets.get(packetId)!;
      const vers = demoBundle.versions.get(packetId) ?? [];
      const ver = requestedVer ? vers.find((v) => v.version === requestedVer) : vers[vers.length - 1];
      if (!ver) return null;
      const evts = demoBundle.events.get(packetId) ?? [];
      const chained = attachAuditHashChainToPayload({ packet: { id: pkt.id }, events: evts }) as {
        audit_chain?: { head?: string; count?: number; monotonic?: boolean };
      };
      return { pkt, ver, auditChain: chained.audit_chain ?? null };
    }

    // 2. Check in-memory unit-test store
    if (!opts.appPool) {
      const pkt = memPackets.get(packetId);
      if (!pkt || pkt.archived_at) return null;
      const vers = memPacketVersions.get(packetId) ?? [];
      const ver = requestedVer ? vers.find((v) => v.version === requestedVer) : vers[vers.length - 1];
      if (!ver) return null;
      const evts = memPacketEvents.get(packetId) ?? [];
      const chained = attachAuditHashChainToPayload({ packet: { id: pkt.id }, events: evts }) as {
        audit_chain?: { head?: string; count?: number; monotonic?: boolean };
      };
      return { pkt, ver, auditChain: chained.audit_chain ?? null };
    }

    // 3. Check PostgreSQL via SECURITY DEFINER seal-metadata lookup (fallback to Showcase ensure if needed)
    await ensureDemoShowcasePersisted(opts.appPool);
    try {
      const dbRes = await opts.appPool.query<{ payload: Record<string, unknown> | null }>(
        "SELECT app.verify_packet_seal_metadata($1::text, $2::int) AS payload",
        [packetId, requestedVer ?? null],
      );
      const p = dbRes.rows[0]?.payload;
      if (p && p.packet && p.version) {
        return {
          pkt: p.packet as PacketRecord,
          ver: p.version as SealedVersionRecord,
          auditChain: (p.audit_chain as { head?: string; count?: number; monotonic?: boolean } | null) ?? null,
        };
      }
    } catch {
      // If migration 0016 hasn't run yet, return null cleanly
    }
    return null;
  };

  const respondVerifySeal = async (c: { json: (data: unknown, status?: 200 | 404) => Response }, packetId: string, versionParam?: string) => {
    const hit = await handleVerifySeal(packetId, versionParam);
    if (!hit) {
      return c.json({ ok: false, error: "Sealed packet version not found." }, 404);
    }
    const { pkt, ver, auditChain } = hit;
    const senderSigner = await getPacketSigner(pkt.org_id);
    const sigObj = ver.signature_json ?? (ver as unknown as { signature?: SealedVersionRecord["signature_json"] }).signature;
    const pubKey = sigObj?.public_key || senderSigner.publicKeyB64Url;
    const pkgSig = sigObj?.package_signature as { value?: string; key_id?: string } | undefined;
    const envSig = sigObj?.envelope_signature;
    const envCheck = await verifyEnvelopeSignature(ver.envelope_digest, envSig as unknown as Record<string, unknown>, pubKey);

    let pkgSigValid = false;
    if (pkgSig?.value) {
      const pubBytes = fromBase64url(pubKey);
      const sigBytes = fromBase64url(pkgSig.value);
      if (pubBytes?.length === 32 && sigBytes?.length === 64) {
        const key = await globalThis.crypto.subtle.importKey("raw", pubBytes as BufferSource, { name: "Ed25519" }, false, ["verify"]);
        pkgSigValid = await globalThis.crypto.subtle.verify(
          { name: "Ed25519" },
          key,
          sigBytes as BufferSource,
          new TextEncoder().encode(`factlot.fact_package.v1:${ver.package_digest}`),
        );
      }
    }

    return c.json({
      ok: true,
      mode: "public_seal_certificate",
      capability_token_exposed: false,
      confidential_facts_included: false,
      signature_valid: Boolean(pkgSigValid && envCheck.valid),
      packet: {
        id: pkt.id,
        org_id: pkt.org_id,
        org_name: pkt.org_name,
        packet_type: pkt.packet_type,
        title: pkt.title,
        subject_id: pkt.subject_id,
        status: pkt.status,
        current_version: pkt.current_version,
        recall_reason: pkt.recall_reason ?? null,
        recalled_at: pkt.recalled_at ?? null,
      },
      seal: {
        version: ver.version,
        as_of_date: ver.as_of_date,
        sealed_at: ver.sealed_at,
        sealed_by_name: ver.sealed_by_name,
        sealed_by_role: ver.sealed_by_role,
        merkle_root: ver.merkle_root,
        package_digest: ver.package_digest,
        envelope_digest: ver.envelope_digest,
        label_summary: ver.label_summary_json ?? (ver as unknown as { label_summary?: unknown }).label_summary ?? {},
        key_id: sigObj?.key_id ?? senderSigner.keyId,
        signer_scope: "sender_organization",
        sender_public_key: pubKey,
        package_signature: pkgSig ?? null,
        envelope_signature: envSig ?? null,
      },
      audit_chain: auditChain,
    });
  };

  r.get("/verify-seal/:packetId", (c) => respondVerifySeal(c, c.req.param("packetId")));
  r.get("/verify-seal/:packetId/:version", (c) => respondVerifySeal(c, c.req.param("packetId"), c.req.param("version")));

  /** Stateless Independent Cryptographic Verifier (verifies `fact_package`, `envelope`, and Ed25519 signatures). */
  r.post("/verify", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      fact_package?: Record<string, unknown>;
      envelope?: Record<string, unknown>;
      envelope_digest?: string;
      envelope_signature?: Record<string, unknown>;
      public_key?: string;
    };
    if (!body.fact_package || typeof body.fact_package !== "object") {
      return c.json({ ok: false, error: "fact_package object is required for verification" }, 400);
    }

    const signer = await getPacketSigner();
    const expectedKey =
      typeof body.public_key === "string" && body.public_key.trim()
        ? body.public_key.trim()
        : (body.fact_package.signature as { public_key?: string } | undefined)?.public_key ?? signer.publicKeyB64Url;

    try {
      const pkgVerification = (await verifyFactPackage({
        package: body.fact_package,
        public_key: expectedKey,
      })) as Record<string, unknown>;

      let envelopeVerification: Record<string, unknown> | null = null;
      if (body.envelope && typeof body.envelope === "object") {
        const recomputedEnvelopeDigest = sha256Hex(canonicalJson(body.envelope));
        const digestMatches =
          !body.envelope_digest || body.envelope_digest === recomputedEnvelopeDigest;
        const pkgIntegrity = pkgVerification.integrity as { merkle_root?: string; digest?: string };
        const bindsToPackage =
          body.envelope.fact_package_merkle_root === pkgIntegrity?.merkle_root &&
          body.envelope.fact_package_digest === pkgIntegrity?.digest;
        const sigCheck = body.envelope_signature
          ? await verifyEnvelopeSignature(recomputedEnvelopeDigest, body.envelope_signature, expectedKey)
          : { valid: true, reason: "No envelope_signature supplied; digest checked only" };

        envelopeVerification = {
          valid: Boolean(digestMatches && bindsToPackage && sigCheck.valid),
          recomputed_digest: recomputedEnvelopeDigest,
          digest_matches: digestMatches,
          bound_to_fact_package: bindsToPackage,
          signature: sigCheck,
        };
      }

      const overallValid =
        Boolean(pkgVerification.valid) &&
        (envelopeVerification === null || Boolean(envelopeVerification.valid));

      return c.json({
        ok: true,
        valid: overallValid,
        fact_package_verification: pkgVerification,
        envelope_verification: envelopeVerification,
      });
    } catch (err) {
      return c.json(
        {
          ok: true,
          valid: false,
          error: err instanceof Error ? err.message : "Package failed cryptographic validation",
        },
        200,
      );
    }
  });

  /** List firm's Sent / Draft Packets + showcase packets in demo mode. */
  r.get("/", async (c) => {
    const ctx = await resolveCtx(c);
    const demoBundle = await getDemoShowcaseBundle();
    const showcaseList = [...demoBundle.packets.values()].map((p) => {
      const vers = demoBundle.versions.get(p.id) ?? [];
      const latest = vers[vers.length - 1];
      return {
        ...p,
        is_demo_showcase: true,
        merkle_root: latest?.merkle_root ?? null,
        envelope_digest: latest?.envelope_digest ?? null,
        label_summary: latest?.label_summary_json ?? null,
        demo_share_url:
          p.id === "pkt_demo_pitch_portway"
            ? "/packet.html?t=demo_pitch_portway_v1"
            : p.id === "pkt_demo_estoppel_sabine"
              ? "/packet.html?t=demo_estoppel_sabine_v1"
              : "/packet.html?t=demo_tax_energy_v1",
      };
    });

    if (ctx.isDemo && !opts.allowDemoWrites) {
      if (opts.appPool) await ensureDemoShowcasePersisted(opts.appPool);
      // Outbound threads: show packets sealed/sent BY this firm (never duplicate received counterparty packets)
      const outboundOnly = showcaseList.filter((p) => p.org_id === ctx.orgId);
      return c.json({
        ok: true,
        role: ctx.role,
        is_demo: true,
        packets: outboundOnly.length > 0 ? outboundOnly : showcaseList.slice(0, 1),
      });
    }

    const readGuard = guardWorkspaceRead(ctx, {
      requiredPermission: "packet.draft",
      allowedRoles: ["broker", "agent", "assistant", "owner", "pm", "tax_consultant"],
      surfaceLabel: "Workspace Packet Threads",
    });
    if (!readGuard.ok) return c.json(readGuard.body, readGuard.status);

    if (!opts.appPool) {
      const rows = [...memPackets.values()]
        .filter((p) => p.org_id === ctx.orgId && !p.archived_at)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((p) => {
          const vers = memPacketVersions.get(p.id) ?? [];
          const latest = vers[vers.length - 1];
          const rcps = [...memPacketRecipients.values()].filter((x) => x.packet_id === p.id);
          return {
            ...p,
            merkle_root: latest?.merkle_root ?? null,
            envelope_digest: latest?.envelope_digest ?? null,
            label_summary: latest?.label_summary_json ?? null,
            recipient_count: rcps.length,
          };
        });
      return c.json({ ok: true, role: ctx.role, is_demo: ctx.isDemo, packets: rows });
    }

    const rows = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query(
        `SELECT p.*,
                pv.merkle_root,
                pv.envelope_digest,
                pv.label_summary_json AS label_summary,
                pv.purpose_text,
                (SELECT count(*)::int FROM app.packet_recipients r WHERE r.packet_id = p.id AND r.status <> 'revoked') AS recipient_count
           FROM app.packets p
           LEFT JOIN app.packet_versions pv
             ON pv.packet_id = p.id AND pv.version = p.current_version
          WHERE p.archived_at IS NULL
          ORDER BY p.created_at DESC
          LIMIT 100`,
      );
      return res.rows;
    });

    return c.json({
      ok: true,
      role: ctx.role,
      is_demo: ctx.isDemo,
      packets: rows,
    });
  });

  /** Firm Packet Inbox — received packets addressed to caller's org or verified email (strictly isolated!). */
  r.get("/inbox", async (c) => {
    const ctx = await resolveCtx(c);
    if (ctx.isDemo && !opts.allowDemoWrites) {
      if (opts.appPool) await ensureDemoShowcasePersisted(opts.appPool);
      const demoBundle = await getDemoShowcaseBundle();
      // Firm Inbox: strictly show counterparty packets sent BY OTHER firms (never show a firm's own outbound pitch as received!)
      const items = [...demoBundle.packets.values()]
        .filter((p) => p.org_id !== ctx.orgId)
        .map((p) => {
          const latest = (demoBundle.versions.get(p.id) ?? []).slice(-1)[0]!;
          return {
            packet_id: p.id,
            sender_org_name: p.org_name,
            packet_type: p.packet_type,
            title: p.title,
            subject_id: p.subject_id,
            current_version: p.current_version,
            packet_status: p.status,
            purpose_text: latest.purpose_text,
            as_of_date: latest.as_of_date,
            merkle_root: latest.merkle_root,
            envelope_digest: latest.envelope_digest,
            label_summary: latest.label_summary_json,
            demo_open_url:
              p.id === "pkt_demo_pitch_portway"
                ? "/packet.html?t=demo_pitch_portway_v1"
                : p.id === "pkt_demo_estoppel_sabine"
                  ? "/packet.html?t=demo_estoppel_sabine_v1"
                  : "/packet.html?t=demo_tax_energy_v1",
          };
        });
      return c.json({ ok: true, role: ctx.role, is_demo: true, inbox: items });
    }

    const callerEmail = (ctx.email ?? "").trim().toLowerCase();
    const allowVerifiedEmailMatch = ctx.emailVerified === true && callerEmail.length >= 3;
    if (!opts.appPool) {
      const items = [...memPacketRecipients.values()]
        .filter(
          (rcp) =>
            rcp.status !== "revoked" &&
            (rcp.recipient_org_id === ctx.orgId ||
              (allowVerifiedEmailMatch && rcp.recipient_email.toLowerCase() === callerEmail)),
        )
        .map((rcp) => {
          const p = memPackets.get(rcp.packet_id);
          if (!p || p.archived_at || p.approved_version < 1) return null;
          const latest = (memPacketVersions.get(p.id) ?? []).find((v) => v.version === p.approved_version);
          return {
            recipient_id: rcp.id,
            packet_id: p.id,
            sender_org_name: p.org_name,
            packet_type: p.packet_type,
            title: p.title,
            subject_id: p.subject_id,
            parcel_record_id: p.parcel_record_id,
            current_version: p.approved_version,
            packet_status: p.status === "recalled" ? "recalled" : "sent",
            recipient_name: rcp.recipient_name,
            recipient_role: rcp.recipient_role,
            recipient_status: rcp.status,
            nda_required: rcp.nda_required,
            nda_accepted_at: rcp.nda_accepted_at,
            confirmed_version: rcp.confirmed_version,
            relied_version: rcp.relied_version,
            reliance_superseded: Boolean(rcp.relied_version !== null && p.approved_version > rcp.relied_version),
            purpose_text: latest?.purpose_text ?? null,
            as_of_date: latest?.as_of_date ?? null,
            merkle_root: latest?.merkle_root ?? null,
            envelope_digest: latest?.envelope_digest ?? null,
            label_summary: latest?.label_summary_json ?? null,
            expires_at: rcp.expires_at,
            received_at: rcp.created_at,
          };
        })
        .filter(Boolean);
      return c.json({ ok: true, role: ctx.role, inbox: items });
    }

    const items = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<{ inbox: unknown[] }>(
        "SELECT app.list_packet_inbox($1::uuid, $2::uuid, $3::text, $4::boolean) AS inbox",
        [ctx.orgId, ctx.userId, callerEmail, Boolean(ctx.emailVerified)],
      );
      return res.rows[0]?.inbox ?? [];
    });

    return c.json({ ok: true, role: ctx.role, inbox: items });
  });

  /** Claim packets addressed to the signed-in user's verified email into their active workspace Inbox (D8). */
  r.post("/inbox/claim", async (c) => {
    const ctx = await resolveCtx(c);
    const guard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      actionLabel: "claim packets into firm inbox",
    });
    if (!guard.ok) return c.json(guard.body, guard.status);
    const callerEmail = (ctx.email ?? "").trim().toLowerCase();
    if (!callerEmail || !callerEmail.includes("@")) {
      return c.json({ ok: false, error: "Authenticated user email is required to claim packets." }, 400);
    }
    if (ctx.emailVerified !== true) {
      return c.json(
        {
          ok: false,
          code: "EMAIL_NOT_VERIFIED",
          error: "Your account email must be verified before claiming cross-firm packets into this workspace inbox.",
        },
        403,
      );
    }

    if (!opts.appPool) {
      let claimed = 0;
      for (const rcp of memPacketRecipients.values()) {
        if (!rcp.recipient_org_id && rcp.status !== "revoked" && rcp.recipient_email.toLowerCase() === callerEmail) {
          rcp.recipient_org_id = ctx.orgId;
          rcp.claimed_at = new Date().toISOString();
          rcp.email_verified_at = rcp.email_verified_at ?? rcp.claimed_at;
          claimed += 1;
        }
      }
      return c.json({ ok: true, claimed_count: claimed, email: callerEmail });
    }

    const claimed = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const res = await db.query<{ cnt: number }>(
        "SELECT app.claim_packets_by_verified_email($1::uuid, $2::uuid, $3::text, $4::boolean) AS cnt",
        [ctx.orgId, ctx.userId, callerEmail, Boolean(ctx.emailVerified)],
      );
      return Number(res.rows[0]?.cnt ?? 0);
    });
    return c.json({ ok: true, claimed_count: claimed, email: callerEmail });
  });

  /**
   * Create a FactLot Packet (as `draft` or immediately `seal_now: true`).
   * Enforces:
   *  - 10-role `PACKET_ROLE_MATRIX` (`draft` + `seal` if `seal_now`)
   *  - Zero invented defaults
   *  - Single-tenant scope on `estoppel`
   *  - Verbatim 22 TAC §535.17 TREC BPO statement on `listing_pitch` + compliance copy guard
   *  - Same-firm cross-purpose value conflict detection (Red Team D10)
   */
  r.post("/", async (c) => {
    const ctx = await resolveCtx(c);
    const b = (await c.req.json().catch(() => ({}))) as {
      packet_type?: string;
      title?: string;
      subject_id?: string;
      parcel_record_id?: string;
      property_id?: string;
      listing_id?: string;
      deal_id?: string;
      lease_id?: string;
      as_of_date?: string;
      purpose_text?: string;
      note?: string;
      attestation?: string;
      facts?: PacketFactInput[];
      calc_input?: Record<string, unknown>;
      forwarding_allowed?: boolean;
      seal_now?: boolean;
      acknowledge_conflicts?: boolean;
      is_texas_subject?: boolean;
    };

    const packetType = String(b.packet_type ?? "").trim() as PacketType;
    if (!(PACKET_TYPES as readonly string[]).includes(packetType)) {
      return c.json(
        {
          ok: false,
          code: "INVALID_PACKET_TYPE",
          error: `packet_type must be one of: ${PACKET_TYPES.join(", ")}`,
        },
        400,
      );
    }

    const draftGuard = guardPacketAction(ctx, packetType, "draft", { allowDemoWrites: opts.allowDemoWrites });
    if (!draftGuard.ok) return c.json(draftGuard.body, draftGuard.status);

    const sealNow = Boolean(b.seal_now);
    if (sealNow) {
      const sealGuard = guardPacketAction(ctx, packetType, "seal", { allowDemoWrites: opts.allowDemoWrites });
      if (!sealGuard.ok) return c.json(sealGuard.body, sealGuard.status);
    }

    const title = String(b.title ?? "").trim();
    if (title.length < 3) {
      return c.json({ ok: false, code: "MISSING_TITLE", error: "Packet title is required (min 3 characters)." }, 400);
    }

    const subjectId = String(b.subject_id ?? b.lease_id ?? b.parcel_record_id ?? b.property_id ?? "").trim();
    if (!subjectId) {
      return c.json(
        {
          ok: false,
          code: "MISSING_SUBJECT_ID",
          error: "subject_id (or lease_id / parcel_record_id / property_id) is required.",
        },
        400,
      );
    }

    // Single-tenant Estoppel rule (Red Team F11): never allow multi-tenant rent rolls inside an estoppel packet!
    if (packetType === "estoppel") {
      const rawFacts = Array.isArray(b.facts) ? b.facts : [];
      const tenantMentions = rawFacts.filter((f) => /\bco-?tenant|\ball tenants\b|\bbuilding rent roll\b/i.test(`${f?.label ?? ""} ${String(f?.value ?? "")}`));
      if (tenantMentions.length > 0) {
        return c.json(
          {
            ok: false,
            code: "MULTI_TENANT_ESTOPPEL_FORBIDDEN",
            error: "An Estoppel Packet is scoped strictly to ONE tenant lease. Use a Rent Roll Packet for multi-tenant occupancy.",
          },
          400,
        );
      }
    }

    const asOfDate = /^\d{4}-\d{2}-\d{2}$/.test(String(b.as_of_date ?? ""))
      ? String(b.as_of_date)
      : new Date().toISOString().slice(0, 10);

    // Ensure verbatim TREC BPO/CMA statement on listing_pitch or broker/agent direct-cap BPO (22 TAC §535.17(c))
    let purposeText = String(b.purpose_text ?? "").trim() || PACKET_PURPOSE_TEMPLATES[packetType];
    const needsTrecBpo =
      packetType === "listing_pitch" ||
      ((ctx.role === "broker" || ctx.role === "agent") && Boolean(b.calc_input && typeof b.calc_input === "object" && b.calc_input.direct_cap));
    if (needsTrecBpo && !purposeText.includes(TREC_BPO_CMA_STATEMENT)) {
      purposeText = `${purposeText} ${TREC_BPO_CMA_STATEMENT}`.trim();
    }

    const note = String(b.note ?? "").trim();
    const actorName = ctxActorName(ctx, "Authorized Signer");
    const attestation =
      String(b.attestation ?? "").trim() ||
      `Sealed on FactLot by ${actorName} (${ctx.role}) on behalf of ${ctxOrgName(ctx)}. Every fact carries its stated provenance label and source citation.`;

    // Run Texas compliance guardrail on purpose + note + attestation
    const guardCheck = evaluateCopyGuard(`${purposeText}\n${note}\n${attestation}`, {
      role: ctx.role,
      surface: "packet_envelope",
      isTexasTax: packetType === "owner_review_tax" || packetType === "tax_evidence",
      hasTrecBpoNotice: purposeText.includes(TREC_BPO_CMA_STATEMENT),
    });
    if (!guardCheck.allowed) {
      return c.json(
        {
          ok: false,
          code: "COMPLIANCE_GUARD_BLOCKED",
          error: guardCheck.issues.map((i) => i.message).join("; "),
          issues: guardCheck.issues,
        },
        422,
      );
    }

    const { calcReceipts, derivedFacts } = runOptionalPacketCalculators(b.calc_input, asOfDate);
    const combinedFacts = [...(Array.isArray(b.facts) ? b.facts : []), ...derivedFacts];
    const isTexasSubject =
      subjectId.includes("us-tx") ||
      subjectId.includes("48201") ||
      subjectId.startsWith("par_") ||
      !subjectId.includes("fl:parcel:us-");

    // Validate facts immediately even for drafts when provided, and require facts when sealing!
    let normalized: ReturnType<typeof normalizeAndValidatePacketFacts> | null = null;
    if (sealNow || combinedFacts.length > 0) {
      normalized = normalizeAndValidatePacketFacts({
        rawFacts: combinedFacts,
        subjectId,
        asOfDate,
        sealedAtIso: new Date().toISOString(),
        sealerName: actorName,
        isTexasSubject,
      });
      if (!normalized.ok) {
        return c.json({ ok: false, code: normalized.code, error: normalized.error }, 400);
      }
    }

    // Product-Level Parcel Match & Public-Record Roll Gate:
    // Blocks sealing if `parcel_record_id` does not exist in `cre_record` or if any `public_record`
    // HCAD assessed value / building SF fact on the subject contradicts the official county roll!
    if (sealNow && b.parcel_record_id && normalized && normalized.ok) {
      const parcelCheck = await verifyPacketParcelIntegrity(
        {
          parcelRecordId: b.parcel_record_id,
          subjectUrn: normalizeSubjectUrn(undefined, subjectId),
          facts: normalized.factLabels.map((fl) => ({
            subject: fl.subject,
            label: fl.label,
            predicate: fl.predicate,
            value: fl.value,
            honest_label: fl.honest_label,
            source_citation: fl.source_citation,
          })),
        },
        { allowOfflineFixture: !opts.appPool },
      );
      if (!parcelCheck.ok) {
        return c.json({ ok: false, code: parcelCheck.code, error: parcelCheck.error }, 422);
      }
      if (parcelCheck.parcel) {
        const cleanHex = parcelCheck.parcel.capture_digest.replace(/^sha256:/, "");
        for (const sf of normalized.schemaFacts) {
          const prov = sf.provenance as { method?: string; sources?: Array<Record<string, unknown>> } | undefined;
          if (prov?.method === "public_record" && Array.isArray(prov.sources) && prov.sources[0] && !prov.sources[0].sha256) {
            prov.sources[0].sha256 = cleanHex;
          }
        }
      }
    }

    // Cross-purpose same-firm value conflict check (Red Team D10: high listing_pitch/offering_package vs low owner_review_tax/tax_evidence)
    const conflicts: PacketConflictWarning[] = [];
    if (normalized && normalized.ok) {
      const thisVal = extractHeadlineValueDollars(normalized.factLabels);
      const isHighSide = packetType === "listing_pitch" || packetType === "offering_package";
      const isTaxSide = packetType === "owner_review_tax" || packetType === "tax_evidence";
      if (thisVal && (isHighSide || isTaxSide)) {
        const peerTypes: PacketType[] = isHighSide
          ? ["owner_review_tax", "tax_evidence"]
          : ["listing_pitch", "offering_package"];
        let peerCandidates: Array<{ id: string; packet_type: PacketType; current_version: number; fact_labels: NormalizedFactLabelRow[] }> = [];
        if (!opts.appPool) {
          peerCandidates = [...memPackets.values()]
            .filter(
              (p) =>
                p.org_id === ctx.orgId &&
                !p.archived_at &&
                p.status !== "recalled" &&
                p.current_version >= 1 &&
                peerTypes.includes(p.packet_type) &&
                (p.subject_id === subjectId || (b.parcel_record_id && p.parcel_record_id === b.parcel_record_id)),
            )
            .map((p) => ({
              id: p.id,
              packet_type: p.packet_type,
              current_version: p.current_version,
              fact_labels: (memPacketVersions.get(p.id) ?? []).slice(-1)[0]?.fact_labels_json ?? [],
            }));
        } else {
          peerCandidates = await withOrg(opts.appPool, ctx.orgId, async (db) => {
            const q = await db.query<{
              id: string;
              packet_type: PacketType;
              current_version: number;
              fact_labels_json: NormalizedFactLabelRow[];
            }>(
              `SELECT p.id, p.packet_type, p.current_version, pv.fact_labels_json
                 FROM app.packets p
                 JOIN app.packet_versions pv ON pv.packet_id = p.id AND pv.version = p.current_version
                WHERE p.archived_at IS NULL
                  AND p.status <> 'recalled'
                  AND p.packet_type = ANY($1::text[])
                  AND (p.subject_id = $2 OR ($3::text IS NOT NULL AND p.parcel_record_id = $3))`,
              [peerTypes, subjectId, b.parcel_record_id ?? null],
            );
            return q.rows.map((row) => ({
              id: row.id,
              packet_type: row.packet_type,
              current_version: row.current_version,
              fact_labels: row.fact_labels_json ?? [],
            }));
          });
        }

        for (const peer of peerCandidates) {
          const peerVal = extractHeadlineValueDollars(peer.fact_labels);
          if (!peerVal) continue;
          const divergence = Math.abs(thisVal - peerVal) / Math.min(thisVal, peerVal);
          if (divergence >= 0.15) {
            conflicts.push({
              code: "CROSS_PURPOSE_VALUE_DIVERGENCE",
              other_packet_id: peer.id,
              other_packet_type: peer.packet_type,
              other_version: peer.current_version,
              other_value_dollars: peerVal,
              this_value_dollars: thisVal,
              divergence_pct: Number((divergence * 100).toFixed(1)),
              message: `Same-firm cross-purpose divergence (${(divergence * 100).toFixed(1)}%): active "${peer.packet_type}" packet ${peer.id} states $${peerVal.toLocaleString()} while this "${packetType}" states $${thisVal.toLocaleString()}. Confirm distinct valuation basis (e.g. Tex. Tax Code §42.26 unequal-appraisal median vs. fee-simple asking price) before sealing.`,
            });
          }
        }
      }
    }

    if (sealNow && conflicts.length > 0 && !b.acknowledge_conflicts) {
      return c.json(
        {
          ok: false,
          code: "CROSS_PURPOSE_CONFLICT_ACK_REQUIRED",
          error: conflicts[0]!.message,
          conflicts,
        },
        409,
      );
    }

    const packetId = mintRecordId("pkt");
    const nowIso = new Date().toISOString();
    const forwardingAllowed =
      packetType === "offering_package" || packetType === "estoppel"
        ? false
        : b.forwarding_allowed !== false;

    // Approval gate: if role can draft/seal but cannot send (e.g. `agent` on `offering_package`, or `assistant` drafting, or `pm` drafting `estoppel`/`rent_roll`), mark `requires_approval = true`!
    const callerCanSend = canRolePerformPacketAction(ctx.role, packetType, "send");
    const requiresApproval = !callerCanSend;
    const initialStatus = sealNow ? (requiresApproval ? "in_review" : "sealed") : requiresApproval ? "in_review" : "draft";

    const draftPayload = {
      as_of_date: asOfDate,
      purpose_text: purposeText,
      note,
      attestation,
      facts: combinedFacts,
      calc_receipts: calcReceipts,
    };

    const pktRecord: PacketRecord = {
      id: packetId,
      org_id: ctx.orgId,
      org_name: ctxOrgName(ctx),
      packet_type: packetType,
      title,
      subject_id: subjectId,
      parcel_record_id: b.parcel_record_id ? String(b.parcel_record_id).trim() : null,
      property_id: b.property_id ? String(b.property_id).trim() : null,
      listing_id: b.listing_id ? String(b.listing_id).trim() : null,
      deal_id: b.deal_id ? String(b.deal_id).trim() : null,
      lease_id: b.lease_id ? String(b.lease_id).trim() : null,
      status: initialStatus,
      current_version: sealNow ? 1 : 0,
      approved_version: sealNow && !requiresApproval ? 1 : 0,
      draft_payload_json: sealNow ? null : draftPayload,
      forwarding_allowed: forwardingAllowed,
      requires_approval: requiresApproval,
      approved_by_user_id: sealNow && !requiresApproval ? ctx.userId : null,
      approved_by_name: sealNow && !requiresApproval ? actorName : null,
      approved_at: sealNow && !requiresApproval ? nowIso : null,
      recall_reason: null,
      recalled_by_name: null,
      recalled_at: null,
      created_by_user_id: ctx.userId,
      created_by_name: actorName,
      created_by_role: ctx.role,
      archived_at: null,
      retention_until: null,
      created_at: nowIso,
      updated_at: nowIso,
    };

    let sealedV1: SealedVersionRecord | null = null;
    if (sealNow && normalized && normalized.ok) {
      sealedV1 = await buildSealedVersionArtifacts({
        packetId,
        orgId: ctx.orgId,
        orgName: ctxOrgName(ctx),
        packetType,
        title,
        subjectId,
        version: 1,
        purposeText,
        asOfDate,
        note,
        attestation,
        sealerUserId: ctx.userId,
        sealerName: actorName,
        sealerRole: ctx.role,
        schemaFacts: normalized.schemaFacts,
        factLabels: normalized.factLabels,
        calcReceipts,
        labelSummary: normalized.labelSummary,
        conflicts,
        changeSummary: null,
      });
    }

    if (!opts.appPool) {
      memPackets.set(packetId, pktRecord);
      appendMemEvent({
        id: mintRecordId("pev"),
        packet_id: packetId,
        org_id: ctx.orgId,
        recipient_id: null,
        version: sealNow ? 1 : null,
        event_kind: "created",
        actor_name: actorName,
        actor_email: ctx.email,
        actor_role: ctx.role,
        fact_index: null,
        detail_json: { packet_type: packetType, requires_approval: requiresApproval },
        billable: false,
        created_at: nowIso,
      });
      if (sealedV1) {
        appendMemVersion(sealedV1);
        if (conflicts.length > 0) {
          appendMemEvent({
            id: mintRecordId("pev"),
            packet_id: packetId,
            org_id: ctx.orgId,
            recipient_id: null,
            version: 1,
            event_kind: "conflict_acknowledged",
            actor_name: actorName,
            actor_email: ctx.email,
            actor_role: ctx.role,
            fact_index: null,
            detail_json: { conflicts },
            billable: false,
            created_at: nowIso,
          });
        }
        appendMemEvent({
          id: mintRecordId("pev"),
          packet_id: packetId,
          org_id: ctx.orgId,
          recipient_id: null,
          version: 1,
          event_kind: "sealed",
          actor_name: actorName,
          actor_email: ctx.email,
          actor_role: ctx.role,
          fact_index: null,
          detail_json: {
            merkle_root: sealedV1.merkle_root,
            package_digest: sealedV1.package_digest,
            envelope_digest: sealedV1.envelope_digest,
          },
          billable: false,
          created_at: nowIso,
        });
      }
      return c.json({ ok: true, packet: pktRecord, version: sealedV1, conflicts }, 201);
    }

    await withOrg(opts.appPool, ctx.orgId, async (db) => {
      await db.query(
        `INSERT INTO app.packets (
           id, org_id, org_name, packet_type, title, subject_id, parcel_record_id,
           property_id, listing_id, deal_id, lease_id, status, current_version, approved_version,
           draft_payload_json, forwarding_allowed, requires_approval,
           approved_by_user_id, approved_by_name, approved_at,
           created_by_user_id, created_by_name, created_by_role
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
        [
          pktRecord.id,
          pktRecord.org_id,
          pktRecord.org_name,
          pktRecord.packet_type,
          pktRecord.title,
          pktRecord.subject_id,
          pktRecord.parcel_record_id,
          pktRecord.property_id,
          pktRecord.listing_id,
          pktRecord.deal_id,
          pktRecord.lease_id,
          pktRecord.status,
          pktRecord.current_version,
          pktRecord.approved_version,
          pktRecord.draft_payload_json ? JSON.stringify(pktRecord.draft_payload_json) : null,
          pktRecord.forwarding_allowed,
          pktRecord.requires_approval,
          pktRecord.approved_by_user_id,
          pktRecord.approved_by_name,
          pktRecord.approved_at,
          pktRecord.created_by_user_id,
          pktRecord.created_by_name,
          pktRecord.created_by_role,
        ],
      );

      await db.query(
        `INSERT INTO app.packet_events (id, packet_id, org_id, version, event_kind, actor_name, actor_email, actor_role, detail_json)
         VALUES ($1,$2,$3,$4,'created',$5,$6,$7,$8)`,
        [
          mintRecordId("pev"),
          pktRecord.id,
          pktRecord.org_id,
          sealNow ? 1 : null,
          actorName,
          ctx.email,
          ctx.role,
          JSON.stringify({ packet_type: packetType, requires_approval: requiresApproval }),
        ],
      );

      if (sealedV1) {
        await db.query(
          `INSERT INTO app.packet_versions (
             id, packet_id, org_id, version, purpose_code, purpose_text, as_of_date,
             note, attestation, facts_json, fact_labels_json, calc_receipts_json,
             label_summary_json, conflicts_json, change_summary_json, fact_package_json,
             merkle_root, package_digest, envelope_json, envelope_digest, signature_json,
             sealed_by_user_id, sealed_by_name, sealed_by_role, sealed_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
          [
            sealedV1.id,
            sealedV1.packet_id,
            sealedV1.org_id,
            sealedV1.version,
            sealedV1.purpose_code,
            sealedV1.purpose_text,
            sealedV1.as_of_date,
            sealedV1.note,
            sealedV1.attestation,
            JSON.stringify(sealedV1.facts_json),
            JSON.stringify(sealedV1.fact_labels_json),
            JSON.stringify(sealedV1.calc_receipts_json),
            JSON.stringify(sealedV1.label_summary_json),
            JSON.stringify(sealedV1.conflicts_json),
            null,
            JSON.stringify(sealedV1.fact_package_json),
            sealedV1.merkle_root,
            sealedV1.package_digest,
            JSON.stringify(sealedV1.envelope_json),
            sealedV1.envelope_digest,
            JSON.stringify(sealedV1.signature_json),
            sealedV1.sealed_by_user_id,
            sealedV1.sealed_by_name,
            sealedV1.sealed_by_role,
            sealedV1.sealed_at,
          ],
        );

        if (conflicts.length > 0) {
          await db.query(
            `INSERT INTO app.packet_events (id, packet_id, org_id, version, event_kind, actor_name, actor_email, actor_role, detail_json)
             VALUES ($1,$2,$3,1,'conflict_acknowledged',$4,$5,$6,$7)`,
            [mintRecordId("pev"), pktRecord.id, pktRecord.org_id, actorName, ctx.email, ctx.role, JSON.stringify({ conflicts })],
          );
        }

        await db.query(
          `INSERT INTO app.packet_events (id, packet_id, org_id, version, event_kind, actor_name, actor_email, actor_role, detail_json)
           VALUES ($1,$2,$3,1,'sealed',$4,$5,$6,$7)`,
          [
            mintRecordId("pev"),
            pktRecord.id,
            pktRecord.org_id,
            actorName,
            ctx.email,
            ctx.role,
            JSON.stringify({
              merkle_root: sealedV1.merkle_root,
              package_digest: sealedV1.package_digest,
              envelope_digest: sealedV1.envelope_digest,
            }),
          ],
        );
      }
    });

    return c.json({ ok: true, packet: pktRecord, version: sealedV1, conflicts }, 201);
  });

  // =========================================================================
  // ZERO-ACCOUNT RECIPIENT ENDPOINTS (`/open/:token/...`)
  // =========================================================================

  async function resolveTokenFromStores(rawToken: string) {
    const cleanToken = String(rawToken ?? "").trim();
    if (cleanToken.length < 10) return null;
    const tokenHash = sha256Hex(cleanToken);
    const isShowcaseToken = DEMO_SHOWCASE_TOKENS.has(cleanToken);

    // 1. When PostgreSQL is connected, persist showcase packets once into Cloud SQL and serve
    //    their immutable stored rows directly from Cloud SQL ("Seal once, never rewrite").
    if (isShowcaseToken && opts.appPool) {
      await ensureDemoShowcasePersisted(opts.appPool);
      const dbShowcase = await opts.appPool.query<{ payload: Record<string, unknown> | null }>(
        "SELECT app.resolve_packet_by_token_hash($1::text) AS payload",
        [tokenHash],
      );
      if (dbShowcase.rows[0]?.payload) {
        return {
          source: "demo_showcase" as const,
          tokenHash,
          payload: attachAuditHashChainToPayload({
            ...dbShowcase.rows[0].payload,
            is_demo_showcase: true,
          }),
        };
      }
    }

    // 2. Fallback read-only demo showcase bundle (deterministic fixed timestamps)
    if (isShowcaseToken) {
      const demoBundle = await getDemoShowcaseBundle();
      const demoRcp = demoBundle.recipientsByHash.get(tokenHash);
      if (demoRcp) {
        const demoPkt = demoBundle.packets.get(demoRcp.packet_id)!;
        const demoVers = demoBundle.versions.get(demoPkt.id) ?? [];
        const demoEvts = demoBundle.events.get(demoPkt.id) ?? [];
        const rawPayload = resolveMemTokenPayload(demoPkt, demoRcp, demoVers, demoEvts);
        return {
          source: "demo_showcase" as const,
          tokenHash,
          payload: rawPayload ? attachAuditHashChainToPayload(rawPayload) : null,
        };
      }
    }

    // 3. In-memory unit test store
    if (!opts.appPool) {
      const rcp = [...memPacketRecipients.values()].find((x) => x.token_hash === tokenHash);
      if (!rcp) return null;
      const pkt = memPackets.get(rcp.packet_id);
      if (!pkt || pkt.archived_at || pkt.approved_version < 1) return null;
      const rawPayload = resolveMemTokenPayload(
        pkt,
        rcp,
        memPacketVersions.get(pkt.id) ?? [],
        memPacketEvents.get(pkt.id) ?? [],
      );
      return {
        source: "memory" as const,
        tokenHash,
        pkt,
        rcp,
        payload: rawPayload ? attachAuditHashChainToPayload(rawPayload) : null,
      };
    }

    // 4. PostgreSQL SECURITY DEFINER token resolver
    const res = await opts.appPool.query<{ payload: Record<string, unknown> | null }>(
      "SELECT app.resolve_packet_by_token_hash($1::text) AS payload",
      [tokenHash],
    );
    if (!res.rows[0]?.payload) return null;
    return {
      source: "db" as const,
      tokenHash,
      payload: attachAuditHashChainToPayload(res.rows[0].payload),
    };
  }

  /** Zero-account Packet open endpoint (records first `opened` event, enforces NDA lock & bidder isolation). */
  r.get("/open/:token", async (c) => {
    const token = c.req.param("token");
    const found = await resolveTokenFromStores(token);
    if (!found || !found.payload) {
      return c.json({ ok: false, error: "Packet link not found or invalid." }, 404);
    }
    const payload = found.payload as Record<string, unknown>;
    if (payload.error === "revoked" || payload.error === "expired") {
      return c.json({ ok: false, ...payload }, 410);
    }

    // Record `opened` on non-demo-showcase recipients when status is `sent` or version advanced
    if (found.source === "memory" && found.rcp && found.pkt) {
      const curVer = found.pkt.approved_version;
      const wasUpdated = found.rcp.last_version_seen !== null && curVer > found.rcp.last_version_seen;
      if (found.rcp.status === "sent" || found.rcp.last_version_seen !== curVer) {
        if (found.rcp.status === "sent") found.rcp.status = "opened";
        if (["sent", "updated"].includes(found.pkt.status)) found.pkt.status = "opened";
        found.rcp.last_version_seen = curVer;
        appendMemEvent({
          id: mintRecordId("pev"),
          packet_id: found.pkt.id,
          org_id: found.pkt.org_id,
          recipient_id: found.rcp.id,
          version: curVer,
          event_kind: "opened",
          actor_name: found.rcp.recipient_name,
          actor_email: found.rcp.recipient_email,
          actor_role: found.rcp.recipient_role,
          fact_index: null,
          detail_json: { updated_since_last_open: wasUpdated },
          billable: false,
          created_at: new Date().toISOString(),
        });
      }
    } else if (found.source === "db" && opts.appPool) {
      const rcpObj = payload.recipient as { status?: string; last_version_seen?: number | null; recipient_name?: string; recipient_role?: string } | undefined;
      const pktObj = payload.packet as { current_version?: number } | undefined;
      if (
        rcpObj &&
        pktObj &&
        !payload.nda_locked &&
        (rcpObj.status === "sent" || rcpObj.last_version_seen !== pktObj.current_version)
      ) {
        await opts.appPool.query(
          "SELECT app.record_packet_token_action($1,$2,'opened',$3,$4,NULL,$5,false)",
          [
            found.tokenHash,
            mintRecordId("pev"),
            rcpObj.recipient_name ?? "Recipient",
            rcpObj.recipient_role ?? "investor",
            JSON.stringify({}),
          ],
        );
      }
    }

    const pktOrgId = (payload.packet as { org_id?: string } | undefined)?.org_id ?? null;
    const verSigPubKey = ((payload.version as { signature?: { public_key?: string } } | undefined)?.signature?.public_key ?? "").trim();
    const signer = await getPacketSigner(pktOrgId);
    const resolvedPubKey = verSigPubKey || signer.publicKeyB64Url;

    // Bind `recipient.email_verified` strictly to THIS viewer's browser session (Finding #3):
    // possessing a raw capability link never displays "✓ Email Verified" unless this session completed OTP!
    const sessionVerified = await hasValidViewerSessionProof(c.req.raw, found.tokenHash);
    const rawRcp = (payload.recipient as Record<string, unknown> | undefined) ?? {};
    const sanitizedRecipient = {
      ...rawRcp,
      historical_recipient_otp_recorded: Boolean(rawRcp.email_verified),
      email_verified: sessionVerified,
      viewer_session_verified: sessionVerified,
    };

    return c.json({
      ok: true,
      signing_model: "sender_organization_keypair",
      sender_public_key: resolvedPubKey,
      server_public_key: resolvedPubKey,
      ...payload,
      recipient: sanitizedRecipient,
    });
  });

  /**
   * Fetch-Agent & Non-JS SSR / Content-Negotiated Packet Endpoint (`GET /ssr/:token`, mounted at `/p/:token`).
   * - Returns canonical machine-readable JSON when `Accept: application/json` or `?format=json`.
   * - Otherwise serves complete server-side rendered HTML + Schema.org JSON-LD so fetch-based AI agents
   *   (Claude web fetch, curl, ChatGPT fetch, compliance crawlers) can inspect sealed packet facts,
   *   provenance badges, Merkle roots, and mandatory TREC disclosures without running JavaScript,
   *   while human browsers get a 1-click button into interactive WebCrypto verification.
   */
  r.get("/ssr/:token", async (c) => {
    const token = c.req.param("token");
    const escH = (v: unknown) =>
      String(v ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

    const found = await resolveTokenFromStores(token);
    if (!found || !found.payload) {
      if ((c.req.header("accept") ?? "").includes("application/json") || c.req.query("format") === "json") {
        return c.json({ ok: false, error: "Packet link not found or invalid." }, 404);
      }
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.html(
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="robots" content="noindex, nofollow"/><title>Packet Not Found — FactLot</title></head><body style="font-family:system-ui,sans-serif;background:#070a10;color:#f4f5f7;padding:36px"><h1>Packet Unavailable (404)</h1><p>This FactLot Packet token is invalid or unavailable.</p></body></html>`,
        404,
      );
    }

    const payload = found.payload as Record<string, unknown>;
    if (payload.error === "revoked" || payload.error === "expired") {
      if ((c.req.header("accept") ?? "").includes("application/json") || c.req.query("format") === "json") {
        return c.json({ ok: false, ...payload }, 410);
      }
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.html(
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="robots" content="noindex, nofollow"/><title>Packet ${escH(payload.error)} — FactLot</title></head><body style="font-family:system-ui,sans-serif;background:#070a10;color:#f4f5f7;padding:36px"><h1>Packet ${escH(payload.error)} (410)</h1><p>${escH(payload.title || "")}</p></body></html>`,
        410,
      );
    }

    const pktOrgId = (payload.packet as { org_id?: string } | undefined)?.org_id ?? null;
    const verSigPubKey = ((payload.version as { signature?: { public_key?: string } } | undefined)?.signature?.public_key ?? "").trim();
    const signer = await getPacketSigner(pktOrgId);
    const resolvedPubKey = verSigPubKey || signer.publicKeyB64Url;
    const sessionVerified = await hasValidViewerSessionProof(c.req.raw, found.tokenHash);
    const rawRcp = (payload.recipient as Record<string, unknown> | undefined) ?? {};
    const sanitizedRecipient = {
      ...rawRcp,
      historical_recipient_otp_recorded: Boolean(rawRcp.email_verified),
      email_verified: sessionVerified,
      viewer_session_verified: sessionVerified,
    };

    const fullJson = {
      ok: true,
      signing_model: "sender_organization_keypair",
      sender_public_key: resolvedPubKey,
      server_public_key: resolvedPubKey,
      ...payload,
      recipient: sanitizedRecipient,
    };

    const wantsJson =
      c.req.query("format") === "json" ||
      ((c.req.header("accept") ?? "").includes("application/json") && !(c.req.header("accept") ?? "").includes("text/html"));
    if (wantsJson) {
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.json(fullJson);
    }

    const pkt = (payload.packet ?? {}) as Record<string, unknown>;
    const ver = (payload.version ?? {}) as Record<string, unknown>;
    const ndaLocked = Boolean(payload.nda_locked);
    const factLabels = Array.isArray(ver.fact_labels) ? (ver.fact_labels as Array<Record<string, unknown>>) : [];
    const sig = (ver.signature ?? {}) as Record<string, unknown>;
    const origin = new URL(c.req.url).origin;
    const verifySealUrl = `${origin}/packet.html?verify=${encodeURIComponent(String(pkt.id ?? ""))}&v=${encodeURIComponent(String(ver.version ?? 1))}`;
    const interactiveUrl = `/packet.html?t=${encodeURIComponent(token)}`;
    const jsonApiUrl = `/api/v1/packets/open/${encodeURIComponent(token)}`;

    const jsonLd = {
      "@context": "https://schema.org",
      "@type": "DigitalDocument",
      name: `${pkt.title} (v${ver.version})`,
      identifier: pkt.id,
      version: String(ver.version ?? 1),
      dateCreated: ver.sealed_at,
      publisher: { "@type": "Organization", name: pkt.org_name },
      description: ver.purpose_text,
      encodingFormat: "application/vnd.factlot.packet+json",
      additionalProperty: [
        { "@type": "PropertyValue", name: "merkle_root", value: ver.merkle_root },
        { "@type": "PropertyValue", name: "package_digest", value: ver.package_digest },
        { "@type": "PropertyValue", name: "envelope_digest", value: ver.envelope_digest },
        { "@type": "PropertyValue", name: "sender_key_id", value: sig.key_id || signer.keyId },
        { "@type": "PropertyValue", name: "sender_public_key", value: resolvedPubKey },
        { "@type": "PropertyValue", name: "nda_locked", value: String(ndaLocked) },
      ],
    };

    const fmtFactVal = (val: unknown, unit: unknown): string => {
      if (typeof val === "number") {
        if (unit === "USD") return "$" + val.toLocaleString("en-US");
        if (unit === "USD/sf/yr") return "$" + val.toFixed(2) + " / SF / yr";
        return val.toLocaleString("en-US") + (unit ? ` ${String(unit)}` : "");
      }
      if (val && typeof val === "object") return JSON.stringify(val);
      return String(val ?? "—") + (unit ? ` (${String(unit)})` : "");
    };

    const rowsHtml = ndaLocked
      ? `<div style="padding:18px;border:1px solid rgba(251,191,36,0.4);border-radius:10px;background:rgba(251,191,36,0.08)">
           <strong>Confidentiality / NDA Gate Active:</strong> Individual underwriting facts are locked until the addressed recipient executes the NDA at <a href="${escH(interactiveUrl)}" style="color:#e4c990">${escH(interactiveUrl)}</a>. Cryptographic seal hashes remain publicly verifiable above.
         </div>`
      : `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13.5px">
           <thead><tr style="border-bottom:1px solid rgba(255,255,255,0.18);text-align:left">
             <th style="padding:8px">#</th><th style="padding:8px">Fact &amp; Subject</th><th style="padding:8px">Value</th><th style="padding:8px">Provenance Badge</th><th style="padding:8px">Citation / Formula</th>
           </tr></thead>
           <tbody>
             ${factLabels
               .map(
                 (f, i) => `<tr style="border-bottom:1px solid rgba(255,255,255,0.08)">
                   <td style="padding:8px;font-family:monospace;color:#8591a8">#${i + 1}</td>
                   <td style="padding:8px"><strong>${escH(f.label)}</strong><div style="font-family:monospace;font-size:11px;color:#8591a8">${escH(f.subject)}</div></td>
                   <td style="padding:8px;font-family:monospace;font-weight:600">${escH(fmtFactVal(f.value, f.unit))}</td>
                   <td style="padding:8px"><span style="padding:2px 8px;border-radius:999px;border:1px solid rgba(200,169,110,0.4);font-size:12px">${escH(f.badge_text)}</span>${f.input_warning ? `<div style="color:#fbbf24;font-size:11px;margin-top:3px">&#9888; ${escH(f.input_warning)}</div>` : ""}</td>
                   <td style="padding:8px;color:#c4ccd9">${escH(f.source_citation)}${f.formula ? `<div style="font-family:monospace;font-size:11px;color:#8591a8">Formula: ${escH(f.formula)}</div>` : ""}</td>
                 </tr>`,
               )
               .join("")}
           </tbody>
         </table></div>`;

    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header("Link", `<${jsonApiUrl}>; rel="alternate"; type="application/json"`);
    return c.html(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <link rel="alternate" type="application/json" href="${escH(jsonApiUrl)}" />
  <title>${escH(pkt.title)} — Sealed on FactLot (v${escH(ver.version)})</title>
  <script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>
</head>
<body style="margin:0;background:#070a10;color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.55">
  <main style="max-width:1080px;margin:0 auto;padding:28px 20px 72px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid rgba(255,255,255,0.12)">
      <div>
        <div style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#e4c990">Sealed on FactLot &middot; Server-Rendered Agent &amp; Human View</div>
        <h1 style="margin:4px 0 0;font-size:24px">${escH(pkt.title)}</h1>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <a href="${escH(interactiveUrl)}" style="padding:9px 14px;border-radius:8px;background:#c8a96e;color:#070a10;font-weight:700;text-decoration:none;font-size:13px">Open Interactive WebCrypto Verifier &amp; Actions &rarr;</a>
        <a href="${escH(jsonApiUrl)}" style="padding:9px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.22);color:#f4f5f7;text-decoration:none;font-size:13px;font-family:monospace">Raw JSON</a>
      </div>
    </div>

    <section style="margin-top:18px;padding:16px;border-radius:10px;background:#0f1522;border:1px solid rgba(255,255,255,0.1)">
      <div><strong>Sender Organization:</strong> ${escH(pkt.org_name)} &middot; <strong>Version:</strong> v${escH(ver.version)} &middot; <strong>Status:</strong> ${escH(pkt.status)} &middot; <strong>As-Of:</strong> ${escH(ver.as_of_date)}</div>
      <div style="margin-top:6px;color:#c4ccd9"><strong>Purpose &amp; Statutory Notice:</strong> ${escH(ver.purpose_text)}</div>
      <div style="margin-top:10px;font-family:monospace;font-size:12px;color:#c4ccd9;word-break:break-all">
        <div>Sender Key ID: <strong>${escH(sig.key_id || signer.keyId)}</strong> (Ed25519 Public Key: ${escH(resolvedPubKey)})</div>
        <div>RFC 6962 Merkle Root: ${escH(ver.merkle_root)}</div>
        <div>Package Digest (SHA-256): ${escH(ver.package_digest)}</div>
        <div>Envelope Digest (SHA-256): ${escH(ver.envelope_digest)}</div>
        <div>Public Seal Certificate (Token-Free): <a href="${escH(verifySealUrl)}" style="color:#e4c990">${escH(verifySealUrl)}</a></div>
      </div>
    </section>

    <section style="margin-top:18px;padding:16px;border-radius:10px;background:#0f1522;border:1px solid rgba(255,255,255,0.1)">
      <h2 style="margin:0 0 12px;font-size:17px">Sealed Facts &amp; Provenance (${factLabels.length} Leaves)</h2>
      ${rowsHtml}
    </section>
  </main>
</body>
</html>`);
  });

  /** Issue a 6-digit email verification code for recipient assurance (D8: NDA, Estoppel Confirm, Reliance). */
  r.post("/open/:token/send-code", async (c) => {
    const token = c.req.param("token");
    const found = await resolveTokenFromStores(token);
    if (!found || !found.payload) return c.json({ ok: false, error: "Packet link not found" }, 404);
    if (found.source === "demo_showcase") {
      return c.json(
        {
          ok: false,
          code: "DEMO_READ_ONLY",
          error: "This pre-seeded demo showcase packet is read-only. Create a free workspace to send and verify live recipient packets.",
        },
        403,
      );
    }

    const otpCode = String(randomInt(100000, 999999));
    const otpHash = sha256Hex(otpCode);

    if (found.source === "memory" && found.rcp) {
      found.rcp.email_otp_hash = otpHash;
      found.rcp.email_otp_attempts = 0;
      found.rcp.email_otp_expires_at = new Date(Date.now() + 15 * 60_000).toISOString();
      return c.json({
        ok: true,
        recipient_email_masked: maskEmail(found.rcp.recipient_email),
        expires_in_seconds: 900,
        // Exposed only in non-production memory test harness for deterministic unit tests
        ...(process.env.NODE_ENV !== "production" ? { dev_preview_code: otpCode } : {}),
      });
    }

    const dbRes = await opts.appPool!.query<{ res: { ok: boolean; recipient_email_masked?: string; error?: string } }>(
      "SELECT app.set_packet_recipient_otp($1::text, $2::text, 15) AS res",
      [found.tokenHash, otpHash],
    );
    const out = dbRes.rows[0]?.res;
    if (!out?.ok) return c.json({ ok: false, error: out?.error ?? "Unable to generate verification code" }, 400);

    return c.json({
      ok: true,
      recipient_email_masked: out.recipient_email_masked,
      expires_in_seconds: 900,
    });
  });

  /** Verify 6-digit recipient email code. */
  r.post("/open/:token/verify-code", async (c) => {
    const token = c.req.param("token");
    const b = (await c.req.json().catch(() => ({}))) as { code?: string };
    const code = String(b.code ?? "").trim();
    if (!/^\d{6}$/.test(code)) {
      return c.json({ ok: false, error: "Enter a 6-digit verification code." }, 400);
    }
    const found = await resolveTokenFromStores(token);
    if (!found || !found.payload) return c.json({ ok: false, error: "Packet link not found" }, 404);
    if (found.source === "demo_showcase") {
      return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Demo showcase packet is read-only." }, 403);
    }

    const otpHash = sha256Hex(code);
    if (found.source === "memory" && found.rcp && found.pkt) {
      const attempts = found.rcp.email_otp_attempts ?? 0;
      if (
        !found.rcp.email_otp_hash ||
        attempts >= 5 ||
        found.rcp.email_otp_hash !== otpHash ||
        !found.rcp.email_otp_expires_at ||
        new Date(found.rcp.email_otp_expires_at).getTime() < Date.now()
      ) {
        if (found.rcp.email_otp_hash) {
          found.rcp.email_otp_attempts = attempts + 1;
          if (found.rcp.email_otp_attempts >= 5) found.rcp.email_otp_hash = null;
        }
        return c.json({ ok: false, error: "Invalid or expired verification code." }, 400);
      }
      found.rcp.email_verified_at = new Date().toISOString();
      found.rcp.email_otp_hash = null;
      found.rcp.email_otp_attempts = 0;
      appendMemEvent({
        id: mintRecordId("pev"),
        packet_id: found.pkt.id,
        org_id: found.pkt.org_id,
        recipient_id: found.rcp.id,
        version: found.pkt.approved_version,
        event_kind: "email_verified",
        actor_name: found.rcp.recipient_name,
        actor_email: found.rcp.recipient_email,
        actor_role: found.rcp.recipient_role,
        fact_index: null,
        detail_json: { email_verified: true },
        billable: false,
        created_at: found.rcp.email_verified_at,
      });
      const viewerSessionProof = await mintViewerSessionProof(found.tokenHash);
      c.header(
        "Set-Cookie",
        `${viewerCookieName(found.tokenHash)}=${viewerSessionProof}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400`,
      );
      return c.json({ ok: true, email_verified: true, viewer_session_proof: viewerSessionProof });
    }

    const vr = await opts.appPool!.query<{ ok: boolean }>(
      "SELECT app.verify_packet_recipient_otp($1::text, $2::text) AS ok",
      [found.tokenHash, otpHash],
    );
    if (!vr.rows[0]?.ok) {
      return c.json({ ok: false, error: "Invalid or expired verification code." }, 400);
    }
    await opts.appPool!.query(
      "SELECT app.record_packet_token_action($1,$2,'email_verified','','',NULL,$3,false)",
      [found.tokenHash, mintRecordId("pev"), JSON.stringify({ email_verified: true })],
    );
    const viewerSessionProof = await mintViewerSessionProof(found.tokenHash);
    c.header(
      "Set-Cookie",
      `${viewerCookieName(found.tokenHash)}=${viewerSessionProof}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400`,
    );
    return c.json({ ok: true, email_verified: true, viewer_session_proof: viewerSessionProof });
  });

  /** Accept Confidentiality / NDA Gate on an Offering Packet to unlock sealed facts. */
  r.post("/open/:token/nda", async (c) => {
    const token = c.req.param("token");
    const b = (await c.req.json().catch(() => ({}))) as {
      signer_name?: string;
      signer_firm?: string;
      accepted?: boolean;
    };
    const signerName = String(b.signer_name ?? "").trim();
    if (!b.accepted || signerName.length < 2) {
      return c.json(
        { ok: false, error: "Full signer_name and explicit NDA acceptance (accepted: true) are required." },
        400,
      );
    }

    const found = await resolveTokenFromStores(token);
    if (!found || !found.payload) return c.json({ ok: false, error: "Packet link not found" }, 404);
    if (found.source === "demo_showcase") {
      return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Demo showcase packet is read-only." }, 403);
    }

    if (found.source === "memory" && found.rcp && found.pkt) {
      if (found.pkt.status === "recalled") {
        return c.json({ ok: false, error: "This packet was recalled by the sender." }, 409);
      }
      found.rcp.nda_accepted_at = found.rcp.nda_accepted_at ?? new Date().toISOString();
      found.rcp.nda_signer_name = signerName;
      appendMemEvent({
        id: mintRecordId("pev"),
        packet_id: found.pkt.id,
        org_id: found.pkt.org_id,
        recipient_id: found.rcp.id,
        version: found.pkt.approved_version,
        event_kind: "nda_accepted",
        actor_name: signerName,
        actor_email: found.rcp.recipient_email,
        actor_role: found.rcp.recipient_role,
        fact_index: null,
        detail_json: { signer_name: signerName, signer_firm: String(b.signer_firm ?? "").trim() || found.rcp.recipient_firm },
        billable: false,
        created_at: found.rcp.nda_accepted_at,
      });
      const unlocked = await resolveTokenFromStores(token);
      return c.json({ ok: true, nda_accepted: true, ...(unlocked?.payload ?? {}) });
    }

    const actRes = await opts.appPool!.query<{ res: { ok: boolean; error?: string } }>(
      "SELECT app.record_packet_token_action($1,$2,'nda_accepted',$3,'',NULL,$4,false) AS res",
      [
        found.tokenHash,
        mintRecordId("pev"),
        signerName,
        JSON.stringify({ signer_name: signerName, signer_firm: String(b.signer_firm ?? "").trim() || null }),
      ],
    );
    if (!actRes.rows[0]?.res?.ok) {
      return c.json({ ok: false, error: actRes.rows[0]?.res?.error ?? "NDA acceptance failed" }, 400);
    }
    const unlocked = await resolveTokenFromStores(token);
    return c.json({ ok: true, nda_accepted: true, ...(unlocked?.payload ?? {}) });
  });

  /** Per-fact question from recipient to sender (`asked` event, isolated strictly to this recipient & sender). */
  r.post("/open/:token/ask", async (c) => {
    const token = c.req.param("token");
    const b = (await c.req.json().catch(() => ({}))) as {
      fact_index?: number;
      question?: string;
      actor_name?: string;
    };
    const question = String(b.question ?? "").trim();
    if (question.length < 3) {
      return c.json({ ok: false, error: "question is required (min 3 characters)." }, 400);
    }
    const factIndex =
      typeof b.fact_index === "number" && Number.isInteger(b.fact_index) && b.fact_index >= 0
        ? b.fact_index
        : null;

    const found = await resolveTokenFromStores(token);
    if (!found || !found.payload) return c.json({ ok: false, error: "Packet link not found" }, 404);
    if (found.source === "demo_showcase") {
      return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Demo showcase packet is read-only." }, 403);
    }
    const payload = found.payload as { nda_locked?: boolean; recipient?: { recipient_name?: string; recipient_role?: string } };
    if (payload.nda_locked) {
      return c.json({ ok: false, error: "Accept NDA terms before asking questions on confidential facts." }, 403);
    }

    const actorName = String(b.actor_name ?? "").trim() || payload.recipient?.recipient_name || "Recipient";
    const eventId = mintRecordId("pev");

    if (found.source === "memory" && found.rcp && found.pkt) {
      if (found.pkt.status === "recalled") {
        return c.json({ ok: false, error: "This packet was recalled by the sender." }, 409);
      }
      appendMemEvent({
        id: eventId,
        packet_id: found.pkt.id,
        org_id: found.pkt.org_id,
        recipient_id: found.rcp.id,
        version: found.pkt.approved_version,
        event_kind: "asked",
        actor_name: actorName,
        actor_email: found.rcp.recipient_email,
        actor_role: found.rcp.recipient_role,
        fact_index: factIndex,
        detail_json: { question },
        billable: false,
        created_at: new Date().toISOString(),
      });
      return c.json({ ok: true, event_id: eventId, fact_index: factIndex, question }, 201);
    }

    const res = await opts.appPool!.query<{ res: { ok: boolean; error?: string } }>(
      "SELECT app.record_packet_token_action($1,$2,'asked',$3,'',$4,$5,false) AS res",
      [found.tokenHash, eventId, actorName, factIndex, JSON.stringify({ question })],
    );
    if (!res.rows[0]?.res?.ok) {
      return c.json({ ok: false, error: res.rows[0]?.res?.error ?? "Unable to post question" }, 400);
    }
    return c.json({ ok: true, event_id: eventId, fact_index: factIndex, question }, 201);
  });

  /**
   * Recipient Business Action (`verified`, `confirmed`, `disputed`, `relied`, `acted`, `declined`).
   * Triggers live downstream workflows on `acted`:
   *  - `listing_pitch` (`accept_pitch`) -> creates/advances Broker Deal
   *  - `offering_package` (`submit_loi`) -> records version-pinned LOI in `app.investor_lois`
   *  - `estoppel` (`confirmed`) -> enforces open CAM dispute safeguard & records tenant confirmation pinned to version
   */
  r.post("/open/:token/act", async (c) => {
    const token = c.req.param("token");
    const b = (await c.req.json().catch(() => ({}))) as {
      action?: string;
      signer_name?: string;
      signer_title?: string;
      signer_firm?: string;
      fact_index?: number;
      reason?: string;
      exception_note?: string;
      acknowledge_open_cam_dispute?: boolean;
      decision?: string;
      selected_option?: string;
      // Version-pinned LOI fields on offering_package
      offer_type?: "sale" | "lease";
      offer_price_cents?: number;
      earnest_money_cents?: number;
      feasibility_days?: number;
      closing_days?: number;
      financing_type?: string;
      proposed_sf?: number;
      annual_rent_psf_cents?: number;
      lease_term_months?: number;
      ti_allowance_psf_cents?: number;
      free_rent_months?: number;
      cooperating_broker_name?: string;
      cooperating_broker_firm?: string;
      cooperating_broker_trec_license?: string;
      notes?: string;
    };

    const action = String(b.action ?? "").trim();
    if (!["verified", "confirmed", "disputed", "relied", "acted", "declined"].includes(action)) {
      return c.json(
        { ok: false, error: "action must be one of: verified, confirmed, disputed, relied, acted, declined" },
        400,
      );
    }

    const found = await resolveTokenFromStores(token);
    if (!found || !found.payload) return c.json({ ok: false, error: "Packet link not found" }, 404);
    if (found.source === "demo_showcase") {
      return c.json(
        {
          ok: false,
          code: "DEMO_READ_ONLY",
          error: "This pre-seeded showcase packet is read-only (cryptographic seal verification in your browser runs freely without mutating server records).",
        },
        403,
      );
    }

    const payload = found.payload as {
      nda_locked?: boolean;
      packet: {
        id: string;
        org_id: string;
        org_name: string;
        packet_type: PacketType;
        title: string;
        subject_id: string;
        parcel_record_id: string | null;
        status: string;
        current_version: number;
      };
      recipient: {
        id: string;
        recipient_name: string;
        recipient_role: StakeholderRole;
        recipient_firm: string | null;
      };
    };

    if (payload.nda_locked) {
      return c.json({ ok: false, error: "Accept Confidentiality / NDA terms before acting on this packet." }, 403);
    }
    if (payload.packet.status === "recalled" && action !== "verified") {
      return c.json({ ok: false, error: "This packet was recalled by the sender and cannot accept new actions." }, 409);
    }
    if (
      payload.packet.packet_type === "estoppel" &&
      (action === "confirmed" || action === "disputed") &&
      payload.recipient.recipient_role !== "tenant"
    ) {
      return c.json(
        {
          ok: false,
          code: "ROLE_ACTION_FORBIDDEN",
          error: "Only a tenant recipient may confirm or dispute an estoppel packet.",
        },
        403,
      );
    }
    if (
      action === "relied" &&
      !["lender", "investor", "attorney", "owner", "broker"].includes(payload.recipient.recipient_role)
    ) {
      return c.json(
        {
          ok: false,
          code: "ROLE_ACTION_FORBIDDEN",
          error: "Recipient role cannot record institutional reliance on this packet.",
        },
        403,
      );
    }

    const signerName = String(b.signer_name ?? "").trim() || payload.recipient.recipient_name;
    if (["confirmed", "relied", "acted"].includes(action) && String(b.signer_name ?? "").trim().length < 2) {
      return c.json(
        { ok: false, code: "MISSING_SIGNER_NAME", error: `Explicit signer_name is required to record "${action}".` },
        400,
      );
    }

    const factIndex =
      typeof b.fact_index === "number" && Number.isInteger(b.fact_index) && b.fact_index >= 0
        ? b.fact_index
        : null;

    if (action === "disputed" && (!String(b.reason ?? "").trim() || factIndex === null)) {
      return c.json(
        { ok: false, code: "MISSING_DISPUTE_DETAIL", error: "Disputing a packet requires fact_index (0-based) and a reason." },
        400,
      );
    }

    // Open CAM Dispute Safeguard on Estoppel Confirmation (Red Team F11 / Section 6.5)
    if (action === "confirmed" && payload.packet.packet_type === "estoppel") {
      let hasOpenCamDispute = false;
      if (!opts.appPool) {
        hasOpenCamDispute = [...memPackets.values()].some(
          (p) =>
            p.org_id === payload.packet.org_id &&
            p.packet_type === "cam_reconciliation" &&
            p.status === "disputed" &&
            p.subject_id === payload.packet.subject_id,
        );
      } else {
        const camCheck = await withOrg(opts.appPool, payload.packet.org_id, async (db) => {
          const q = await db.query(
            `SELECT 1 FROM app.packets
              WHERE packet_type = 'cam_reconciliation'
                AND status = 'disputed'
                AND subject_id = $1
                AND archived_at IS NULL
              LIMIT 1`,
            [payload.packet.subject_id],
          );
          return q.rows.length > 0;
        });
        hasOpenCamDispute = camCheck;
      }
      if (hasOpenCamDispute && !String(b.exception_note ?? "").trim() && !b.acknowledge_open_cam_dispute) {
        return c.json(
          {
            ok: false,
            code: "OPEN_CAM_DISPUTE_SAFEGUARD",
            error:
              "An open CAM Reconciliation dispute exists for this lease. Add an explicit exception_note preserving your CAM dispute rights (or set acknowledge_open_cam_dispute: true) before confirming this Estoppel.",
          },
          409,
        );
      }
    }

    // Validate version-pinned LOI fields when submitting an LOI on an Offering Packet (zero invented defaults!)
    const isLoiSubmission =
      action === "acted" &&
      (payload.packet.packet_type === "offering_package" || b.decision === "submit_loi");
    const offerType: "sale" | "lease" = b.offer_type === "lease" ? "lease" : "sale";
    if (isLoiSubmission) {
      if (offerType === "sale") {
        if (!Number.isFinite(Number(b.offer_price_cents)) || Number(b.offer_price_cents) <= 0) {
          return c.json(
            { ok: false, code: "MISSING_LOI_PRICE", error: "Sale LOI requires explicit offer_price_cents (> 0)." },
            400,
          );
        }
        if (!Number.isFinite(Number(b.feasibility_days)) || Number(b.feasibility_days) < 0) {
          return c.json(
            { ok: false, code: "MISSING_FEASIBILITY_DAYS", error: "Sale LOI requires explicit TXR-1801 feasibility_days." },
            400,
          );
        }
        if (!Number.isFinite(Number(b.closing_days)) || Number(b.closing_days) <= 0) {
          return c.json(
            { ok: false, code: "MISSING_CLOSING_DAYS", error: "Sale LOI requires explicit closing_days." },
            400,
          );
        }
      } else {
        if (!Number.isFinite(Number(b.proposed_sf)) || Number(b.proposed_sf) <= 0) {
          return c.json({ ok: false, code: "MISSING_PROPOSED_SF", error: "Lease LOI requires explicit proposed_sf." }, 400);
        }
        if (!Number.isFinite(Number(b.annual_rent_psf_cents)) || Number(b.annual_rent_psf_cents) <= 0) {
          return c.json(
            { ok: false, code: "MISSING_ANNUAL_RENT", error: "Lease LOI requires explicit annual_rent_psf_cents." },
            400,
          );
        }
        if (!Number.isFinite(Number(b.lease_term_months)) || Number(b.lease_term_months) <= 0) {
          return c.json(
            { ok: false, code: "MISSING_LEASE_TERM", error: "Lease LOI requires explicit lease_term_months." },
            400,
          );
        }
      }
    }

    const billable = ["confirmed", "relied", "acted"].includes(action);
    const detail: Record<string, unknown> = {
      signer_name: signerName,
      ...(b.signer_title ? { signer_title: String(b.signer_title).trim() } : {}),
      ...(b.signer_firm ? { signer_firm: String(b.signer_firm).trim() } : {}),
      ...(b.reason ? { reason: String(b.reason).trim() } : {}),
      ...(b.exception_note ? { exception_note: String(b.exception_note).trim() } : {}),
      ...(b.decision ? { decision: String(b.decision).trim() } : {}),
      ...(b.selected_option ? { selected_option: String(b.selected_option).trim() } : {}),
      ...(b.notes ? { notes: String(b.notes).trim() } : {}),
    };

    // Downstream workflow side-effects
    let createdDealId: string | null = null;
    let createdLoiId: string | null = null;

    if (isLoiSubmission) {
      createdLoiId = mintRecordId("loi");
      detail.loi_id = createdLoiId;
      detail.offer_type = offerType;
      detail.offer_price_cents = offerType === "sale" ? Math.round(Number(b.offer_price_cents)) : null;
      detail.annual_rent_psf_cents = offerType === "lease" ? Math.round(Number(b.annual_rent_psf_cents)) : null;
      detail.cooperating_broker_name = String(b.cooperating_broker_name ?? "").trim() || null;
      detail.cooperating_broker_firm = String(b.cooperating_broker_firm ?? "").trim() || null;
      detail.cooperating_broker_trec_license = String(b.cooperating_broker_trec_license ?? "").trim() || null;

      if (opts.appPool) {
        await opts.appPool.query(
          "SELECT * FROM app.submit_public_loi_v2($1::uuid, $2::jsonb)",
          [
            payload.packet.org_id,
            JSON.stringify({
              id: createdLoiId,
              listing_name: payload.packet.title,
              parcel_record_id: payload.packet.parcel_record_id ?? payload.packet.subject_id,
              investor_name: signerName,
              investor_firm: String(b.signer_firm ?? "").trim() || payload.recipient.recipient_firm || null,
              investor_email: "",
              offer_type: offerType === "lease" ? "lease" : "acquisition",
              offer_price_cents: offerType === "sale" ? Math.round(Number(b.offer_price_cents)) : 0,
              earnest_money_cents: b.earnest_money_cents !== undefined ? Math.round(Number(b.earnest_money_cents)) : null,
              feasibility_days: b.feasibility_days !== undefined ? Math.round(Number(b.feasibility_days)) : null,
              diligence_days: b.feasibility_days !== undefined ? Math.round(Number(b.feasibility_days)) : null,
              closing_days: b.closing_days !== undefined ? Math.round(Number(b.closing_days)) : null,
              financing_type: String(b.financing_type ?? "").trim() || null,
              rentable_sf: offerType === "lease" ? Math.round(Number(b.proposed_sf)) : null,
              proposed_rent_psf_cents: offerType === "lease" ? Math.round(Number(b.annual_rent_psf_cents)) : null,
              lease_term_months: offerType === "lease" ? Math.round(Number(b.lease_term_months)) : null,
              ti_allowance_psf_cents: b.ti_allowance_psf_cents !== undefined ? Math.round(Number(b.ti_allowance_psf_cents)) : null,
              free_rent_months: b.free_rent_months !== undefined ? Number(b.free_rent_months) : null,
              cooperating_broker_name: detail.cooperating_broker_name,
              cooperating_broker_firm: detail.cooperating_broker_firm,
              cooperating_broker_license: detail.cooperating_broker_trec_license,
              packet_id: payload.packet.id,
              packet_version: payload.packet.current_version,
              notes: String(b.notes ?? "").trim() || null,
            }),
          ],
        );
      }
    } else if (action === "acted" && payload.packet.packet_type === "listing_pitch" && b.decision !== "decline") {
      // Auto-create / advance a Deal in the sender Brokerage workspace when Owner accepts a Listing Pitch!
      createdDealId = mintRecordId("deal");
      detail.created_deal_id = createdDealId;
      try {
        const ws = await loadWorkspaceState<Record<string, unknown>>(
          opts.appPool,
          payload.packet.org_id,
          "broker",
          () => ({ deals: [] }),
        );
        const deals = Array.isArray(ws.deals) ? (ws.deals as Array<Record<string, unknown>>) : [];
        deals.unshift({
          id: createdDealId,
          title: payload.packet.title.replace(/\s*[—-]\s*Exclusive.*$/i, "") || payload.packet.title,
          client: String(b.signer_firm ?? "").trim() || payload.recipient.recipient_firm || signerName,
          submarket: "Greater Houston",
          stage: "touring",
          deal_side: "seller_rep",
          deal_type: "Sale Disposition",
          record_id: payload.packet.parcel_record_id ?? payload.packet.subject_id,
          parcel_record_id: payload.packet.parcel_record_id ?? payload.packet.subject_id,
          packet_id: payload.packet.id,
          packet_version: payload.packet.current_version,
          notes: `Owner accepted Listing Pitch Packet ${payload.packet.id} (v${payload.packet.current_version}) signed by ${signerName}. Execute written listing agreement under Tex. Occ. Code §1101.806 before public marketing.`,
          created_at: new Date().toISOString(),
        });
        ws.deals = deals;
        await saveWorkspaceState(opts.appPool, payload.packet.org_id, "broker", ws);
      } catch {
        // Non-fatal if sender org is not a broker workspace
      }
    }

    const eventId = mintRecordId("pev");
    if (found.source === "memory" && found.rcp && found.pkt) {
      const curVer = found.pkt.approved_version;
      found.rcp.last_version_seen = curVer;
      if (action === "verified" && ["sent", "opened"].includes(found.rcp.status)) found.rcp.status = "verified";
      else if (action !== "verified") found.rcp.status = action;

      if (action === "confirmed") found.rcp.confirmed_version = curVer;
      if (action === "relied") found.rcp.relied_version = curVer;
      if (["confirmed", "disputed", "relied", "acted", "declined"].includes(action)) {
        found.rcp.response_json = { ...detail, version: curVer, recorded_at: new Date().toISOString() };
      }

      if (action === "verified" && ["sent", "updated", "opened"].includes(found.pkt.status)) {
        found.pkt.status = "verified";
      } else if (["confirmed", "disputed", "relied", "acted"].includes(action)) {
        found.pkt.status = action;
      } else if (action === "declined" && ["sent", "opened", "verified"].includes(found.pkt.status)) {
        found.pkt.status = "declined";
      }

      appendMemEvent({
        id: eventId,
        packet_id: found.pkt.id,
        org_id: found.pkt.org_id,
        recipient_id: found.rcp.id,
        version: curVer,
        event_kind: action,
        actor_name: signerName,
        actor_email: found.rcp.recipient_email,
        actor_role: found.rcp.recipient_role,
        fact_index: factIndex,
        detail_json: detail,
        billable,
        created_at: new Date().toISOString(),
      });

      return c.json({
        ok: true,
        event_id: eventId,
        action,
        packet_id: found.pkt.id,
        version: curVer,
        packet_status: found.pkt.status === "recalled" ? "recalled" : "sent",
        recipient_status: found.rcp.status,
        created_deal_id: createdDealId,
        created_loi_id: createdLoiId,
      });
    }

    const dbAct = await opts.appPool!.query<{
      res: {
        ok: boolean;
        error?: string;
        packet_id?: string;
        version?: number;
        packet_status?: string;
        recipient_status?: string;
      };
    }>("SELECT app.record_packet_token_action($1,$2,$3,$4,'',$5,$6,$7) AS res", [
      found.tokenHash,
      eventId,
      action,
      signerName,
      factIndex,
      JSON.stringify(detail),
      billable,
    ]);
    const out = dbAct.rows[0]?.res;
    if (!out?.ok) return c.json({ ok: false, error: out?.error ?? "Unable to record action" }, 400);

    return c.json({
      ok: true,
      event_id: eventId,
      action,
      packet_id: out.packet_id,
      version: out.version,
      packet_status: out.packet_status,
      recipient_status: out.recipient_status,
      created_deal_id: createdDealId,
      created_loi_id: createdLoiId,
    });
  });

  /** Forward a Packet to an advisor/attorney when `forwarding_allowed = true` and `nda_required = false`. */
  r.post("/open/:token/forward", async (c) => {
    const token = c.req.param("token");
    const b = (await c.req.json().catch(() => ({}))) as {
      recipient_name?: string;
      recipient_email?: string;
      recipient_role?: string;
      recipient_firm?: string;
    };
    const name = String(b.recipient_name ?? "").trim();
    const email = String(b.recipient_email ?? "").trim().toLowerCase();
    if (!name || !email.includes("@")) {
      return c.json({ ok: false, error: "recipient_name and valid recipient_email are required to forward." }, 400);
    }

    const found = await resolveTokenFromStores(token);
    if (!found || !found.payload) return c.json({ ok: false, error: "Packet link not found" }, 404);
    if (found.source === "demo_showcase") {
      return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Demo showcase packet is read-only." }, 403);
    }

    const rawChildToken = `flp_${randomBytes(24).toString("base64url")}`;
    const childTokenHash = sha256Hex(rawChildToken);
    const newRecipientId = mintRecordId("rcp");
    const rawRole = String(b.recipient_role ?? "attorney").trim();
    const role: StakeholderRole = (STAKEHOLDER_ROLES as readonly string[]).includes(rawRole)
      ? (rawRole as StakeholderRole)
      : "attorney";
    const firm = String(b.recipient_firm ?? "").trim() || null;

    if (found.source === "memory" && found.rcp && found.pkt) {
      if (!found.pkt.forwarding_allowed || found.rcp.nda_required) {
        return c.json({ ok: false, error: "Forwarding is disabled on this confidential packet." }, 403);
      }
      if (found.pkt.status === "recalled") {
        return c.json({ ok: false, error: "Recalled packets cannot be forwarded." }, 409);
      }
      const nowIso = new Date().toISOString();
      memPacketRecipients.set(newRecipientId, {
        id: newRecipientId,
        packet_id: found.pkt.id,
        org_id: found.pkt.org_id,
        recipient_org_id: null,
        recipient_name: name,
        recipient_email: email,
        recipient_role: role,
        recipient_firm: firm,
        token_hash: childTokenHash,
        email_otp_hash: null,
        email_otp_expires_at: null,
        email_verified_at: null,
        expires_at: found.rcp.expires_at,
        nda_required: false,
        nda_accepted_at: null,
        nda_signer_name: null,
        forwarded_from_recipient_id: found.rcp.id,
        status: "sent",
        sent_version: found.pkt.approved_version,
        last_version_seen: null,
        confirmed_version: null,
        relied_version: null,
        response_json: null,
        claimed_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      });
      appendMemEvent({
        id: mintRecordId("pev"),
        packet_id: found.pkt.id,
        org_id: found.pkt.org_id,
        recipient_id: found.rcp.id,
        version: found.pkt.approved_version,
        event_kind: "forwarded",
        actor_name: found.rcp.recipient_name,
        actor_email: found.rcp.recipient_email,
        actor_role: found.rcp.recipient_role,
        fact_index: null,
        detail_json: { forwarded_to_name: name, forwarded_to_role: role, forwarded_to_firm: firm },
        billable: false,
        created_at: nowIso,
      });
      const origin = new URL(c.req.url).origin;
      return c.json(
        {
          ok: true,
          recipient_id: newRecipientId,
          share_url: `${origin}/packet.html?t=${rawChildToken}`,
          token: rawChildToken,
        },
        201,
      );
    }

    const fw = await opts.appPool!.query<{ res: { ok: boolean; error?: string; recipient_id?: string } }>(
      "SELECT app.forward_packet_by_token_hash($1,$2,$3,$4,$5,$6,$7,$8) AS res",
      [found.tokenHash, newRecipientId, childTokenHash, name, email, role, firm ?? "", mintRecordId("pev")],
    );
    if (!fw.rows[0]?.res?.ok) {
      return c.json({ ok: false, error: fw.rows[0]?.res?.error ?? "Forwarding not allowed" }, 403);
    }
    const origin = new URL(c.req.url).origin;
    return c.json(
      {
        ok: true,
        recipient_id: newRecipientId,
        share_url: `${origin}/packet.html?t=${rawChildToken}`,
        token: rawChildToken,
      },
      201,
    );
  });

  // =========================================================================
  // SENDER THREAD DETAIL, SEAL v(N+1), APPROVE, SEND, ANSWER & RECALL
  // =========================================================================

  /** Full Sender Thread Detail (all sealed versions, diffs, recipients, and append-only audit events). */
  r.get("/:id", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);

    const demoBundle = await getDemoShowcaseBundle();
    if (demoBundle.packets.has(id)) {
      const p = demoBundle.packets.get(id)!;
      return c.json({
        ok: true,
        is_demo_showcase: true,
        packet: p,
        versions: demoBundle.versions.get(id) ?? [],
        recipients: [...demoBundle.recipientsByHash.values()]
          .filter((x) => x.packet_id === id)
          .map(({ token_hash: _th, email_otp_hash: _oh, ...safe }) => safe),
        events: demoBundle.events.get(id) ?? [],
      });
    }

    if (ctx.isDemo && !opts.allowDemoWrites) {
      return c.json({ ok: false, error: "Sign in to view private workspace packets." }, 403);
    }

    const readGuard = guardWorkspaceRead(ctx, {
      requiredPermission: "packet.draft",
      allowedRoles: ["broker", "agent", "assistant", "owner", "pm", "tax_consultant"],
      surfaceLabel: "Packet Thread Detail",
    });
    if (!readGuard.ok) return c.json(readGuard.body, readGuard.status);

    const redactForAssistant = ctx.role === "assistant";
    const sanitizeRecipients = <T extends { recipient_email?: string; response_json?: unknown }>(rows: T[]) =>
      redactForAssistant
        ? rows.map((row) => ({
            ...row,
            recipient_email: maskEmail(String(row.recipient_email ?? "")),
            response_json: null,
          }))
        : rows;
    const sanitizeEvents = <T extends { event_kind?: string; detail_json?: unknown; actor_email?: string | null }>(rows: T[]) =>
      redactForAssistant
        ? rows.map((row) => ({
            ...row,
            actor_email: row.actor_email ? maskEmail(row.actor_email) : null,
            detail_json: ["asked", "answered", "acted"].includes(String(row.event_kind ?? ""))
              ? { redacted_for_assistant: true }
              : row.detail_json,
          }))
        : rows;

    if (!opts.appPool) {
      const p = memPackets.get(id);
      if (!p || p.org_id !== ctx.orgId) return c.json({ ok: false, error: "Packet not found" }, 404);
      const vers = memPacketVersions.get(id) ?? [];
      const rcps = sanitizeRecipients(
        [...memPacketRecipients.values()]
          .filter((x) => x.packet_id === id)
          .map(({ token_hash: _th, email_otp_hash: _oh, ...safe }) => safe),
      );
      const evts = sanitizeEvents(memPacketEvents.get(id) ?? []);
      return c.json({ ok: true, packet: p, versions: vers, recipients: rcps, events: evts });
    }

    const detail = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const pRes = await db.query<PacketRecord>("SELECT * FROM app.packets WHERE id = $1 LIMIT 1", [id]);
      const p = pRes.rows[0];
      if (!p) return null;
      const [vRes, rRes, eRes] = await Promise.all([
        db.query("SELECT * FROM app.packet_versions WHERE packet_id = $1 ORDER BY version ASC", [id]),
        db.query(
          `SELECT id, packet_id, org_id, recipient_org_id, recipient_name, recipient_email,
                  recipient_role, recipient_firm, email_verified_at, expires_at, nda_required,
                  nda_accepted_at, nda_signer_name, forwarded_from_recipient_id, status,
                  sent_version, last_version_seen, confirmed_version, relied_version,
                  response_json, claimed_at, created_at, updated_at
             FROM app.packet_recipients
            WHERE packet_id = $1
            ORDER BY created_at ASC`,
          [id],
        ),
        db.query("SELECT * FROM app.packet_events WHERE packet_id = $1 ORDER BY created_at ASC", [id]),
      ]);
      return {
        packet: p,
        versions: vRes.rows,
        recipients: sanitizeRecipients(rRes.rows),
        events: sanitizeEvents(eRes.rows),
      };
    });

    if (!detail) return c.json({ ok: false, error: "Packet not found" }, 404);
    return c.json({ ok: true, ...detail });
  });

  /**
   * Seal `v1` (from draft) or `v(n+1)` (with automatic fact-by-fact `change_summary` diff from `v(n)`).
   * Never mutates earlier sealed versions!
   */
  r.post("/:id/seal", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const b = (await c.req.json().catch(() => ({}))) as {
      as_of_date?: string;
      purpose_text?: string;
      note?: string;
      attestation?: string;
      facts?: PacketFactInput[];
      calc_input?: Record<string, unknown>;
      acknowledge_conflicts?: boolean;
    };

    let pkt: PacketRecord | undefined;
    let prevVersion: SealedVersionRecord | undefined;

    if (!opts.appPool) {
      const found = memPackets.get(id);
      if (found && found.org_id === ctx.orgId) {
        pkt = found;
        const vers = memPacketVersions.get(id) ?? [];
        prevVersion = vers[vers.length - 1];
      }
    } else {
      const loaded = await withOrg(opts.appPool, ctx.orgId, async (db) => {
        const pRes = await db.query<PacketRecord>("SELECT * FROM app.packets WHERE id = $1 LIMIT 1", [id]);
        if (!pRes.rows[0]) return null;
        const vRes = await db.query<SealedVersionRecord>(
          "SELECT * FROM app.packet_versions WHERE packet_id = $1 ORDER BY version DESC LIMIT 1",
          [id],
        );
        return { pkt: pRes.rows[0], prev: vRes.rows[0] };
      });
      if (loaded) {
        pkt = loaded.pkt;
        prevVersion = loaded.prev;
      }
    }

    if (!pkt) {
      if (ctx.isDemo && !opts.allowDemoWrites) {
        return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Live demo is read-only." }, 403);
      }
      return c.json({ ok: false, error: "Packet not found" }, 404);
    }

    const sealGuard = guardPacketAction(ctx, pkt.packet_type, "seal", { allowDemoWrites: opts.allowDemoWrites });
    if (!sealGuard.ok) return c.json(sealGuard.body, sealGuard.status);

    if (pkt.status === "recalled") {
      return c.json({ ok: false, error: "Recalled packets cannot seal new versions; create a replacement packet." }, 409);
    }

    const nextVerNum = pkt.current_version + 1;
    const draft = (pkt.draft_payload_json ?? {}) as Record<string, unknown>;
    const asOfDate = /^\d{4}-\d{2}-\d{2}$/.test(String(b.as_of_date ?? ""))
      ? String(b.as_of_date)
      : String(draft.as_of_date ?? new Date().toISOString().slice(0, 10));

    let purposeText =
      String(b.purpose_text ?? "").trim() ||
      String(draft.purpose_text ?? "") ||
      prevVersion?.purpose_text ||
      PACKET_PURPOSE_TEMPLATES[pkt.packet_type];
    const needsTrecBpo =
      pkt.packet_type === "listing_pitch" ||
      ((ctx.role === "broker" || ctx.role === "agent") &&
        Boolean(b.calc_input && typeof b.calc_input === "object" && b.calc_input.direct_cap));
    if (needsTrecBpo && !purposeText.includes(TREC_BPO_CMA_STATEMENT)) {
      purposeText = `${purposeText} ${TREC_BPO_CMA_STATEMENT}`.trim();
    }

    const actorName = ctxActorName(ctx, "Authorized Signer");
    const note = String(b.note ?? draft.note ?? prevVersion?.note ?? "").trim();
    const attestation =
      String(b.attestation ?? draft.attestation ?? "").trim() ||
      `Sealed on FactLot (v${nextVerNum}) by ${actorName} (${ctx.role}) on behalf of ${ctxOrgName(ctx)}.`;

    const copyGuard = evaluateCopyGuard(`${purposeText}\n${note}\n${attestation}`, {
      role: ctx.role,
      surface: "packet_envelope",
      isTexasTax: pkt.packet_type === "owner_review_tax" || pkt.packet_type === "tax_evidence",
      hasTrecBpoNotice: purposeText.includes(TREC_BPO_CMA_STATEMENT),
    });
    if (!copyGuard.allowed) {
      return c.json(
        { ok: false, code: "COMPLIANCE_GUARD_BLOCKED", error: copyGuard.issues.map((i) => i.message).join("; ") },
        422,
      );
    }

    const { calcReceipts, derivedFacts } = runOptionalPacketCalculators(b.calc_input, asOfDate);
    const baseFacts = Array.isArray(b.facts)
      ? b.facts
      : Array.isArray(draft.facts)
        ? (draft.facts as PacketFactInput[])
        : [];
    const combinedFacts = [...baseFacts, ...derivedFacts];

    if (pkt.packet_type === "estoppel") {
      const tenantMentions = combinedFacts.filter((f) =>
        /\bco-?tenant|\ball tenants\b|\bbuilding rent roll\b/i.test(`${f?.label ?? ""} ${String(f?.value ?? "")}`),
      );
      if (tenantMentions.length > 0) {
        return c.json(
          {
            ok: false,
            code: "MULTI_TENANT_ESTOPPEL_FORBIDDEN",
            error: "An Estoppel Packet is scoped strictly to ONE tenant lease. Use a Rent Roll Packet for multi-tenant occupancy.",
          },
          400,
        );
      }
    }

    const normalized = normalizeAndValidatePacketFacts({
      rawFacts: combinedFacts,
      subjectId: pkt.subject_id,
      asOfDate,
      sealedAtIso: new Date().toISOString(),
      sealerName: actorName,
      isTexasSubject: true,
    });
    if (!normalized.ok) {
      return c.json({ ok: false, code: normalized.code, error: normalized.error }, 400);
    }

    if (pkt.parcel_record_id) {
      const parcelCheck = await verifyPacketParcelIntegrity(
        {
          parcelRecordId: pkt.parcel_record_id,
          subjectUrn: normalizeSubjectUrn(undefined, pkt.subject_id),
          facts: normalized.factLabels.map((fl) => ({
            subject: fl.subject,
            label: fl.label,
            predicate: fl.predicate,
            value: fl.value,
            honest_label: fl.honest_label,
            source_citation: fl.source_citation,
          })),
        },
        { allowOfflineFixture: !opts.appPool },
      );
      if (!parcelCheck.ok) {
        return c.json({ ok: false, code: parcelCheck.code, error: parcelCheck.error }, 422);
      }
      if (parcelCheck.parcel) {
        const cleanHex = parcelCheck.parcel.capture_digest.replace(/^sha256:/, "");
        for (const sf of normalized.schemaFacts) {
          const prov = sf.provenance as { method?: string; sources?: Array<Record<string, unknown>> } | undefined;
          if (prov?.method === "public_record" && Array.isArray(prov.sources) && prov.sources[0] && !prov.sources[0].sha256) {
            prov.sources[0].sha256 = cleanHex;
          }
        }
      }
    }

    // Same-firm cross-purpose value divergence check on v(n+1) re-seals too
    const conflicts: PacketConflictWarning[] = [];
    const thisVal = extractHeadlineValueDollars(normalized.factLabels);
    const isHighSide = pkt.packet_type === "listing_pitch" || pkt.packet_type === "offering_package";
    const isTaxSide = pkt.packet_type === "owner_review_tax" || pkt.packet_type === "tax_evidence";
    if (thisVal && (isHighSide || isTaxSide)) {
      const peerTypes: PacketType[] = isHighSide
        ? ["owner_review_tax", "tax_evidence"]
        : ["listing_pitch", "offering_package"];
      let peerCandidates: Array<{ id: string; packet_type: PacketType; current_version: number; fact_labels: NormalizedFactLabelRow[] }> = [];
      if (!opts.appPool) {
        peerCandidates = [...memPackets.values()]
          .filter(
            (p) =>
              p.id !== pkt!.id &&
              p.org_id === ctx.orgId &&
              !p.archived_at &&
              p.status !== "recalled" &&
              p.current_version >= 1 &&
              peerTypes.includes(p.packet_type) &&
              (p.subject_id === pkt!.subject_id || (pkt!.parcel_record_id && p.parcel_record_id === pkt!.parcel_record_id)),
          )
          .map((p) => ({
            id: p.id,
            packet_type: p.packet_type,
            current_version: p.current_version,
            fact_labels: (memPacketVersions.get(p.id) ?? []).slice(-1)[0]?.fact_labels_json ?? [],
          }));
      } else {
        peerCandidates = await withOrg(opts.appPool, ctx.orgId, async (db) => {
          const q = await db.query<{
            id: string;
            packet_type: PacketType;
            current_version: number;
            fact_labels_json: NormalizedFactLabelRow[];
          }>(
            `SELECT p.id, p.packet_type, p.current_version, pv.fact_labels_json
               FROM app.packets p
               JOIN app.packet_versions pv ON pv.packet_id = p.id AND pv.version = p.current_version
              WHERE p.id <> $1
                AND p.archived_at IS NULL
                AND p.status <> 'recalled'
                AND p.packet_type = ANY($2::text[])
                AND (p.subject_id = $3 OR ($4::text IS NOT NULL AND p.parcel_record_id = $4))`,
            [pkt!.id, peerTypes, pkt!.subject_id, pkt!.parcel_record_id],
          );
          return q.rows.map((row) => ({
            id: row.id,
            packet_type: row.packet_type,
            current_version: row.current_version,
            fact_labels: row.fact_labels_json ?? [],
          }));
        });
      }
      for (const peer of peerCandidates) {
        const peerVal = extractHeadlineValueDollars(peer.fact_labels);
        if (!peerVal) continue;
        const divergence = Math.abs(thisVal - peerVal) / Math.min(thisVal, peerVal);
        if (divergence >= 0.15) {
          conflicts.push({
            code: "CROSS_PURPOSE_VALUE_DIVERGENCE",
            other_packet_id: peer.id,
            other_packet_type: peer.packet_type,
            other_version: peer.current_version,
            other_value_dollars: peerVal,
            this_value_dollars: thisVal,
            divergence_pct: Number((divergence * 100).toFixed(1)),
            message: `Same-firm cross-purpose divergence (${(divergence * 100).toFixed(1)}%): active "${peer.packet_type}" packet ${peer.id} states $${peerVal.toLocaleString()} while this "${pkt.packet_type}" states $${thisVal.toLocaleString()}.`,
          });
        }
      }
    }
    if (conflicts.length > 0 && !b.acknowledge_conflicts) {
      return c.json(
        { ok: false, code: "CROSS_PURPOSE_CONFLICT_ACK_REQUIRED", error: conflicts[0]!.message, conflicts },
        409,
      );
    }

    const changeSummary =
      prevVersion && Array.isArray(prevVersion.fact_labels_json)
        ? computeVersionDiff(prevVersion.version, prevVersion.fact_labels_json, nextVerNum, normalized.factLabels)
        : null;

    const sealedVer = await buildSealedVersionArtifacts({
      packetId: pkt.id,
      orgId: pkt.org_id,
      orgName: pkt.org_name,
      packetType: pkt.packet_type,
      title: pkt.title,
      subjectId: pkt.subject_id,
      version: nextVerNum,
      purposeText,
      asOfDate,
      note,
      attestation,
      sealerUserId: ctx.userId,
      sealerName: actorName,
      sealerRole: ctx.role,
      schemaFacts: normalized.schemaFacts,
      factLabels: normalized.factLabels,
      calcReceipts: calcReceipts.length ? calcReceipts : ((draft.calc_receipts as Record<string, unknown>[]) ?? []),
      labelSummary: normalized.labelSummary,
      conflicts,
      changeSummary,
    });

    const callerCanSend = canRolePerformPacketAction(ctx.role, pkt.packet_type, "send");
    const nextApprovedVersion = callerCanSend ? nextVerNum : pkt.approved_version;
    const nextStatus = !callerCanSend ? "in_review" : nextVerNum > 1 ? "updated" : "sealed";
    const eventKind = nextVerNum > 1 ? "updated" : "sealed";

    if (!opts.appPool) {
      appendMemVersion(sealedVer);
      pkt.current_version = nextVerNum;
      pkt.approved_version = nextApprovedVersion;
      pkt.status = nextStatus;
      pkt.draft_payload_json = null;
      pkt.requires_approval = !callerCanSend;
      if (callerCanSend) {
        pkt.approved_by_user_id = ctx.userId;
        pkt.approved_by_name = actorName;
        pkt.approved_at = sealedVer.sealed_at;
      }
      pkt.updated_at = sealedVer.sealed_at;
      appendMemEvent({
        id: mintRecordId("pev"),
        packet_id: pkt.id,
        org_id: pkt.org_id,
        recipient_id: null,
        version: nextVerNum,
        event_kind: eventKind,
        actor_name: actorName,
        actor_email: ctx.email,
        actor_role: ctx.role,
        fact_index: null,
        detail_json: {
          merkle_root: sealedVer.merkle_root,
          envelope_digest: sealedVer.envelope_digest,
          change_summary: changeSummary?.summary_text ?? null,
        },
        billable: false,
        created_at: sealedVer.sealed_at,
      });
      return c.json({ ok: true, packet: pkt, version: sealedVer, change_summary: changeSummary });
    }

    await withOrg(opts.appPool, ctx.orgId, async (db) => {
      await db.query(
        `INSERT INTO app.packet_versions (
           id, packet_id, org_id, version, purpose_code, purpose_text, as_of_date,
           note, attestation, facts_json, fact_labels_json, calc_receipts_json,
           label_summary_json, conflicts_json, change_summary_json, fact_package_json,
           merkle_root, package_digest, envelope_json, envelope_digest, signature_json,
           sealed_by_user_id, sealed_by_name, sealed_by_role, sealed_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
        [
          sealedVer.id,
          sealedVer.packet_id,
          sealedVer.org_id,
          sealedVer.version,
          sealedVer.purpose_code,
          sealedVer.purpose_text,
          sealedVer.as_of_date,
          sealedVer.note,
          sealedVer.attestation,
          JSON.stringify(sealedVer.facts_json),
          JSON.stringify(sealedVer.fact_labels_json),
          JSON.stringify(sealedVer.calc_receipts_json),
          JSON.stringify(sealedVer.label_summary_json),
          JSON.stringify(sealedVer.conflicts_json),
          changeSummary ? JSON.stringify(changeSummary) : null,
          JSON.stringify(sealedVer.fact_package_json),
          sealedVer.merkle_root,
          sealedVer.package_digest,
          JSON.stringify(sealedVer.envelope_json),
          sealedVer.envelope_digest,
          JSON.stringify(sealedVer.signature_json),
          sealedVer.sealed_by_user_id,
          sealedVer.sealed_by_name,
          sealedVer.sealed_by_role,
          sealedVer.sealed_at,
        ],
      );

      await db.query(
        `UPDATE app.packets
            SET current_version = $1,
                approved_version = CASE WHEN $4 THEN $1 ELSE approved_version END,
                status = $2,
                draft_payload_json = NULL,
                requires_approval = $3,
                approved_by_user_id = CASE WHEN $4 THEN $5::uuid ELSE approved_by_user_id END,
                approved_by_name = CASE WHEN $4 THEN $6 ELSE approved_by_name END,
                approved_at = CASE WHEN $4 THEN now() ELSE approved_at END,
                updated_at = now()
          WHERE id = $7`,
        [nextVerNum, nextStatus, !callerCanSend, callerCanSend, ctx.userId, actorName, pkt!.id],
      );

      await db.query(
        `INSERT INTO app.packet_events (id, packet_id, org_id, version, event_kind, actor_name, actor_email, actor_role, detail_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          mintRecordId("pev"),
          pkt!.id,
          pkt!.org_id,
          nextVerNum,
          eventKind,
          actorName,
          ctx.email,
          ctx.role,
          JSON.stringify({
            merkle_root: sealedVer.merkle_root,
            envelope_digest: sealedVer.envelope_digest,
            change_summary: changeSummary?.summary_text ?? null,
          }),
        ],
      );
    });

    return c.json({
      ok: true,
      packet: {
        ...pkt,
        current_version: nextVerNum,
        approved_version: nextApprovedVersion,
        status: nextStatus,
        requires_approval: !callerCanSend,
      },
      version: sealedVer,
      change_summary: changeSummary,
    });
  });

  /** Managing Broker / Owner Approval Gate (`POST /:id/approve`). */
  r.post("/:id/approve", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);

    let pkt: PacketRecord | undefined;
    if (!opts.appPool) {
      const found = memPackets.get(id);
      if (found && found.org_id === ctx.orgId) pkt = found;
    } else {
      const pRes = await withOrg(opts.appPool, ctx.orgId, (db) =>
        db.query<PacketRecord>("SELECT * FROM app.packets WHERE id = $1 LIMIT 1", [id]),
      );
      pkt = pRes.rows[0];
    }

    if (!pkt) {
      if (ctx.isDemo && !opts.allowDemoWrites) {
        return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Live demo is read-only." }, 403);
      }
      return c.json({ ok: false, error: "Packet not found" }, 404);
    }

    const approveGuard = guardPacketAction(ctx, pkt.packet_type, "approve", { allowDemoWrites: opts.allowDemoWrites });
    if (!approveGuard.ok) return c.json(approveGuard.body, approveGuard.status);

    if (pkt.current_version < 1) {
      return c.json({ ok: false, error: "Seal at least v1 of this packet before approving it for release." }, 400);
    }

    const actorName = (ctx.email ? ctx.email.split("@")[0] : null) || ctxOrgName(ctx) || "Approving Principal";
    const nowIso = new Date().toISOString();

    if (!opts.appPool) {
      pkt.requires_approval = false;
      pkt.approved_version = pkt.current_version;
      pkt.approved_by_user_id = ctx.userId;
      pkt.approved_by_name = actorName;
      pkt.approved_at = nowIso;
      if (pkt.status === "in_review") pkt.status = pkt.current_version > 1 ? "updated" : "sealed";
      pkt.updated_at = nowIso;
      appendMemEvent({
        id: mintRecordId("pev"),
        packet_id: pkt.id,
        org_id: pkt.org_id,
        recipient_id: null,
        version: pkt.current_version,
        event_kind: "approved",
        actor_name: actorName,
        actor_email: ctx.email,
        actor_role: ctx.role,
        fact_index: null,
        detail_json: { approved_by: actorName, role: ctx.role, approved_version: pkt.current_version },
        billable: false,
        created_at: nowIso,
      });
      return c.json({ ok: true, packet: pkt });
    }

    const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const upd = await db.query<PacketRecord>(
        `UPDATE app.packets
            SET requires_approval = false,
                approved_version = current_version,
                approved_by_user_id = $1,
                approved_by_name = $2,
                approved_at = now(),
                status = CASE WHEN status = 'in_review' THEN (CASE WHEN current_version > 1 THEN 'updated' ELSE 'sealed' END) ELSE status END,
                updated_at = now()
          WHERE id = $3
          RETURNING *`,
        [ctx.userId, actorName, id],
      );
      await db.query(
        `INSERT INTO app.packet_events (id, packet_id, org_id, version, event_kind, actor_name, actor_email, actor_role, detail_json)
         VALUES ($1,$2,$3,$4,'approved',$5,$6,$7,$8)`,
        [
          mintRecordId("pev"),
          id,
          ctx.orgId,
          pkt!.current_version,
          actorName,
          ctx.email,
          ctx.role,
          JSON.stringify({ approved_by: actorName, role: ctx.role }),
        ],
      );
      return upd.rows[0];
    });

    return c.json({ ok: true, packet: updated });
  });

  /**
   * Mint 256-bit SHA-256-hashed per-recipient zero-account Packet links (`POST /:id/send`).
   * Forces `nda_required = true` on `offering_package` and `forwarding_allowed = false` on `offering_package` & `estoppel`.
   */
  r.post("/:id/send", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const b = (await c.req.json().catch(() => ({}))) as {
      recipients?: Array<{
        recipient_name?: string;
        recipient_email?: string;
        recipient_role?: StakeholderRole;
        recipient_firm?: string;
        recipient_org_id?: string;
        nda_required?: boolean;
        expires_in_days?: number;
      }>;
    };

    let pkt: PacketRecord | undefined;
    if (!opts.appPool) {
      const found = memPackets.get(id);
      if (found && found.org_id === ctx.orgId) pkt = found;
    } else {
      const pRes = await withOrg(opts.appPool, ctx.orgId, (db) =>
        db.query<PacketRecord>("SELECT * FROM app.packets WHERE id = $1 LIMIT 1", [id]),
      );
      pkt = pRes.rows[0];
    }

    if (!pkt) {
      if (ctx.isDemo && !opts.allowDemoWrites) {
        return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Live demo is read-only." }, 403);
      }
      return c.json({ ok: false, error: "Packet not found" }, 404);
    }

    const sendGuard = guardPacketAction(ctx, pkt.packet_type, "send", { allowDemoWrites: opts.allowDemoWrites });
    if (!sendGuard.ok) return c.json(sendGuard.body, sendGuard.status);

    if (pkt.current_version < 1) {
      return c.json({ ok: false, error: "A packet must be sealed (version >= 1) before sending." }, 400);
    }
    if (pkt.status === "recalled") {
      return c.json({ ok: false, error: "A recalled packet cannot be sent." }, 409);
    }
    if (pkt.requires_approval || pkt.approved_version < 1) {
      return c.json(
        { ok: false, code: "APPROVAL_REQUIRED", error: "This packet requires Managing Broker / Owner approval before sending." },
        403,
      );
    }

    const rawList = Array.isArray(b.recipients) ? b.recipients : [];
    if (rawList.length === 0 || rawList.length > 50) {
      return c.json({ ok: false, error: "Provide 1 to 50 recipients with recipient_name and recipient_email." }, 400);
    }

    const origin = new URL(c.req.url).origin;
    const actorName = ctxActorName(ctx, "Sender");
    const createdLinks: Array<{
      recipient_id: string;
      recipient_name: string;
      recipient_email: string;
      recipient_role: StakeholderRole;
      nda_required: boolean;
      expires_at: string;
      token: string;
      share_url: string;
    }> = [];

    for (const item of rawList) {
      const rName = String(item.recipient_name ?? "").trim();
      const rEmail = String(item.recipient_email ?? "").trim().toLowerCase();
      if (!rName || !rEmail.includes("@")) {
        return c.json({ ok: false, error: "Every recipient requires recipient_name and a valid recipient_email." }, 400);
      }
      const rawRole = String(item.recipient_role ?? "investor").trim() || "investor";
      if (!(STAKEHOLDER_ROLES as readonly string[]).includes(rawRole)) {
        return c.json(
          { ok: false, code: "INVALID_RECIPIENT_ROLE", error: `recipient_role must be one of: ${STAKEHOLDER_ROLES.join(", ")}` },
          400,
        );
      }
      const rRole = rawRole as StakeholderRole;
      const rFirm = String(item.recipient_firm ?? "").trim() || null;
      const rOrgId =
        typeof item.recipient_org_id === "string" && /^[0-9a-f-]{36}$/i.test(item.recipient_org_id)
          ? item.recipient_org_id
          : null;
      const ndaRequired = pkt.packet_type === "offering_package" ? true : Boolean(item.nda_required);
      const ttlDays = Math.max(1, Math.min(365, Number(item.expires_in_days ?? 45) || 45));
      const expiresAt = new Date(Date.now() + ttlDays * 86_400_000).toISOString();

      const rawToken = `flp_${randomBytes(24).toString("base64url")}`;
      const tokenHash = sha256Hex(rawToken);
      const rcpId = mintRecordId("rcp");
      const nowIso = new Date().toISOString();

      if (!opts.appPool) {
        memPacketRecipients.set(rcpId, {
          id: rcpId,
          packet_id: pkt.id,
          org_id: pkt.org_id,
          recipient_org_id: rOrgId,
          recipient_name: rName,
          recipient_email: rEmail,
          recipient_role: rRole,
          recipient_firm: rFirm,
          token_hash: tokenHash,
          email_otp_hash: null,
          email_otp_expires_at: null,
          email_verified_at: null,
          expires_at: expiresAt,
          nda_required: ndaRequired,
          nda_accepted_at: null,
          nda_signer_name: null,
          forwarded_from_recipient_id: null,
          status: "sent",
          sent_version: pkt.approved_version,
          last_version_seen: null,
          confirmed_version: null,
          relied_version: null,
          response_json: null,
          claimed_at: null,
          created_at: nowIso,
          updated_at: nowIso,
        });
        appendMemEvent({
          id: mintRecordId("pev"),
          packet_id: pkt.id,
          org_id: pkt.org_id,
          recipient_id: rcpId,
          version: pkt.approved_version,
          event_kind: "sent",
          actor_name: actorName,
          actor_email: ctx.email,
          actor_role: ctx.role,
          fact_index: null,
          detail_json: { recipient_name: rName, recipient_role: rRole, nda_required: ndaRequired },
          billable: false,
          created_at: nowIso,
        });
      } else {
        await withOrg(opts.appPool, ctx.orgId, async (db) => {
          await db.query(
            `INSERT INTO app.packet_recipients (
               id, packet_id, org_id, recipient_org_id, recipient_name, recipient_email,
               recipient_role, recipient_firm, token_hash, expires_at, nda_required,
               status, sent_version
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'sent',$12)`,
            [
              rcpId,
              pkt!.id,
              pkt!.org_id,
              rOrgId,
              rName,
              rEmail,
              rRole,
              rFirm,
              tokenHash,
              expiresAt,
              ndaRequired,
              pkt!.approved_version,
            ],
          );
          await db.query(
            `INSERT INTO app.packet_events (id, packet_id, org_id, recipient_id, version, event_kind, actor_name, actor_email, actor_role, detail_json)
             VALUES ($1,$2,$3,$4,$5,'sent',$6,$7,$8,$9)`,
            [
              mintRecordId("pev"),
              pkt!.id,
              pkt!.org_id,
              rcpId,
              pkt!.approved_version,
              actorName,
              ctx.email,
              ctx.role,
              JSON.stringify({ recipient_name: rName, recipient_role: rRole, nda_required: ndaRequired }),
            ],
          );
        });
      }

      createdLinks.push({
        recipient_id: rcpId,
        recipient_name: rName,
        recipient_email: rEmail,
        recipient_role: rRole,
        nda_required: ndaRequired,
        expires_at: expiresAt,
        token: rawToken,
        share_url: `${origin}/packet.html?t=${rawToken}`,
      });
    }

    if (!opts.appPool) {
      if (["sealed", "in_review"].includes(pkt.status)) pkt.status = "sent";
      pkt.updated_at = new Date().toISOString();
    } else {
      await withOrg(opts.appPool, ctx.orgId, (db) =>
        db.query(
          `UPDATE app.packets
              SET status = CASE WHEN status IN ('sealed', 'in_review') THEN 'sent' ELSE status END,
                  updated_at = now()
            WHERE id = $1`,
          [pkt!.id],
        ),
      );
    }

    return c.json({ ok: true, packet_id: pkt.id, version: pkt.approved_version, recipients: createdLinks }, 201);
  });

  /** Sender answers a recipient's per-fact question (`POST /:id/answer`, scoped strictly to that `recipient_id`!). */
  r.post("/:id/answer", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const b = (await c.req.json().catch(() => ({}))) as {
      recipient_id?: string;
      fact_index?: number;
      answer?: string;
    };
    const answer = String(b.answer ?? "").trim();
    const recipientId = String(b.recipient_id ?? "").trim() || null;
    if (answer.length < 2) {
      return c.json({ ok: false, error: "answer is required." }, 400);
    }

    let pkt: PacketRecord | undefined;
    if (!opts.appPool) {
      const found = memPackets.get(id);
      if (found && found.org_id === ctx.orgId) pkt = found;
    } else {
      const pRes = await withOrg(opts.appPool, ctx.orgId, (db) =>
        db.query<PacketRecord>("SELECT * FROM app.packets WHERE id = $1 LIMIT 1", [id]),
      );
      pkt = pRes.rows[0];
    }

    if (!pkt) {
      if (ctx.isDemo && !opts.allowDemoWrites) {
        return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Live demo is read-only." }, 403);
      }
      return c.json({ ok: false, error: "Packet not found" }, 404);
    }

    const permGuard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "packet.respond",
      actionLabel: "answer packet question",
    });
    if (!permGuard.ok) return c.json(permGuard.body, permGuard.status);

    const guard = guardPacketAction(ctx, pkt.packet_type, "seal", { allowDemoWrites: opts.allowDemoWrites });
    if (!guard.ok) return c.json(guard.body, guard.status);

    if (!recipientId) {
      return c.json(
        { ok: false, code: "MISSING_RECIPIENT_ID", error: "recipient_id is required so answers stay isolated to that recipient thread." },
        400,
      );
    }

    const actorName = ctxActorName(ctx, "Sender");
    const factIndex =
      typeof b.fact_index === "number" && Number.isInteger(b.fact_index) && b.fact_index >= 0
        ? b.fact_index
        : null;
    const eventId = mintRecordId("pev");

    if (!opts.appPool) {
      const rcp = memPacketRecipients.get(recipientId);
      if (!rcp || rcp.packet_id !== pkt.id) {
        return c.json({ ok: false, error: "recipient_id does not belong to this packet." }, 400);
      }
      appendMemEvent({
        id: eventId,
        packet_id: pkt.id,
        org_id: pkt.org_id,
        recipient_id: recipientId,
        version: pkt.approved_version || pkt.current_version,
        event_kind: "answered",
        actor_name: actorName,
        actor_email: ctx.email,
        actor_role: ctx.role,
        fact_index: factIndex,
        detail_json: { answer },
        billable: false,
        created_at: new Date().toISOString(),
      });
      return c.json({ ok: true, event_id: eventId }, 201);
    }

    const validRecipient = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const rCheck = await db.query(
        "SELECT 1 FROM app.packet_recipients WHERE id = $1 AND packet_id = $2 LIMIT 1",
        [recipientId, pkt!.id],
      );
      if (rCheck.rows.length === 0) return false;
      await db.query(
        `INSERT INTO app.packet_events (id, packet_id, org_id, recipient_id, version, event_kind, actor_name, actor_email, actor_role, fact_index, detail_json)
         VALUES ($1,$2,$3,$4,$5,'answered',$6,$7,$8,$9,$10)`,
        [
          eventId,
          pkt!.id,
          pkt!.org_id,
          recipientId,
          pkt!.approved_version || pkt!.current_version,
          actorName,
          ctx.email,
          ctx.role,
          factIndex,
          JSON.stringify({ answer }),
        ],
      );
      return true;
    });
    if (!validRecipient) {
      return c.json({ ok: false, error: "recipient_id does not belong to this packet." }, 400);
    }
    return c.json({ ok: true, event_id: eventId }, 201);
  });

  /** Recall a Sent Packet with mandatory audited reason (preserves immutable sealed versions & 4-year audit trail!). */
  r.post("/:id/recall", async (c) => {
    const id = c.req.param("id");
    const ctx = await resolveCtx(c);
    const b = (await c.req.json().catch(() => ({}))) as { reason?: string };
    const reason = String(b.reason ?? "").trim();
    if (reason.length < 4) {
      return c.json({ ok: false, code: "MISSING_RECALL_REASON", error: "A recall reason (min 4 characters) is required." }, 400);
    }

    let pkt: PacketRecord | undefined;
    if (!opts.appPool) {
      const found = memPackets.get(id);
      if (found && found.org_id === ctx.orgId) pkt = found;
    } else {
      const pRes = await withOrg(opts.appPool, ctx.orgId, (db) =>
        db.query<PacketRecord>("SELECT * FROM app.packets WHERE id = $1 LIMIT 1", [id]),
      );
      pkt = pRes.rows[0];
    }

    if (!pkt) {
      if (ctx.isDemo && !opts.allowDemoWrites) {
        return c.json({ ok: false, code: "DEMO_READ_ONLY", error: "Live demo is read-only." }, 403);
      }
      return c.json({ ok: false, error: "Packet not found" }, 404);
    }

    const recallPermGuard = guardMutation(ctx, {
      allowDemoWrites: opts.allowDemoWrites,
      requiredPermission: "packet.recall",
      actionLabel: "recall packet",
    });
    if (!recallPermGuard.ok) return c.json(recallPermGuard.body, recallPermGuard.status);

    const sendGuard = guardPacketAction(ctx, pkt.packet_type, "send", { allowDemoWrites: opts.allowDemoWrites });
    if (!sendGuard.ok) return c.json(sendGuard.body, sendGuard.status);

    const actorName = (ctx.email ? ctx.email.split("@")[0] : null) || ctxOrgName(ctx) || "Principal";
    const nowIso = new Date().toISOString();

    if (!opts.appPool) {
      pkt.status = "recalled";
      pkt.recall_reason = reason;
      pkt.recalled_by_name = actorName;
      pkt.recalled_at = nowIso;
      pkt.updated_at = nowIso;
      appendMemEvent({
        id: mintRecordId("pev"),
        packet_id: pkt.id,
        org_id: pkt.org_id,
        recipient_id: null,
        version: pkt.current_version,
        event_kind: "recalled",
        actor_name: actorName,
        actor_email: ctx.email,
        actor_role: ctx.role,
        fact_index: null,
        detail_json: { reason },
        billable: false,
        created_at: nowIso,
      });
      return c.json({ ok: true, packet: pkt });
    }

    const updated = await withOrg(opts.appPool, ctx.orgId, async (db) => {
      const upd = await db.query<PacketRecord>(
        `UPDATE app.packets
            SET status = 'recalled',
                recall_reason = $1,
                recalled_by_name = $2,
                recalled_at = now(),
                updated_at = now()
          WHERE id = $3
          RETURNING *`,
        [reason, actorName, id],
      );
      await db.query(
        `INSERT INTO app.packet_events (id, packet_id, org_id, version, event_kind, actor_name, actor_email, actor_role, detail_json)
         VALUES ($1,$2,$3,$4,'recalled',$5,$6,$7,$8)`,
        [mintRecordId("pev"), id, ctx.orgId, pkt!.current_version, actorName, ctx.email, ctx.role, JSON.stringify({ reason })],
      );
      return upd.rows[0];
    });

    return c.json({ ok: true, packet: updated });
  });

  return r;
}
