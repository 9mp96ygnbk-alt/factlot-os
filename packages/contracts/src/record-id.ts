/**
 * Unified FactLot Record IDs (Crockford base-32, 12 body chars + 1 check char).
 * Matches cre-record-pg `core.new_record_id` / `core.record_id_valid` and contracts/CONTRACTS.md.
 */
import { randomBytes } from "node:crypto";

export const RECORD_ID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ" as const;

export const RECORD_PREFIXES = {
  parcel: "par",
  building: "bld",
  space: "spc",
  lease: "lse",
  entity: "ent",
  document: "doc",
} as const;

export type RecordKind = keyof typeof RECORD_PREFIXES;
export type RecordPrefix = (typeof RECORD_PREFIXES)[RecordKind];

const RECORD_ID_RE = /^(par|bld|spc|lse|ent|doc)_([0-9A-HJKMNP-TV-Z]{13})$/;

// Weights w(i) = 3^i mod 31 for i = 1..12
const WEIGHTS = [3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8] as const;

export function normalizeRecordId(raw: string): string {
  const t = raw.trim();
  if (t.length < 5) return t;
  return t.slice(0, 4).toLowerCase() + t.slice(4).toUpperCase();
}

export function computeCheckChar(body12: string): string {
  if (body12.length !== 12) {
    throw new Error(`Expected 12-char body, got ${body12.length}`);
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const ch = body12[i]!;
    const v = RECORD_ID_ALPHABET.indexOf(ch);
    if (v < 0) throw new Error(`Invalid Crockford base-32 character: ${ch}`);
    sum += v * WEIGHTS[i]!;
  }
  return RECORD_ID_ALPHABET[sum % 31]!;
}

export function isValidRecordId(raw: string, expectedKind?: RecordKind): boolean {
  const norm = normalizeRecordId(raw);
  const m = RECORD_ID_RE.exec(norm);
  if (!m) return false;
  const prefix = m[1] as RecordPrefix;
  const body = m[2]!;
  if (expectedKind && prefix !== RECORD_PREFIXES[expectedKind]) return false;
  const expected = computeCheckChar(body.slice(0, 12));
  return body[12] === expected;
}

export function parseRecordId(
  raw: string,
): { kind: RecordKind; prefix: RecordPrefix; id: string } | null {
  const norm = normalizeRecordId(raw);
  if (!isValidRecordId(norm)) return null;
  const prefix = norm.slice(0, 3) as RecordPrefix;
  const kind = (Object.keys(RECORD_PREFIXES) as RecordKind[]).find(
    (k) => RECORD_PREFIXES[k] === prefix,
  )!;
  return { kind, prefix, id: norm };
}

export function mintRecordId(kind: RecordKind): string {
  const bytes = randomBytes(12);
  let body12 = "";
  for (let i = 0; i < 12; i++) {
    body12 += RECORD_ID_ALPHABET[bytes[i]! & 31]!;
  }
  const check = computeCheckChar(body12);
  return `${RECORD_PREFIXES[kind]}_${body12}${check}`;
}
