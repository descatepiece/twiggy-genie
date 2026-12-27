import { Hono } from "hono";
import { z } from "zod";
import { dietLevel } from "../../../../packages/shared/index";
import { db, hasDatabase } from "../db";
import * as schema from "../db/schema";
import { authMiddleware } from "../mcp/authMiddleware";
import { handleGetMenu, handleSearchRestaurants } from "../mcp/tools";

const createRestaurantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  rating: z.number().min(0).max(5).default(0),
  minOrder: z.number().int().min(0).default(0),
  open: z.boolean().default(true),
  prepTimeMins: z.number().int().positive().default(20),
  location: z.object({ lat: z.number(), lon: z.number() }).optional(),
  description: z.string().optional(),
});

function parseOptionalNumber(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

const router = new Hono();

router.get("/", async (c) => {
  const dietParam = c.req.query("diet");
  const diet = dietParam ? dietLevel.safeParse(dietParam).data : undefined;

  const results = await handleSearchRestaurants({
    query: c.req.query("query") || undefined,
    cuisine: c.req.query("cuisine") || undefined,
    city: c.req.query("city") || undefined,
    diet,
    maxPrice: parseOptionalNumber(c.req.query("maxPrice")),
    minRating: parseOptionalNumber(c.req.query("minRating")),
    maxEtaMins: parseOptionalNumber(c.req.query("maxEtaMins")),
  });

  return c.json(results);
});

router.get("/:id", async (c) => {
  const restaurantId = c.req.param("id");
  const dietParam = c.req.query("diet");
  const diet = dietParam ? dietLevel.safeParse(dietParam).data : undefined;

  try {
    const menu = await handleGetMenu({
      restaurantId,
      diet,
      maxPrice: parseOptionalNumber(c.req.query("maxPrice")),
      spiceLevel: c.req.query("spiceLevel") || undefined,
    });
    return c.json(menu);
  } catch {
    return c.json({ error: "Restaurant not found" }, 404);
  }
});

router.post("/", authMiddleware, async (c) => {
  if (!hasDatabase) {
    return c.json({ error: "Database not configured" }, 503);
  }
  const rawBody = await c.req.json().catch(() => null);
  const parsed = createRestaurantSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid restaurant payload", details: parsed.error.flatten() }, 400);
  }
  const [inserted] = await db
    .insert(schema.restaurants)
    .values(parsed.data)
    .returning();
  return c.json(inserted, 201);
});

export default router;
