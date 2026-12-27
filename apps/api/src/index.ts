import "dotenv/config";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { logger } from "hono/logger";
import { cors } from "hono/cors";
import { authMiddleware } from "./mcp/authMiddleware";
import { mcpRoutes } from "./mcp/server";
import searchRestaurants from "./routes/restaurants";
import evalRoutes from "./routes/eval";
import profileRoutes from "./routes/profile";
import authRoutes from "./routes/auth";
import cartRoutes from "./routes/cart";
import ordersRoutes from "./routes/orders";
import { ensureSchema } from "./db";
import { startSimulator } from "./services/simulator";

const app = new Hono();

const envOrigins = [process.env.ALLOWED_ORIGINS, process.env.FRONTEND_URL]
  .filter(Boolean)
  .flatMap((value) => value!.split(","))
  .map((u) => u.trim().replace(/\/$/, ""))
  .filter(Boolean);

const allowedOrigins = new Set([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  ...envOrigins,
]);

// Middleware
app.use("*", logger());
app.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin) return "*";
      if (allowedOrigins.has(origin) || origin.endsWith(".vercel.app")) {
        return origin;
      }
      return undefined;
    },
    credentials: true,
    allowHeaders: ["Content-Type", "Authorization", "Accept", "Mcp-Session-Id"],
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  })
);

// Root & Health check
app.get("/", (c) =>
  c.json({
    name: "Twiggy Genie API",
    status: "ok",
    endpoints: {
      health: "GET /health",
      evalToken: "POST /api/eval/token",
      mcp: "POST /mcp (Streamable HTTP) & GET /mcp",
      auth: "/auth/*",
      profile: "/profile/*",
      restaurants: "/restaurants/*",
      cart: "/cart/*",
      orders: "/orders/*",
    },
  })
);
app.get("/health", (c) => c.json({ ok: true, service: "twiggy-api" }));

// Public eval & auth routes
app.route("/api/eval", evalRoutes);
app.route("/auth", authRoutes);

// Route: /mcp - Streamable HTTP MCP endpoint (POST /mcp & GET /mcp)
app.route("/mcp", mcpRoutes);

// Protected routes
app.use("/profile/*", authMiddleware);
app.use("/cart/*", authMiddleware);
app.use("/orders/*", authMiddleware);

app.route("/profile", profileRoutes);
app.route("/restaurants", searchRestaurants);
app.route("/cart", cartRoutes);
app.route("/orders", ordersRoutes);

app.onError((err, c) => {
  console.error("[api] Unhandled error:", err.message);
  return c.json({ error: "Internal server error" }, 500);
});

const port = Number(process.env.PORT || 3001);

if (process.env.NODE_ENV !== "test") {
  void ensureSchema().catch((err) => {
    console.error("[db] Schema bootstrap failed:", (err as Error).message);
  });
  startSimulator();
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`[api] Twiggy Genie API listening on http://localhost:${info.port}`);
  });
}

export default app;
