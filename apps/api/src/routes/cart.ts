import { Hono } from "hono";
import { z } from "zod";
import { type AppVariables, authMiddleware } from "../mcp/authMiddleware";
import { addToCartSchema, handleAddToCart, handleViewCart } from "../mcp/tools";
import { clearUserCart, updateCartItemQty } from "../services/commerce";

const updateCartSchema = z.object({
  dishId: z.string().min(1),
  qty: z.number().int().min(0).max(50),
});

const router = new Hono<{ Variables: AppVariables }>();

router.use("*", authMiddleware);

router.get("/", async (c) => {
  const user = c.get("user");
  const cart = await handleViewCart({}, user);
  return c.json(cart);
});

router.post("/add", async (c) => {
  const user = c.get("user");
  const rawBody = await c.req.json().catch(() => null);
  const parsed = addToCartSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid add_to_cart payload", details: parsed.error.flatten() }, 400);
  }

  const result = await handleAddToCart(parsed.data, user);
  if (!result.success) {
    return c.json(result, 400);
  }
  return c.json(result);
});

router.post("/update", async (c) => {
  const user = c.get("user");
  const rawBody = await c.req.json().catch(() => null);
  const parsed = updateCartSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid update cart payload", details: parsed.error.flatten() }, 400);
  }

  const cart = await updateCartItemQty(user.id, parsed.data.dishId, parsed.data.qty);
  return c.json(cart);
});

router.delete("/", async (c) => {
  const user = c.get("user");
  const cart = await clearUserCart(user.id);
  return c.json(cart);
});

router.get("/:userId/view", async (c) => {
  const user = c.get("user");
  const paramUserId = Number(c.req.param("userId"));
  if (paramUserId !== user.id) {
    return c.json({ error: "Forbidden" }, 403);
  }
  const cart = await handleViewCart({}, user);
  return c.json(cart);
});

router.post("/:userId/add", async (c) => {
  const user = c.get("user");
  const paramUserId = Number(c.req.param("userId"));
  if (paramUserId !== user.id) {
    return c.json({ error: "Forbidden" }, 403);
  }
  const rawBody = await c.req.json().catch(() => null);
  const parsed = addToCartSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid add_to_cart payload", details: parsed.error.flatten() }, 400);
  }

  const result = await handleAddToCart(parsed.data, user);
  if (!result.success) {
    return c.json(result, 400);
  }
  return c.json(result);
});

export default router;
