import "dotenv/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { z } from "zod";
import {
  type AuthUser,
  dietLevel,
} from "../../../../packages/shared/index";
import { type AppVariables, authMiddleware } from "./authMiddleware";
import {
  handleAddToCart,
  handleCancelOrder,
  handleGetMenu,
  handlePlaceOrder,
  handlePreviewOrder,
  handleSearchRestaurants,
  handleTrackOrder,
  handleViewCart,
  mcpTools,
  previewOrderSchema,
} from "./tools";

export function createMcpServer(user?: AuthUser) {
  const server = new McpServer({
    name: "twiggy-genie",
    version: "1.0.0",
  });

  server.tool(
    "search_restaurants",
    "Search restaurants by query, cuisine, city, diet, price, rating, or maxEta.",
    {
      query: z.string().optional(),
      cuisine: z.string().optional(),
      city: z.string().optional(),
      diet: dietLevel.optional(),
      maxPrice: z.number().int().optional(),
      minRating: z.number().min(0).max(5).optional(),
      maxEta: z.number().int().positive().optional(),
      maxEtaMins: z.number().int().positive().optional(),
    },
    async (args) => {
      const result = await handleSearchRestaurants(args, user);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    "get_menu",
    "Get sanitized menu dishes for a restaurant with optional diet, price, and spice filters.",
    {
      restaurant_id: z.string().min(1).optional(),
      restaurantId: z.string().min(1).optional(),
      diet: dietLevel.optional(),
      maxPrice: z.number().int().optional(),
      spiceLevel: z.string().optional(),
    },
    async (args) => {
      const result = await handleGetMenu(args, user);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    "add_to_cart",
    "Add a dish to the user's cart after enforcing diet, allergen, and restaurant-open guardrails.",
    {
      dish_id: z.string().min(1).optional(),
      dishId: z.string().min(1).optional(),
      qty: z.number().int().positive().max(50).default(1),
    },
    async (args) => {
      const result = await handleAddToCart(args, user);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    "view_cart",
    "View current cart items, subtotal, fees, total, ETA, and dietary/allergen summary.",
    {},
    async () => {
      const result = await handleViewCart({}, user);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    "preview_order",
    "Validate cart and create a 5-minute single-use confirmation_id for place_order.",
    previewOrderSchema.shape,
    async (args) => {
      const result = await handlePreviewOrder(args, user);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    "place_order",
    "Place an order using a valid confirmation_id (and confirm_high_value: true / confirmHighValue: true if total > ₹2,000).",
    {
      confirmation_id: z.string().min(1).optional(),
      confirmationId: z.string().min(1).optional(),
      confirm_high_value: z.boolean().optional(),
      confirmHighValue: z.boolean().optional(),
      address: z.string().optional(),
    },
    async (args) => {
      const result = await handlePlaceOrder(args, user);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    "track_order",
    "Track the current lifecycle status of an order.",
    {
      order_id: z.string().min(1).optional(),
      orderId: z.string().min(1).optional(),
    },
    async (args) => {
      const result = await handleTrackOrder(args, user);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    "cancel_order",
    "Cancel an order if it is in PLACED or ACCEPTED state.",
    {
      order_id: z.string().min(1).optional(),
      orderId: z.string().min(1).optional(),
    },
    async (args) => {
      const result = await handleCancelOrder(args, user);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  );

  return server;
}

export const mcpRoutes = new Hono<{ Variables: AppVariables }>();

mcpRoutes.use("*", authMiddleware);

// Streamable HTTP MCP endpoint (POST /mcp)
mcpRoutes.post("/", async (c) => {
  const user = c.get("user");
  const server = createMcpServer(user);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);
  try {
    return await transport.handleRequest(c.req.raw);
  } finally {
    await transport.close();
    await server.close();
  }
});

// Query-param tool invocation compatibility (GET /mcp?tool=...&args=...)
mcpRoutes.get("/", async (c) => {
  const tool = c.req.query("tool");
  if (!tool) {
    return c.json({ error: "Missing tool query parameter" }, 400);
  }
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(c.req.query("args") || "{}");
  } catch {
    return c.json({ error: "Invalid JSON in args query parameter" }, 400);
  }

  const handler = (
    mcpTools as unknown as Record<string, (a: unknown, u?: AuthUser) => Promise<unknown>>
  )[tool];
  if (!handler) {
    return c.json({ error: "Unknown tool" }, 400);
  }

  const result = await handler(args, c.get("user"));
  return c.json(result);
});

if (process.argv[1]?.endsWith("server.ts") || process.argv[1]?.endsWith("server.js")) {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
