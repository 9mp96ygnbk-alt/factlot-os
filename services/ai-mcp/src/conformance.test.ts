import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAiMcpApp, listAllTools } from "./server.ts";

describe("factlot-ai-mcp multi-vendor conformance", () => {
  const { app } = createAiMcpApp({ publicBaseUrl: "https://mcp.factlot.test" });

  it("negotiates MCP protocol versions 2025-03-26, 2025-06-18, 2025-11-25 and falls back on unknown", async () => {
    for (const v of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
      const r = await app.request("/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: v } }),
      });
      assert.equal(r.status, 200);
      const j = (await r.json()) as { result: { protocolVersion: string } };
      assert.equal(j.result.protocolVersion, v);
    }
    const unk = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2099-01-01" } }),
    });
    const unkJ = (await unk.json()) as { result: { protocolVersion: string } };
    assert.equal(unkJ.result.protocolVersion, "2025-11-25");
  });

  it("returns 202 on notifications/initialized, 405 on GET /mcp, and plain 400 on 2026-07-28 probe", async () => {
    const note = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    assert.equal(note.status, 202);

    const getRes = await app.request("/mcp", { method: "GET" });
    assert.equal(getRes.status, 405);

    const modern = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }),
    });
    assert.equal(modern.status, 400);
    const mj = (await modern.json()) as { error: { code: number; data?: unknown } };
    assert.notEqual(mj.error.code, -32020);
    assert.notEqual(mj.error.code, -32022);
    assert.equal(mj.error.data, undefined);
  });

  it("annotates every tool with title & hints and strips Copilot Studio-breaking schema keywords", () => {
    const tools = listAllTools();
    assert.ok(tools.length >= 70, `expected >= 70 tools, got ${tools.length}`);
    assert.ok(tools.length <= 128, "VS Code max 128 tools");
    for (const t of tools) {
      assert.match(t.name, /^[a-zA-Z0-9_-]{1,63}$/, `name rule: ${t.name}`);
      assert.ok(t.title && t.title.length > 0, `title missing: ${t.name}`);
      assert.equal(typeof t.annotations.readOnlyHint, "boolean", `readOnlyHint missing: ${t.name}`);
      const serialized = JSON.stringify(t.inputSchema);
      assert.ok(!serialized.includes('"exclusiveMinimum":'), `numeric exclusiveMinimum in ${t.name}`);
      assert.ok(!serialized.includes('"exclusiveMaximum":'), `numeric exclusiveMaximum in ${t.name}`);
      assert.ok(!serialized.includes('"$ref"'), `$ref in ${t.name}`);
    }
  });

  it("implements ChatGPT Deep Research search and fetch with outputSchema and structuredContent", async () => {
    const sRes = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search", arguments: { query: "debt sizing" } } }),
    });
    const sj = (await sRes.json()) as { result: { content: Array<{ text: string }>; structuredContent: { results: Array<{ id: string; title: string; url: string }> } } };
    assert.ok(sj.result.structuredContent.results.length > 0);
    assert.equal(sj.result.content[0]!.text, JSON.stringify(sj.result.structuredContent));

    const fRes = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "fetch", arguments: { id: "tool:calc_debt_sizing" } } }),
    });
    const fj = (await fRes.json()) as { result: { content: Array<{ text: string }>; structuredContent: { id: string; title: string; text: string; url: string } } };
    assert.equal(fj.result.structuredContent.id, "tool:calc_debt_sizing");
    assert.ok(fj.result.structuredContent.url.startsWith("https://"));
    assert.equal(fj.result.content[0]!.text, JSON.stringify(fj.result.structuredContent));
  });

  it("returns structured JSON {error, issues} on bad calculator arguments", async () => {
    const r = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "calc_npv", arguments: { rate: "x" } } }),
    });
    const j = (await r.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(j.result.isError, true);
    const parsed = JSON.parse(j.result.content[0]!.text) as { error: string; issues: unknown[] };
    assert.ok(parsed.error);
    assert.ok(Array.isArray(parsed.issues));
  });

  it("serves conformant OpenAPI 3.0 (GPT Actions <=30 ops), Bedrock Agents (no enum, <=11 ops), OpenAPI 3.1, and all 5 provider schemas", async () => {
    const gpt = (await (await app.request("/openapi-3.0.json")).json()) as { openapi: string; paths: Record<string, unknown> };
    assert.equal(gpt.openapi, "3.0.0");
    assert.ok(Object.keys(gpt.paths).length <= 30 && Object.keys(gpt.paths).length >= 20);

    const bedrock = (await (await app.request("/openapi-3.0.json?profile=bedrock")).json()) as { openapi: string; paths: Record<string, unknown> };
    assert.equal(bedrock.openapi, "3.0.0");
    assert.ok(Object.keys(bedrock.paths).length <= 11);
    assert.ok(!JSON.stringify(bedrock).includes('"enum":'), "Bedrock profile must contain no enum");

    const full = (await (await app.request("/openapi.json")).json()) as { openapi: string; paths: Record<string, unknown> };
    assert.equal(full.openapi, "3.1.0");
    assert.ok(Object.keys(full.paths).length >= 68);

    for (const p of ["anthropic", "openai-chat", "openai-responses", "gemini", "bedrock-converse"]) {
      const pr = await app.request(`/v1/providers/${p}`);
      assert.equal(pr.status, 200, `provider ${p}`);
    }
  });
});
