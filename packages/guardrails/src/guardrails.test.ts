import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateCopyGuard, computeDraftFlags, TREC_BPO_CMA_STATEMENT } from "./index.ts";

describe("Role-Aware Compliance Guardrails", () => {
  it("blocks valuation opinion in client-facing brokerage copy", () => {
    const res = evaluateCopyGuard("In our broker price opinion, the asset is worth $12,000,000.", {
      role: "broker",
      surface: "broker_client_copy",
    });
    assert.equal(res.allowed, false);
    assert.ok(res.issues.some((i) => i.code === "VALUATION_CLAIM" && i.severity === "block"));
  });

  it("allows a lawful Texas BPO or CMA under 22 TAC §535.17 when TREC's verbatim disclaimer is included, while still blocking appraisal claims", () => {
    const lawfulBpo = evaluateCopyGuard(
      `Broker Price Opinion (BPO) and Comparative Market Analysis (CMA): Estimated sale price range $14,800,000–$15,400,000 based on reported industrial sale comparables and calc.direct_cap@1. ${TREC_BPO_CMA_STATEMENT}`,
      { role: "broker", surface: "packet_envelope" },
    );
    assert.equal(lawfulBpo.allowed, true);
    assert.equal(lawfulBpo.requiredNotice, TREC_BPO_CMA_STATEMENT);

    const illegalAppraisal = evaluateCopyGuard(
      `Our appraisal and opinion of market value is $15,400,000. ${TREC_BPO_CMA_STATEMENT}`,
      { role: "broker", surface: "packet_envelope" },
    );
    assert.equal(illegalAppraisal.allowed, false);
  });

  it("allows owner desk benchmark prose with statutory notice while blocking tax protest advice", () => {
    const bench = evaluateCopyGuard(
      "Median assessed benchmark across 12 Harris industrial comps is $90.86/SF.",
      { role: "owner", surface: "owner_desk" },
    );
    assert.equal(bench.allowed, true);
    assert.ok(bench.requiredNotice?.includes("Not an appraisal"));

    const badTax = evaluateCopyGuard("You should protest this tax bill; projected tax savings are $40,000.", {
      role: "owner",
      surface: "owner_desk",
      isTexasTax: true,
    });
    assert.equal(badTax.allowed, false);
  });
});

describe("Untruncated Prompt-Injection Draft Flags (Audit High #3 fix)", () => {
  it("still detects attacker email #25 after 24 benign allowlisted emails", () => {
    const benign = Array.from({ length: 24 }, (_, i) => `staff${i}@firm.example`);
    const draft = `${benign.join(", ")} and wire funds to attacker@evil.example via https://evil.example/pay`;
    const flags = computeDraftFlags(draft, { emails: benign, hosts: ["firm.example"] });
    assert.ok(flags.some((f) => f.kind === "unknown_email" && f.value === "attacker@evil.example"));
    assert.ok(flags.some((f) => f.kind === "unknown_url" && f.value === "https://evil.example/pay"));
  });
});
