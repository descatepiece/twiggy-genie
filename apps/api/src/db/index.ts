import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import Redis from "ioredis";
import * as schema from "./schema";
import dotenv from "dotenv";

if (process.env.NODE_ENV !== "test") {
  dotenv.config();
}

export const hasDatabase = Boolean(process.env.DATABASE_URL);
export const hasRedis = Boolean(process.env.REDIS_URL);
export const hasMongo = Boolean(process.env.MONGODB_URI);

if (!hasDatabase) {
  console.warn("[db] DATABASE_URL is not set; using in-memory fallback where supported.");
}
if (!hasRedis) {
  console.warn("[redis] REDIS_URL is not set; using in-memory cart/lock fallback.");
}

// Pool does not open a socket until queried, so exporting db is safe even without DATABASE_URL.
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

pool.on("error", (err) => {
  console.error("[db] Unexpected Postgres pool error:", err.message);
});

export const db = drizzle(pool, { schema });

let schemaReadyPromise: Promise<void> | null = null;

/**
 * Idempotently creates the Postgres tables if they do not exist yet.
 * Prevents 500 errors on fresh Neon/Postgres deployments before migrations are run.
 */
export async function ensureSchema(): Promise<void> {
  if (!hasDatabase) return;
  if (!schemaReadyPromise) {
    schemaReadyPromise = pool
      .query(`
        CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          password TEXT NOT NULL,
          diet TEXT NOT NULL DEFAULT 'veg',
          allergens JSON DEFAULT '[]'::json,
          budget INTEGER,
          city TEXT NOT NULL DEFAULT 'Pune',
          address TEXT,
          created_at TIMESTAMP DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS api_tokens (
          token_hash TEXT PRIMARY KEY,
          user_id INTEGER REFERENCES users(id),
          expires_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS restaurants (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          city TEXT NOT NULL,
          cuisine TEXT NOT NULL,
          rating REAL NOT NULL DEFAULT 0,
          min_order INTEGER NOT NULL DEFAULT 0,
          open BOOLEAN NOT NULL DEFAULT TRUE,
          prep_time_mins INTEGER NOT NULL DEFAULT 20,
          location JSON,
          description TEXT
        );
        CREATE TABLE IF NOT EXISTS dishes (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          restaurant_id TEXT REFERENCES restaurants(id),
          price INTEGER NOT NULL,
          veg BOOLEAN NOT NULL DEFAULT FALSE,
          diet TEXT NOT NULL DEFAULT 'veg',
          spice_level TEXT NOT NULL DEFAULT 'medium',
          allergens JSON DEFAULT '[]'::json,
          description TEXT,
          available BOOLEAN NOT NULL DEFAULT TRUE
        );
        CREATE TABLE IF NOT EXISTS order_confirmations (
          id SERIAL PRIMARY KEY,
          confirmation_id TEXT NOT NULL UNIQUE,
          user_id INTEGER REFERENCES users(id),
          cart_hash TEXT NOT NULL,
          total INTEGER NOT NULL,
          requires_high_value_ack BOOLEAN NOT NULL DEFAULT FALSE,
          expires_at TIMESTAMP NOT NULL,
          used_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS orders (
          id SERIAL PRIMARY KEY,
          order_id TEXT NOT NULL UNIQUE,
          user_id INTEGER REFERENCES users(id),
          confirmation_id TEXT REFERENCES order_confirmations(confirmation_id),
          status TEXT NOT NULL DEFAULT 'PLACED',
          total INTEGER NOT NULL,
          address TEXT,
          items JSON DEFAULT '[]'::json,
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
        );
      `)
      .then(() => undefined)
      .catch((err) => {
        schemaReadyPromise = null;
        throw err;
      });
  }
  return schemaReadyPromise;
}

let redisClient: Redis | null = null;

export function getRedis(): Redis | null {
  if (!hasRedis) return null;
  if (!redisClient) {
    redisClient = new Redis(process.env.REDIS_URL!, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
    });
    redisClient.on("error", (err) => {
      console.error("[redis] Redis error:", err.message);
    });
  }
  return redisClient;
}

export async function closePool(): Promise<void> {
  if (hasDatabase) {
    await pool.end();
  }
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
  }
}
