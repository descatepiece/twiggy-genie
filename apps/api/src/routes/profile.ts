import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { dietLevel, normalizeAllergen } from "../../../../packages/shared/index";
import { db, hasDatabase } from "../db";
import * as schema from "../db/schema";
import {
  type AppVariables,
  authMiddleware,
  toAuthUser,
  updateInMemoryUser,
} from "../mcp/authMiddleware";

const updateProfileSchema = z.object({
  name: z.string().min(1).optional(),
  diet: dietLevel.optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().int().positive().nullable().optional(),
  city: z.string().min(1).optional(),
  address: z.string().nullable().optional(),
});

const router = new Hono<{ Variables: AppVariables }>();

router.use("*", authMiddleware);

router.get("/", (c) => {
  return c.json({ user: c.get("user") });
});

router.put("/", async (c) => {
  const user = c.get("user");
  const rawBody = await c.req.json().catch(() => null);
  const parsed = updateProfileSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid profile update", details: parsed.error.flatten() }, 400);
  }

  const patch = parsed.data;
  const normalizedAllergens = patch.allergens
    ? patch.allergens.map(normalizeAllergen)
    : undefined;

  if (hasDatabase) {
    const [updated] = await db
      .update(schema.users)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.diet !== undefined ? { diet: patch.diet } : {}),
        ...(normalizedAllergens !== undefined ? { allergens: normalizedAllergens } : {}),
        ...(patch.budget !== undefined ? { budget: patch.budget } : {}),
        ...(patch.city !== undefined ? { city: patch.city } : {}),
        ...(patch.address !== undefined ? { address: patch.address } : {}),
      })
      .where(eq(schema.users.id, user.id))
      .returning();

    if (!updated) {
      return c.json({ error: "User not found" }, 404);
    }

    return c.json({ user: toAuthUser(updated) });
  }

  const updated = updateInMemoryUser(user.id, {
    ...patch,
    ...(normalizedAllergens !== undefined ? { allergens: normalizedAllergens } : {}),
  });
  if (!updated) {
    return c.json({ error: "User not found" }, 404);
  }

  return c.json({ user: updated });
});

export default router;
