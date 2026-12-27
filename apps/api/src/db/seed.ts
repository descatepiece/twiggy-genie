import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { MongoClient } from "mongodb";
import { db, ensureSchema, hasDatabase, hasMongo, closePool } from "./index";
import * as schema from "./schema";
import { mapDatasetDiet, mapDatasetSpiceLevel } from "../../../../packages/shared/index";

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating?: number;
  minOrder?: number;
  min_order?: number;
  price_band?: number;
  open?: boolean;
  isOpen?: boolean;
  is_open?: boolean;
  open_hours?: string;
  prepTimeMins?: number;
  prep_time_mins?: number;
  location?: { lat: number; lon: number };
  lat?: number;
  lon?: number;
  lng?: number;
  description?: string;
}

interface RawDish {
  id: string;
  restaurantId?: string;
  restaurant_id?: string;
  name: string;
  description?: string;
  price: number;
  veg?: boolean;
  veg_type?: string;
  vegType?: string;
  jain_friendly?: boolean;
  jainFriendly?: boolean;
  diet?: string;
  spiceLevel?: string | number;
  spice_level?: string | number;
  prepMinutes?: number;
  prep_minutes?: number;
  rating?: number;
  allergens?: string[];
  available?: boolean;
}

function resolveDataDir(): string {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(__dirname, "../../../../data"),
    path.resolve(process.cwd(), "data"),
    path.resolve(process.cwd(), "../../data"),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "restaurants.json")) ||
      fs.existsSync(path.join(dir, "restaurants.csv"))
    ) {
      return dir;
    }
  }
  return candidates[0];
}

/**
 * Minimal RFC-4180 CSV parser (handles quoted fields, escaped quotes, and embedded commas/newlines).
 */
export function parseCsv(content: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const clean = content.replace(/^\uFEFF/, "");
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n" || (ch === "\r" && next === "\n")) {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
      if (ch === "\r") i++;
    } else if (ch === "\r") {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }

  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((cells) => {
    const record: Record<string, string> = {};
    headers.forEach((header, idx) => {
      record[header] = cells[idx] ?? "";
    });
    return record;
  });
}

function parseBool(value: string | boolean | undefined, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (!value) return fallback;
  const lower = value.trim().toLowerCase();
  if (["true", "1", "yes", "open"].includes(lower)) return true;
  if (["false", "0", "no", "closed"].includes(lower)) return false;
  return fallback;
}

function parseNumber(value: string | number | undefined, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseStringArray(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value.map((s) => String(s).trim()).filter(Boolean);
  if (!value) return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map((s) => String(s).trim()).filter(Boolean);
    } catch {
      // fall through to delimiter split
    }
  }
  return trimmed
    .split(/[;|,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadRestaurantsFromDir(dataDir: string): RawRestaurant[] {
  const jsonPath = path.join(dataDir, "restaurants.json");
  const csvPath = path.join(dataDir, "restaurants.csv");
  const byId = new Map<string, RawRestaurant>();

  if (fs.existsSync(jsonPath)) {
    const jsonRows = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as RawRestaurant[];
    for (const r of jsonRows) byId.set(r.id, r);
  }
  if (fs.existsSync(csvPath)) {
    const csvRows = parseCsv(fs.readFileSync(csvPath, "utf8"));
    for (const row of csvRows) {
      if (!row.id || byId.has(row.id)) continue;
      byId.set(row.id, {
        id: row.id,
        name: row.name,
        city: row.city,
        cuisine: row.cuisine,
        rating: parseNumber(row.rating, 4.0),
        minOrder: parseNumber(
          row.minOrder || row.min_order,
          row.price_band ? parseNumber(row.price_band, 1) * 100 : 100
        ),
        price_band: row.price_band ? parseNumber(row.price_band, 2) : undefined,
        open: parseBool(row.open ?? row.isOpen ?? row.is_open, true),
        open_hours: row.open_hours || undefined,
        prepTimeMins: parseNumber(row.prepTimeMins || row.prep_time_mins, 20),
        lat: row.lat ? parseNumber(row.lat, 18.52) : undefined,
        lon: row.lon ? parseNumber(row.lon, 73.86) : undefined,
        lng: row.lng ? parseNumber(row.lng, 73.86) : undefined,
        description: row.description || undefined,
      });
    }
  }

  return Array.from(byId.values());
}

export function loadDishesFromDir(dataDir: string): RawDish[] {
  const jsonPath = path.join(dataDir, "dishes.json");
  const csvPath = path.join(dataDir, "dishes.csv");
  const byId = new Map<string, RawDish>();

  if (fs.existsSync(jsonPath)) {
    const jsonRows = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as RawDish[];
    for (const d of jsonRows) byId.set(d.id, d);
  }
  if (fs.existsSync(csvPath)) {
    const csvRows = parseCsv(fs.readFileSync(csvPath, "utf8"));
    for (const row of csvRows) {
      if (!row.id || byId.has(row.id)) continue;
      byId.set(row.id, {
        id: row.id,
        restaurantId: row.restaurantId || row.restaurant_id,
        name: row.name,
        description: row.description || undefined,
        price: parseNumber(row.price, 0),
        veg: row.veg ? parseBool(row.veg, true) : undefined,
        veg_type: row.veg_type || row.vegType || undefined,
        jain_friendly:
          row.jain_friendly !== undefined ? parseBool(row.jain_friendly, false) : undefined,
        diet: row.diet || undefined,
        spiceLevel: row.spiceLevel || row.spice_level || "medium",
        prep_minutes: row.prep_minutes ? parseNumber(row.prep_minutes, 15) : undefined,
        rating: row.rating ? parseNumber(row.rating, 4.0) : undefined,
        allergens: parseStringArray(row.allergens),
        available: parseBool(row.available, true),
      });
    }
  }

  return Array.from(byId.values());
}

export async function seedDatabase(): Promise<{
  restaurantsCount: number;
  dishesCount: number;
  postgresSeeded: boolean;
  mongoSeeded: boolean;
}> {
  const dataDir = resolveDataDir();
  const rawRestaurants = loadRestaurantsFromDir(dataDir);
  const rawDishes = loadDishesFromDir(dataDir);

  if (rawRestaurants.length === 0 || rawDishes.length === 0) {
    throw new Error(
      `Seed data not found in ${dataDir}. Expected restaurants.(json|csv) and dishes.(json|csv).`
    );
  }

  const normalizedRestaurants = rawRestaurants.map((r) => {
    const lon = r.lon ?? r.lng;
    const minOrder = r.minOrder ?? r.min_order ?? (r.price_band ? r.price_band * 100 : 100);
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating ?? 4.0,
      minOrder,
      open: r.open ?? r.isOpen ?? r.is_open ?? true,
      prepTimeMins: r.prepTimeMins ?? r.prep_time_mins ?? 20,
      location:
        r.location ??
        (r.lat !== undefined && lon !== undefined ? { lat: r.lat, lon } : { lat: 18.52, lon: 73.86 }),
      description: r.description ?? null,
    };
  });

  const normalizedDishes = rawDishes.map((d) => {
    const diet = mapDatasetDiet(d);
    return {
      id: d.id,
      name: d.name,
      restaurantId: d.restaurantId ?? d.restaurant_id ?? null,
      price: d.price,
      veg: d.veg ?? (diet === "jain" || diet === "veg"),
      diet,
      spiceLevel: mapDatasetSpiceLevel(d.spiceLevel ?? d.spice_level),
      allergens: Array.isArray(d.allergens) ? d.allergens : [],
      description: d.description ?? null,
      available: d.available ?? true,
    };
  });

  let postgresSeeded = false;
  if (hasDatabase) {
    await ensureSchema();
    const restBatchSize = 100;
    for (let i = 0; i < normalizedRestaurants.length; i += restBatchSize) {
      const batch = normalizedRestaurants.slice(i, i + restBatchSize);
      await db
        .insert(schema.restaurants)
        .values(batch)
        .onConflictDoUpdate({
          target: schema.restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            rating: sql`excluded.rating`,
            minOrder: sql`excluded.min_order`,
            open: sql`excluded.open`,
            prepTimeMins: sql`excluded.prep_time_mins`,
            location: sql`excluded.location`,
            description: sql`excluded.description`,
          },
        });
    }

    const dishBatchSize = 250;
    for (let i = 0; i < normalizedDishes.length; i += dishBatchSize) {
      const batch = normalizedDishes.slice(i, i + dishBatchSize);
      await db
        .insert(schema.dishes)
        .values(batch)
        .onConflictDoUpdate({
          target: schema.dishes.id,
          set: {
            name: sql`excluded.name`,
            restaurantId: sql`excluded.restaurant_id`,
            price: sql`excluded.price`,
            veg: sql`excluded.veg`,
            diet: sql`excluded.diet`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            description: sql`excluded.description`,
            available: sql`excluded.available`,
          },
        });
    }
    postgresSeeded = true;
    console.log(`[seed] Upserted ${normalizedRestaurants.length} restaurants and ${normalizedDishes.length} dishes into Postgres.`);
  } else {
    console.log(`[seed] DATABASE_URL not set; skipping Postgres upsert (validated ${normalizedRestaurants.length} restaurants, ${normalizedDishes.length} dishes).`);
  }

  let mongoSeeded = false;
  if (hasMongo && process.env.MONGODB_URI) {
    const client = new MongoClient(process.env.MONGODB_URI);
    try {
      await client.connect();
      const mdb = client.db(process.env.MONGODB_DB || "twiggy_genie");
      if (normalizedRestaurants.length > 0) {
        await mdb.collection("restaurants").bulkWrite(
          normalizedRestaurants.map((r) => ({
            updateOne: { filter: { id: r.id }, update: { $set: r }, upsert: true },
          }))
        );
      }
      if (normalizedDishes.length > 0) {
        await mdb.collection("dishes").bulkWrite(
          normalizedDishes.map((d) => ({
            updateOne: { filter: { id: d.id }, update: { $set: d }, upsert: true },
          }))
        );
      }
      mongoSeeded = true;
      console.log(`[seed] Upserted ${normalizedRestaurants.length} restaurants and ${normalizedDishes.length} dishes into MongoDB.`);
    } finally {
      await client.close();
    }
  }

  return {
    restaurantsCount: normalizedRestaurants.length,
    dishesCount: normalizedDishes.length,
    postgresSeeded,
    mongoSeeded,
  };
}

if (process.argv[1]?.endsWith("seed.ts") || process.argv[1]?.endsWith("seed.js")) {
  seedDatabase()
    .then(async (res) => {
      console.log("[seed] Done:", res);
      await closePool();
    })
    .catch(async (err) => {
      console.error("[seed] Failed:", err);
      await closePool();
      process.exit(1);
    });
}
