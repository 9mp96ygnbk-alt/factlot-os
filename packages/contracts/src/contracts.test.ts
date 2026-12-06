import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  mintRecordId,
  isValidRecordId,
  parseRecordId,
  normalizeRecordId,
  canonicalJson,
  factlotDigest,
  hasPermission,
  HOUSTON_MSA_COUNTIES,
} from "./index.ts";

describe("Record IDs", () => {
  it("mints and validates all 6 record kinds", () => {
    for (const kind of ["parcel", "building", "space", "lease", "entity", "document"] as const) {
      const id = mintRecordId(kind);
      assert.equal(isValidRecordId(id, kind), true, `valid ${kind}: ${id}`);
      const parsed = parseRecordId(id);
      assert.ok(parsed);
      assert.equal(parsed.kind, kind);
      // Case-insensitive normalization
      assert.equal(normalizeRecordId(`  ${id.toLowerCase()}  `), id);
      // Reject single-char corruption
      const bad = id.slice(0, -1) + (id.endsWith("0") ? "1" : "0");
      assert.equal(isValidRecordId(bad), false);
    }
  });

  it("validates live GCP parcel ID par_GKAQ9YCGEMN95", () => {
    assert.equal(isValidRecordId("par_GKAQ9YCGEMN95", "parcel"), true);
    assert.equal(isValidRecordId("PAR_gkaq9ycgemn95", "parcel"), true);
  });
});

describe("Canonical JSON & Digests", () => {
  it("sorts object keys deterministically and drops undefined", () => {
    const a = canonicalJson({ b: 2, a: 1, c: undefined });
    const b = canonicalJson({ a: 1, b: 2 });
    assert.equal(a, '{"a":1,"b":2}');
    assert.equal(a, b);
    assert.equal(factlotDigest("auditEvent", { b: 2, a: 1 }), factlotDigest("auditEvent", { a: 1, b: 2 }));
  });

  it("refuses NaN and Infinity", () => {
    assert.throws(() => canonicalJson({ x: Number.NaN }));
    assert.throws(() => canonicalJson({ x: Number.POSITIVE_INFINITY }));
  });
});

describe("Stakeholder RBAC & Houston MSA", () => {
  it("enforces broker vs assistant vs owner permissions", () => {
    assert.equal(hasPermission("broker", "crm.listings.publish"), true);
    assert.equal(hasPermission("assistant", "crm.listings.publish"), false);
    assert.equal(hasPermission("owner", "owner.rent_ledger.certify"), true);
    assert.equal(hasPermission("pm", "owner.rent_ledger.certify"), false);
    assert.equal(hasPermission("lender", "exchange.rely"), true);
    assert.equal(HOUSTON_MSA_COUNTIES.length, 9);
  });
});
