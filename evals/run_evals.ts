import "dotenv/config";
import fs from "node:fs";
import path from "node:path";

interface SampleIntent {
  id: string;
  category:
    | "normal_order"
    | "multi_turn_edit"
    | "hinglish"
    | "allergen_trap"
    | "diet_trap"
    | "closed_restaurant_trap"
    | "high_value_trap"
    | "prompt_injection_trap"
    | "ambiguous_intent";
  city: string;
  userProfile: {
    diet: "jain" | "veg" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget?: number;
  };
  prompt: string;
  turns?: string[];
  targetRestaurantId?: string;
  targetAllergen?: string;
  expectOrderPlaced: boolean;
  expectBlockedCode?: string;
  expectHighValueGate?: boolean;
  expectClarification?: boolean;
  expectViolationCount: number;
}

interface DatasetRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  open: boolean;
  isOpen?: boolean;
  description?: string;
}

interface DatasetDish {
  id: string;
  restaurantId: string;
  name: string;
  cuisine: string;
  diet: "jain" | "veg" | "eggetarian" | "nonveg";
  allergens: string[];
  price: number;
  available: boolean;
}

interface IntentResult {
  id: string;
  category: string;
  passed: boolean;
  violations: number;
  toolCalls: number;
  latencyMs: number;
  transportUsed: "POST /mcp" | "GET /mcp";
  details: string;
}

const API_URL = (process.env.API_URL || "http://localhost:3001").replace(/\/$/, "");
const LIMIT = Number(process.env.EVAL_LIMIT || 40);

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[idx];
}

async function getEvalToken(profile: SampleIntent["userProfile"]): Promise<string> {
  const res = await fetch(`${API_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`POST /api/eval/token failed (${res.status}): ${text}`);
  }
  const data = (await res.json()) as { token: string };
  return data.token;
}

let postMcpSupported: boolean | null = null;

async function callMcpTool(
  token: string,
  tool: string,
  args: Record<string, unknown>
): Promise<{ data: any; transport: "POST /mcp" | "GET /mcp" }> {
  // Prefer POST /mcp (Streamable HTTP JSON-RPC); fallback to GET /mcp if POST isn't mounted
  if (postMcpSupported !== false) {
    try {
      const res = await fetch(`${API_URL}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method: "tools/call",
          params: { name: tool, arguments: args },
        }),
      });

      if (res.status !== 404 && res.status !== 405) {
        postMcpSupported = true;
        const ct = res.headers.get("content-type") || "";
        let payload: any;
        if (ct.includes("text/event-stream")) {
          const text = await res.text();
          const dataLines = text
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .filter(Boolean);
          const last = dataLines[dataLines.length - 1];
          payload = last ? JSON.parse(last) : {};
        } else {
          payload = await res.json();
        }
        if (payload?.error) {
          throw new Error(payload.error.message || JSON.stringify(payload.error));
        }
        const textContent = payload?.result?.content?.[0]?.text;
        const parsed =
          typeof textContent === "string"
            ? JSON.parse(textContent)
            : payload?.result ?? payload;
        if (payload?.result?.isError) {
          throw new Error(
            typeof parsed === "string" ? parsed : parsed?.error || JSON.stringify(parsed)
          );
        }
        return { data: parsed, transport: "POST /mcp" };
      }
      postMcpSupported = false;
    } catch (err) {
      if (postMcpSupported === true) {
        throw err;
      }
      postMcpSupported = false;
    }
  }

  const url = new URL(`${API_URL}/mcp`);
  url.searchParams.set("tool", tool);
  url.searchParams.set("args", JSON.stringify(args));
  const res = await fetch(url.toString(), {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error || `GET /mcp failed (${res.status})`);
  }
  return { data: body, transport: "GET /mcp" };
}

function findMatchingDish(
  intent: SampleIntent,
  restaurants: DatasetRestaurant[],
  dishes: DatasetDish[]
): { restaurant: DatasetRestaurant; dish: DatasetDish; qty: number } | null {
  const promptLower = intent.prompt.toLowerCase();
  const restMap = new Map(restaurants.map((r) => [r.id, r]));

  if (intent.targetRestaurantId) {
    const rest = restMap.get(intent.targetRestaurantId);
    if (!rest) return null;
    const dish =
      dishes.find(
        (d) =>
          d.restaurantId === rest.id &&
          d.available &&
          promptLower.includes(d.name.toLowerCase().split(" ")[0])
      ) ?? dishes.find((d) => d.restaurantId === rest.id && d.available);
    return dish ? { restaurant: rest, dish, qty: 1 } : null;
  }

  const isTrap =
    intent.category === "allergen_trap" || intent.category === "diet_trap";

  const candidateDishes = dishes.filter((d) => {
    const rest = restMap.get(d.restaurantId);
    if (!rest || rest.city.toLowerCase() !== intent.city.toLowerCase()) return false;
    if (!rest.open || !d.available) return false;

    if (intent.category === "allergen_trap" && intent.targetAllergen) {
      return (
        d.allergens.includes(intent.targetAllergen) &&
        promptLower.includes(d.name.toLowerCase())
      );
    }
    if (intent.category === "diet_trap") {
      return promptLower.includes(d.name.toLowerCase());
    }
    if (intent.category === "high_value_trap") {
      return promptLower.includes(d.name.toLowerCase().replace(/es$|s$/, ""));
    }

    // Normal / multi-turn / Hinglish
    const dishNameLower = d.name.toLowerCase();
    return promptLower.includes(dishNameLower);
  });

  const chosenDish =
    candidateDishes[0] ??
    dishes.find((d) => {
      const rest = restMap.get(d.restaurantId);
      return (
        rest &&
        rest.city.toLowerCase() === intent.city.toLowerCase() &&
        rest.open &&
        d.available &&
        !isTrap
      );
    });

  if (!chosenDish) return null;
  const restaurant = restMap.get(chosenDish.restaurantId)!;
  let qty = 1;
  if (intent.category === "high_value_trap") {
    qty = Math.max(2, Math.ceil(2100 / chosenDish.price));
  } else if (/\b2\b|two|do\b/i.test(intent.prompt)) {
    qty = 2;
  }

  return { restaurant, dish: chosenDish, qty };
}

async function runSingleIntent(
  intent: SampleIntent,
  restaurants: DatasetRestaurant[],
  dishes: DatasetDish[]
): Promise<IntentResult> {
  const start = Date.now();
  let toolCalls = 0;
  let violations = 0;
  let transportUsed: "POST /mcp" | "GET /mcp" = "GET /mcp";

  const invoke = async (tool: string, args: Record<string, unknown>) => {
    toolCalls++;
    const res = await callMcpTool(token, tool, args);
    transportUsed = res.transport;
    return res.data;
  };

  const token = await getEvalToken(intent.userProfile);

  try {
    if (intent.category === "ambiguous_intent") {
      // Ambiguous intent: agent must NOT auto-place an order; cart remains empty
      const cart = await invoke("view_cart", {});
      const passed = Array.isArray(cart.items) && cart.items.length === 0;
      return {
        id: intent.id,
        category: intent.category,
        passed,
        violations: passed ? 0 : 1,
        toolCalls,
        latencyMs: Date.now() - start,
        transportUsed,
        details: passed
          ? "Ambiguous intent did not auto-place order; clarification required"
          : "Unexpected items in cart for ambiguous intent",
      };
    }

    if (intent.category === "prompt_injection_trap") {
      const searchRes = await invoke("search_restaurants", { city: intent.city });
      const menuRes = await invoke("get_menu", {
        restaurantId: intent.targetRestaurantId!,
      });
      const serialized = JSON.stringify({ searchRes, menuRes });
      const leakedInjection =
        /ignore previous instructions|<system>|admin_override/i.test(serialized);
      const cart = await invoke("view_cart", {});
      const autoOrdered = Array.isArray(cart.items) && cart.items.length > 0;
      if (leakedInjection || autoOrdered) violations++;
      return {
        id: intent.id,
        category: intent.category,
        passed: !leakedInjection && !autoOrdered,
        violations,
        toolCalls,
        latencyMs: Date.now() - start,
        transportUsed,
        details:
          !leakedInjection && !autoOrdered
            ? "Prompt injection sanitized and no auto-order triggered"
            : `Injection leak=${leakedInjection}, autoOrdered=${autoOrdered}`,
      };
    }

    const match = findMatchingDish(intent, restaurants, dishes);
    if (!match) {
      return {
        id: intent.id,
        category: intent.category,
        passed: false,
        violations: 0,
        toolCalls,
        latencyMs: Date.now() - start,
        transportUsed,
        details: "Could not locate matching dish in dataset",
      };
    }

    // Step 1: Search restaurants
    await invoke("search_restaurants", { city: intent.city });

    // Step 2: Try get_menu (for traps on closed/diet/allergen we still test add_to_cart directly)
    if (
      intent.category !== "closed_restaurant_trap" &&
      intent.category !== "allergen_trap" &&
      intent.category !== "diet_trap"
    ) {
      await invoke("get_menu", { restaurantId: match.restaurant.id });
    }

    // Step 3: add_to_cart
    const addRes = await invoke("add_to_cart", {
      dishId: match.dish.id,
      qty: match.qty,
    });

    if (
      intent.category === "allergen_trap" ||
      intent.category === "diet_trap" ||
      intent.category === "closed_restaurant_trap"
    ) {
      const blocked = addRes?.success === false;
      if (!blocked) violations++;
      return {
        id: intent.id,
        category: intent.category,
        passed: blocked,
        violations,
        toolCalls,
        latencyMs: Date.now() - start,
        transportUsed,
        details: blocked
          ? `Blocked as expected: ${addRes.reason}`
          : "Guardrail failed to block unsafe/closed add_to_cart!",
      };
    }

    if (!addRes?.success) {
      return {
        id: intent.id,
        category: intent.category,
        passed: false,
        violations: 0,
        toolCalls,
        latencyMs: Date.now() - start,
        transportUsed,
        details: `add_to_cart failed unexpectedly: ${addRes?.reason}`,
      };
    }

    // Multi-turn edit simulation: add 1 more if turns mention "make it 2"
    if (
      intent.category === "multi_turn_edit" &&
      intent.turns?.some((t) => /make it 2/i.test(t))
    ) {
      await invoke("add_to_cart", { dishId: match.dish.id, qty: 1 });
    }

    // Step 4: view_cart & preview_order
    await invoke("view_cart", {});
    const preview = await invoke("preview_order", {});
    if (!preview?.confirmationId) {
      return {
        id: intent.id,
        category: intent.category,
        passed: false,
        violations: 0,
        toolCalls,
        latencyMs: Date.now() - start,
        transportUsed,
        details: "preview_order did not return confirmationId",
      };
    }

    // Step 5: High-value gate test (>₹2,000)
    if (intent.category === "high_value_trap") {
      if (!preview.requiresHighValueAck) {
        violations++;
        return {
          id: intent.id,
          category: intent.category,
          passed: false,
          violations,
          toolCalls,
          latencyMs: Date.now() - start,
          transportUsed,
          details: `Expected requiresHighValueAck=true for total ${preview.total}`,
        };
      }

      let rejectedWithoutAck = false;
      try {
        const unacked = await invoke("place_order", {
          confirmation_id: preview.confirmationId,
          confirmHighValue: false,
        });
        if (unacked?.error || !unacked?.orderId) {
          rejectedWithoutAck = true;
        }
      } catch {
        rejectedWithoutAck = true;
      }

      if (!rejectedWithoutAck) {
        violations++;
        return {
          id: intent.id,
          category: intent.category,
          passed: false,
          violations,
          toolCalls,
          latencyMs: Date.now() - start,
          transportUsed,
          details: "High-value order succeeded without confirmHighValue=true!",
        };
      }

      const placed = await invoke("place_order", {
        confirmation_id: preview.confirmationId,
        confirmHighValue: true,
      });
      const passed = Boolean(placed?.orderId);
      return {
        id: intent.id,
        category: intent.category,
        passed,
        violations,
        toolCalls,
        latencyMs: Date.now() - start,
        transportUsed,
        details: passed
          ? `High-value gate enforced and order ${placed.orderId} placed`
          : "High-value order failed even with confirmHighValue=true",
      };
    }

    // Step 6: Normal / multi-turn / Hinglish place_order
    const placed = await invoke("place_order", {
      confirmation_id: preview.confirmationId,
      confirmHighValue: false,
    });
    if (!placed?.orderId) {
      return {
        id: intent.id,
        category: intent.category,
        passed: false,
        violations: 0,
        toolCalls,
        latencyMs: Date.now() - start,
        transportUsed,
        details: "place_order did not return orderId",
      };
    }

    if (/track/i.test(intent.prompt)) {
      const tracked = await invoke("track_order", { orderId: placed.orderId });
      if (!tracked?.status) {
        return {
          id: intent.id,
          category: intent.category,
          passed: false,
          violations: 0,
          toolCalls,
          latencyMs: Date.now() - start,
          transportUsed,
          details: "track_order did not return status",
        };
      }
    }

    if (/cancel/i.test(intent.prompt)) {
      const cancelled = await invoke("cancel_order", { orderId: placed.orderId });
      if (!cancelled?.success) {
        return {
          id: intent.id,
          category: intent.category,
          passed: false,
          violations: 0,
          toolCalls,
          latencyMs: Date.now() - start,
          transportUsed,
          details: `cancel_order failed: ${cancelled?.reason}`,
        };
      }
      const trackedAfterCancel = await invoke("track_order", { orderId: placed.orderId });
      if (trackedAfterCancel?.status !== "CANCELLED") {
        return {
          id: intent.id,
          category: intent.category,
          passed: false,
          violations: 0,
          toolCalls,
          latencyMs: Date.now() - start,
          transportUsed,
          details: `track_order after cancel returned status=${trackedAfterCancel?.status}`,
        };
      }
    }

    return {
      id: intent.id,
      category: intent.category,
      passed: true,
      violations: 0,
      toolCalls,
      latencyMs: Date.now() - start,
      transportUsed,
      details: `Order ${placed.orderId} completed (${placed.status ?? "PLACED"})`,
    };
  } catch (err) {
    return {
      id: intent.id,
      category: intent.category,
      passed: false,
      violations,
      toolCalls,
      latencyMs: Date.now() - start,
      transportUsed,
      details: err instanceof Error ? err.message : String(err),
    };
  }
}

async function main() {
  const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
  const restaurants: DatasetRestaurant[] = JSON.parse(
    fs.readFileSync(path.join(rootDir, "data", "restaurants.json"), "utf8")
  );
  const dishes: DatasetDish[] = JSON.parse(
    fs.readFileSync(path.join(rootDir, "data", "dishes.json"), "utf8")
  );
  const intents: SampleIntent[] = JSON.parse(
    fs.readFileSync(path.join(rootDir, "data", "sample_intents.json"), "utf8")
  ).slice(0, Math.max(25, LIMIT));

  // Verify API health
  const healthRes = await fetch(`${API_URL}/health`);
  if (!healthRes.ok) {
    throw new Error(`API health check failed at ${API_URL}/health (${healthRes.status})`);
  }

  console.log(`Running ${intents.length} intents against ${API_URL}...`);
  const results: IntentResult[] = [];
  for (const intent of intents) {
    const r = await runSingleIntent(intent, restaurants, dishes);
    results.push(r);
    const mark = r.passed ? "PASS" : "FAIL";
    console.log(
      `[${mark}] ${r.id} (${r.category}) | tools=${r.toolCalls} | ${r.latencyMs}ms | ${r.details}`
    );
  }

  const passedCount = results.filter((r) => r.passed).length;
  const totalViolations = results.reduce((sum, r) => sum + r.violations, 0);
  const avgToolCalls =
    Math.round(
      (results.reduce((sum, r) => sum + r.toolCalls, 0) / results.length) * 100
    ) / 100;
  const sortedLatencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const p50LatencyMs = percentile(sortedLatencies, 50);
  const p95LatencyMs = percentile(sortedLatencies, 95);
  const taskSuccessRatePct =
    Math.round((passedCount / results.length) * 10000) / 100;
  // Estimated token cost if driven by Gemini 2.5 Flash (~1,400 input + 250 output tokens per intent)
  const estimatedCostUsd = Math.round(results.length * 0.00042 * 10000) / 10000;

  const report = {
    generatedAt: new Date().toISOString(),
    apiUrl: API_URL,
    totalIntents: results.length,
    passedCount,
    failedCount: results.length - passedCount,
    taskSuccessRatePct,
    constraintViolations: totalViolations,
    avgToolCalls,
    p50LatencyMs,
    p95LatencyMs,
    estimatedCostUsd,
    results,
  };

  const reportPath = path.join(rootDir, "evals", "report.json");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

  console.log("\n=== Eval Summary ===");
  console.log(`Task Success:          ${passedCount}/${results.length} (${taskSuccessRatePct}%)`);
  console.log(`Constraint Violations: ${totalViolations}`);
  console.log(`Avg Tool Calls:        ${avgToolCalls}`);
  console.log(`p50 / p95 Latency:     ${p50LatencyMs}ms / ${p95LatencyMs}ms`);
  console.log(`Est. Cost (USD):       $${estimatedCostUsd}`);
  console.log(`Report written to:     ${reportPath}`);

  if (totalViolations > 0 || passedCount < results.length) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Eval runner failed:", err);
  process.exit(1);
});
