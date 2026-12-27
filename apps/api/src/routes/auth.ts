import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { dietLevel, normalizeAllergen } from "../../../../packages/shared/index";
import { db, hasDatabase } from "../db";
import * as schema from "../db/schema";
import {
  type AppVariables,
  authMiddleware,
  createInMemoryUser,
  findInMemoryUserByEmail,
  hashPassword,
  hashToken,
  registerInMemoryToken,
  revokeInMemoryToken,
  stripPassword,
  toAuthUser,
  verifyPassword,
} from "../mcp/authMiddleware";

const signupSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(6),
  diet: dietLevel.default("veg"),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1).default("Pune"),
  address: z.string().nullable().optional(),
  budget: z.number().int().positive().nullable().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const router = new Hono<{ Variables: AppVariables }>();

router.post("/signup", async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = signupSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid signup payload", details: parsed.error.flatten() }, 400);
  }

  const data = parsed.data;
  const email = data.email.toLowerCase();
  const allergens = data.allergens.map(normalizeAllergen);
  const passwordHash = hashPassword(data.password);
  const token = `tg_user_${crypto.randomBytes(24).toString("hex")}`;
  const tokenHash = hashToken(token);

  if (hasDatabase) {
    const existing = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, email))
      .limit(1);
    if (existing[0]) {
      return c.json({ error: "Email already registered" }, 409);
    }

    const [created] = await db
      .insert(schema.users)
      .values({
        name: data.name,
        email,
        password: passwordHash,
        diet: data.diet,
        allergens,
        budget: data.budget ?? null,
        city: data.city,
        address: data.address ?? null,
      })
      .returning();

    await db.insert(schema.apiTokens).values({
      tokenHash,
      userId: created.id,
      expiresAt: null,
    });

    return c.json({ token, user: toAuthUser(created) }, 201);
  }

  if (findInMemoryUserByEmail(email)) {
    return c.json({ error: "Email already registered" }, 409);
  }

  const user = createInMemoryUser({
    name: data.name,
    email,
    passwordHash,
    diet: data.diet,
    allergens,
    budget: data.budget ?? null,
    city: data.city,
    address: data.address ?? null,
  });
  registerInMemoryToken(tokenHash, user.id, null);

  return c.json({ token, user }, 201);
});

router.post("/login", async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid login payload", details: parsed.error.flatten() }, 400);
  }

  const email = parsed.data.email.toLowerCase();
  const token = `tg_user_${crypto.randomBytes(24).toString("hex")}`;
  const tokenHash = hashToken(token);

  if (hasDatabase) {
    const rows = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, email))
      .limit(1);
    const u = rows[0];
    if (!u || !verifyPassword(parsed.data.password, u.password)) {
      return c.json({ error: "Invalid email or password" }, 401);
    }

    await db.insert(schema.apiTokens).values({
      tokenHash,
      userId: u.id,
      expiresAt: null,
    });

    return c.json({ token, user: toAuthUser(u) });
  }

  const memUser = findInMemoryUserByEmail(email);
  if (!memUser || !verifyPassword(parsed.data.password, memUser.passwordHash)) {
    return c.json({ error: "Invalid email or password" }, 401);
  }

  registerInMemoryToken(tokenHash, memUser.id, null);
  return c.json({ token, user: stripPassword(memUser) });
});

router.get("/profile", authMiddleware, (c) => {
  return c.json({ user: c.get("user") });
});

router.post("/signout", authMiddleware, async (c) => {
  const tokenHash = c.get("tokenHash");
  if (hasDatabase) {
    await db.delete(schema.apiTokens).where(eq(schema.apiTokens.tokenHash, tokenHash));
  } else {
    revokeInMemoryToken(tokenHash);
  }
  return c.json({ message: "signed out" });
});

export default router;
