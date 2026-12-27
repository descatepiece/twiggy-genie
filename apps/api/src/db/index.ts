import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import Redis from "ioredis";
import * as schema from "./schema";
import dotenv from "dotenv";

dotenv.config();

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
