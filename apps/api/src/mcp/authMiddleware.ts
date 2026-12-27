import crypto from "node:crypto";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { type AuthUser, type DietLevel, normalizeAllergen } from "../../../../packages/shared/index";
import { db, hasDatabase } from "../db";
import * as schema from "../db/schema";

export type AppVariables = {
  user: AuthUser;
  tokenHash: string;
};

interface InMemoryUserRecord extends AuthUser {
  passwordHash: string;
}

interface InMemoryTokenRecord {
  tokenHash: string;
  userId: number;
  expiresAt: Date | null;
}

const inMemoryUsers = new Map<number, InMemoryUserRecord>();
const inMemoryUsersByEmail = new Map<string, InMemoryUserRecord>();
const inMemoryTokens = new Map<string, InMemoryTokenRecord>();
let nextInMemoryUserId = 1;

export function toAuthUser(record: {
  id: number;
  name: string;
  email: string;
  diet: string;
  allergens: string[] | null;
  budget: number | null;
  city: string;
  address: string | null;
}): AuthUser {
  return {
    id: record.id,
    name: record.name,
    email: record.email,
    diet: (record.diet as DietLevel) ?? "veg",
    allergens: Array.isArray(record.allergens)
      ? record.allergens.map(normalizeAllergen)
      : [],
    budget: record.budget ?? null,
    city: record.city,
    address: record.address ?? null,
  };
}

export function stripPassword(record: InMemoryUserRecord): AuthUser {
  const { passwordHash: _pw, ...authUser } = record;
  return authUser;
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(derived, "hex"));
}

export function createInMemoryUser(input: {
  name: string;
  email: string;
  passwordHash: string;
  diet?: DietLevel;
  allergens?: string[];
  budget?: number | null;
  city?: string;
  address?: string | null;
}): AuthUser {
  const id = nextInMemoryUserId++;
  const user: InMemoryUserRecord = {
    id,
    name: input.name,
    email: input.email.toLowerCase(),
    passwordHash: input.passwordHash,
    diet: input.diet ?? "veg",
    allergens: (input.allergens ?? []).map(normalizeAllergen),
    budget: input.budget ?? null,
    city: input.city ?? "Pune",
    address: input.address ?? null,
  };
  inMemoryUsers.set(id, user);
  inMemoryUsersByEmail.set(user.email, user);
  return stripPassword(user);
}

export function findInMemoryUserByEmail(email: string): InMemoryUserRecord | undefined {
  return inMemoryUsersByEmail.get(email.toLowerCase());
}

export function findInMemoryUserById(userId: number): AuthUser | undefined {
  const record = inMemoryUsers.get(userId);
  return record ? stripPassword(record) : undefined;
}

export function updateInMemoryUser(userId: number, patch: Partial<AuthUser>): AuthUser | undefined {
  const existing = inMemoryUsers.get(userId);
  if (!existing) return undefined;
  const updated: InMemoryUserRecord = {
    ...existing,
    ...patch,
    allergens: patch.allergens ? patch.allergens.map(normalizeAllergen) : existing.allergens,
  };
  inMemoryUsers.set(userId, updated);
  inMemoryUsersByEmail.set(updated.email, updated);
  return stripPassword(updated);
}

export function registerInMemoryToken(tokenHash: string, userId: number, expiresAt: Date | null = null): void {
  inMemoryTokens.set(tokenHash, { tokenHash, userId, expiresAt });
}

export function revokeInMemoryToken(tokenHash: string): void {
  inMemoryTokens.delete(tokenHash);
}

export async function resolveUserFromToken(rawToken: string): Promise<{ user: AuthUser; tokenHash: string } | null> {
  const tokenHash = hashToken(rawToken);

  if (hasDatabase) {
    const now = new Date();
    const rows = await db
      .select({
        user: schema.users,
        token: schema.apiTokens,
      })
      .from(schema.apiTokens)
      .innerJoin(schema.users, eq(schema.apiTokens.userId, schema.users.id))
      .where(
        and(
          eq(schema.apiTokens.tokenHash, tokenHash),
          or(isNull(schema.apiTokens.expiresAt), gt(schema.apiTokens.expiresAt, now))
        )
      )
      .limit(1);

    if (!rows[0]) return null;
    return {
      tokenHash,
      user: toAuthUser(rows[0].user),
    };
  }

  const tokenRecord = inMemoryTokens.get(tokenHash);
  if (!tokenRecord) return null;
  if (tokenRecord.expiresAt && tokenRecord.expiresAt <= new Date()) {
    inMemoryTokens.delete(tokenHash);
    return null;
  }

  const user = findInMemoryUserById(tokenRecord.userId);
  if (!user) return null;
  return { tokenHash, user };
}

export const authMiddleware = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
  const authHeader = c.req.header("authorization") || c.req.header("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Missing or invalid Authorization header" }, 401);
  }

  const rawToken = authHeader.slice("Bearer ".length).trim();
  if (!rawToken) {
    return c.json({ error: "Empty bearer token" }, 401);
  }

  const resolved = await resolveUserFromToken(rawToken);
  if (!resolved) {
    return c.json({ error: "Invalid or expired token" }, 401);
  }

  c.set("user", resolved.user);
  c.set("tokenHash", resolved.tokenHash);
  await next();
  return;
});
