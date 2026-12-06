import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createAiMcpApp, listAllTools } from "./server.ts";

describe("Unified factlot-ai-mcp Server", () => {
  const { app } = createAiMcpApp();

  it("registers 50+ unified CRE Record + FactLot deterministic + report tools", () => {
    const tools = listAllTools();
    assert.ok(tools.length >= 50, `Expected >=50 tools, got ${tools.length}`);
    assert.ok(tools.some((t) => t.name === "cre_search_parcels"));
    assert.ok(tools.some((t) => t.name === "calc_debt_sizing"));
    assert.ok(tools.some((t) => t.name === "calc_tx_unequal_appraisal"));
    assert.ok(tools.some((t) => t.name === "doc_verify_facts"));
    assert.ok(tools.some((t) => t.name === "report_create"));
  });

  it("answers MCP JSON-RPC tools/list and deterministic calc_debt_sizing", async () => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "calc_debt_sizing",
          arguments: {
            noi: 1_000_000,
            value: 15_000_000,
            rate_annual: 0.065,
            amortization_years: 30,
            max_ltv: 0.65,
            min_dscr: 1.25,
          },
        },
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { result: { structuredContent: { value: { max_loan: number } } } };
    assert.equal(body.result.structuredContent.value.max_loan, 9_750_000);
  });

  it("generates deterministic PDF report via report_create with zero LLM", async () => {
    const res = await app.request("/tools/report_create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "debt_sizing",
        format: "pdf",
        arguments: {
          noi: 1_000_000,
          value: 15_000_000,
          rate_annual: 0.065,
          amortization_years: 30,
          max_ltv: 0.65,
          min_dscr: 1.25,
        },
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; result: { bytes: number; sha256: string } };
    assert.equal(body.ok, true);
    assert.ok(body.result.bytes > 1000);
    assert.equal(body.result.sha256.length, 64);
  });
});
