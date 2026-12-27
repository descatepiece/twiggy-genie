import crypto from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { dietLevel, normalizeAllergen } from "../../../../packages/shared/index";
import { db, ensureSchema, hasDatabase } from "../db";
import * as schema from "../db/schema";
import {
  createInMemoryUser,
  hashPassword,
  hashToken,
  registerInMemoryToken,
} from "../mcp/authMiddleware";

const evalTokenSchema = z.object({
  diet: dietLevel.default("veg"),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1).default("Pune"),
  budget: z.number().int().positive().nullable().optional(),
  address: z.string().optional(),
});

const router = new Hono();

router.post("/token", async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = evalTokenSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid eval token payload", details: parsed.error.flatten() }, 400);
  }

  const { diet, city, budget, address } = parsed.data;
  const allergens = parsed.data.allergens.map(normalizeAllergen);
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const email = `eval_${suffix}@twiggy.local`;
  const token = `tg_eval_${crypto.randomBytes(24).toString("hex")}`;
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  if (hasDatabase) {
    await ensureSchema();
    const [createdUser] = await db
      .insert(schema.users)
      .values({
        name: `Eval User ${suffix}`,
        email,
        password: hashPassword(crypto.randomBytes(16).toString("hex")),
        diet,
        allergens,
        budget: budget ?? null,
        city,
        address: address ?? `${city} Eval Address`,
      })
      .returning();

    await db.insert(schema.apiTokens).values({
      tokenHash,
      userId: createdUser.id,
      expiresAt,
    });
  } else {
    const user = createInMemoryUser({
      name: `Eval User ${suffix}`,
      email,
      passwordHash: hashPassword(crypto.randomBytes(16).toString("hex")),
      diet,
      allergens,
      budget: budget ?? null,
      city,
      address: address ?? `${city} Eval Address`,
    });
    registerInMemoryToken(tokenHash, user.id, expiresAt);
  }

  return c.json({ token }, 201);
});

export default router;
