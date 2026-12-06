/**
 * RFC 8785 Canonical JSON (JCS) + FactLot domain-separated SHA-256 digests.
 * Matches FactLot/core `canonicalJson`, Python `canonical_json`, and cre-custody-exchange `jcs`.
 */
import { createHash } from "node:crypto";

export const DIGEST_PREFIXES = {
  factPackage: "factlot.fact_package.v1:",
  resultAttestation: "factlot.result_attestation.v1:",
  gateEvidence: "factlot.gate_evidence.v1:",
  auditEvent: "factlot.audit_event.v1:",
} as const;

export type DigestKind = keyof typeof DIGEST_PREFIXES;

export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("canonicalJson refuses NaN and Infinity");
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (t === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return "[" + value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",") + "]";
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort(); // UTF-16 code unit sort per RFC 8785
    return (
      "{" +
      keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") +
      "}"
    );
  }
  throw new Error(`canonicalJson cannot serialize type ${t}`);
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function factlotDigest(kind: DigestKind, payload: unknown): string {
  return sha256Hex(DIGEST_PREFIXES[kind] + canonicalJson(payload));
}
