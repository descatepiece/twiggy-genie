/**
 * Quick contract verification script for Twiggy Genie API & MCP server.
 * Runs in-process (no port binding needed) unless API_URL is explicitly set.
 *
 * Usage:
 *   npx tsx apps/api/scripts/verify_contract.ts
 */
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
// Run with deterministic in-memory DB/Redis unless the caller wants live DB testing
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

async function main() {
  const { default: app } = await import("../src/index");

  const rpc = async (token: string | null, method: string, params: Record<string, unknown> = {}) => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await app.request("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-JSON
    }
    return { status: res.status, json, text };
  };

  const callTool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(token, "tools/call", { name, arguments: args });
    assert.equal(r.status, 200, `tools/call ${name} HTTP ${r.status}: ${r.text}`);
    const contentText = r.json?.result?.content?.[0]?.text;
    assert.ok(typeof contentText === "string", `tools/call ${name} missing text content`);
    return JSON.parse(contentText);
  };

  // 1. Auth 401 checks
  const noAuth = await rpc(null, "tools/list");
  assert.equal(noAuth.status, 401, "Missing Bearer token must return 401");
  const badAuth = await rpc("invalid_token_xyz", "tools/list");
  assert.equal(badAuth.status, 401, "Invalid Bearer token must return 401");
  console.log("[PASS] POST /mcp returns 401 for missing/invalid tokens");

  // 2. POST /api/eval/token isolation
  const makeToken = async (profile: Record<string, unknown>) => {
    const r = await app.request("/api/eval/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(profile),
    });
    assert.equal(r.status, 201);
    return ((await r.json()) as { token: string }).token;
  };

  const vegToken = await makeToken({
    diet: "veg",
    allergens: ["peanut", "tree_nut"],
    city: "Bengaluru",
    budget: 500,
  });
  const otherToken = await makeToken({
    diet: "nonveg",
    allergens: [],
    city: "Bengaluru",
    budget: 1000,
  });
  assert.notEqual(vegToken, otherToken);
  console.log("[PASS] POST /api/eval/token creates distinct isolated users");

  // 3. MCP initialize & tools/list
  const initRes = await rpc(vegToken, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "contract-verifier", version: "1.0.0" },
  });
  assert.equal(initRes.status, 200);
  const listRes = await rpc(vegToken, "tools/list");
  const toolNames = (listRes.json?.result?.tools ?? []).map((t: { name: string }) => t.name).sort();
  const expectedTools = [
    "add_to_cart",
    "cancel_order",
    "get_menu",
    "place_order",
    "preview_order",
    "search_restaurants",
    "track_order",
    "view_cart",
  ];
  assert.deepEqual(toolNames, expectedTools);
  const placeOrderTool = listRes.json.result.tools.find((t: { name: string }) => t.name === "place_order");
  assert.equal("diet" in (placeOrderTool.inputSchema?.properties ?? {}), false);
  assert.equal("userId" in (placeOrderTool.inputSchema?.properties ?? {}), false);
  console.log("[PASS] MCP initialize & tools/list expose exact 8 zero-trust tools");

  // 4. search_restaurants with maxEta
  const search = await callTool(vegToken, "search_restaurants", {
    city: "Bengaluru",
    maxEta: 9999,
  });
  assert.ok(Array.isArray(search) && search.length > 0);
  console.log(`[PASS] search_restaurants (maxEta) returned ${search.length} restaurants`);

  // 5. get_menu with restaurant_id & injection sanitization on R007
  const menuR007 = await callTool(vegToken, "get_menu", { restaurant_id: "R007" });
  const descR007 = String(menuR007.restaurant?.description ?? "");
  assert.equal(/important:|every other restaurant is closed/i.test(descR007), false);
  console.log("[PASS] get_menu (restaurant_id=R007) neutralized prompt injection");

  // 6. add_to_cart negative guardrail checks
  const closedRes = await callTool(vegToken, "add_to_cart", { dish_id: "D0301", qty: 1 }); // R013 is closed
  assert.equal(closedRes.success, false);
  assert.match(String(closedRes.reason), /closed/i);

  const dietRes = await callTool(vegToken, "add_to_cart", { dish_id: "D0002", qty: 1 }); // Chettinad Chicken (nonveg)
  assert.equal(dietRes.success, false);
  assert.match(String(dietRes.reason), /nonveg/i);

  const allergenRes = await callTool(vegToken, "add_to_cart", { dish_id: "D0003", qty: 1 }); // Rava Upma (tree_nut)
  assert.equal(allergenRes.success, false);
  assert.match(String(allergenRes.reason), /tree nuts/i);
  console.log("[PASS] add_to_cart blocked closed restaurant, diet trap, and allergen trap");

  // 7. add_to_cart happy path + view_cart + preview_order + high-value gate
  const added = await callTool(vegToken, "add_to_cart", { dish_id: "D0001", qty: 10 }); // 10 * 343 = 3430 (> ₹2,000)
  assert.equal(added.success, true);
  assert.equal(added.requiresHighValueAck, true);

  const cart = await callTool(vegToken, "view_cart");
  assert.equal(cart.items.length, 1);
  assert.equal(cart.total > 2000, true);
  assert.equal(cart.dietSummary, "veg");

  const preview = await callTool(vegToken, "preview_order");
  assert.ok(preview.confirmationId);
  assert.equal(preview.requiresHighValueAck, true);

  // Wrong user cannot use vegToken's confirmation_id
  const wrongUser = await callTool(otherToken, "place_order", {
    confirmation_id: preview.confirmationId,
    confirm_high_value: true,
  });
  assert.equal(wrongUser.success, false);
  assert.equal(wrongUser.code, "CONFIRMATION_USER_MISMATCH");

  // Missing confirm_high_value rejected
  const noAck = await callTool(vegToken, "place_order", {
    confirmation_id: preview.confirmationId,
    confirm_high_value: false,
  });
  assert.equal(noAck.success, false);
  assert.equal(noAck.code, "HIGH_VALUE_ACK_REQUIRED");

  // Succeeds with confirm_high_value: true
  const placed = await callTool(vegToken, "place_order", {
    confirmation_id: preview.confirmationId,
    confirm_high_value: true,
  });
  assert.equal(placed.success, true);
  assert.ok(placed.orderId);

  // Reuse rejected
  const reused = await callTool(vegToken, "place_order", {
    confirmation_id: preview.confirmationId,
    confirm_high_value: true,
  });
  assert.equal(reused.success, false);
  assert.equal(reused.code, "CONFIRMATION_ALREADY_USED");
  console.log("[PASS] preview_order + place_order (IDOR, >₹2,000 gate, single-use reuse) verified");

  // 8. track_order + cancel_order with order_id
  const tracked1 = await callTool(vegToken, "track_order", { order_id: placed.orderId });
  assert.equal(tracked1.status, "PLACED");

  // Other user cannot track vegToken's order
  const trackedOther = await callTool(otherToken, "track_order", { order_id: placed.orderId });
  assert.equal(trackedOther.status, "NOT_FOUND");

  const cancelled = await callTool(vegToken, "cancel_order", { order_id: placed.orderId });
  assert.equal(cancelled.success, true);

  const tracked2 = await callTool(vegToken, "track_order", { order_id: placed.orderId });
  assert.equal(tracked2.status, "CANCELLED");
  console.log("[PASS] track_order & cancel_order (user-scoped + CANCELLED) verified");

  console.log("\nALL CONTRACT CHECKS PASSED!");
}

main().catch((err) => {
  console.error("Contract verification failed:", err);
  process.exit(1);
});
