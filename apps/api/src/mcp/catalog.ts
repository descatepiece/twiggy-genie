import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { MongoClient } from "mongodb";
import {
  type DietLevel,
  type Dish,
  type Restaurant,
  mapDatasetDiet,
  mapDatasetSpiceLevel,
  normalizeAllergen,
} from "../../../../packages/shared/index";
import { db, hasDatabase, hasMongo } from "../db";
import * as schema from "../db/schema";

const FALLBACK_RESTAURANTS: Restaurant[] = [
  {
    id: "rest_pune_spice",
    name: "Spice Garden",
    city: "Pune",
    cuisine: "North Indian",
    rating: 4.5,
    minOrder: 150,
    open: true,
    prepTimeMins: 20,
    location: { lat: 18.5204, lon: 73.8567 },
    description: "Authentic homestyle North Indian curries and tandoor breads.",
    dishes: [
      {
        id: "dish_paneer_tikka",
        name: "Paneer Tikka Masala",
        price: 320,
        veg: true,
        diet: "veg",
        spiceLevel: "medium",
        allergens: ["dairy"],
        description: "Char-grilled cottage cheese in rich tomato gravy.",
        available: true,
      },
      {
        id: "dish_jain_dal",
        name: "Jain Dal Tadka",
        price: 210,
        veg: true,
        diet: "jain",
        spiceLevel: "mild",
        allergens: [],
        description: "Yellow lentils tempered without onion or garlic.",
        available: true,
      },
      {
        id: "dish_butter_chicken",
        name: "Butter Chicken",
        price: 380,
        veg: false,
        diet: "nonveg",
        spiceLevel: "mild",
        allergens: ["dairy"],
        description: "Tandoori chicken simmered in creamy tomato sauce.",
        available: true,
      },
      {
        id: "dish_peanut_chaat",
        name: "Masala Peanut Chaat",
        price: 140,
        veg: true,
        diet: "veg",
        spiceLevel: "hot",
        allergens: ["peanuts"],
        description: "Roasted peanuts tossed with spices and lemon.",
        available: true,
      },
    ],
  },
  {
    id: "rest_pune_udupi",
    name: "Udupi Sagar",
    city: "Pune",
    cuisine: "South Indian",
    rating: 4.6,
    minOrder: 100,
    open: true,
    prepTimeMins: 15,
    location: { lat: 18.515, lon: 73.845 },
    description: "Crispy dosas, idlis, and filter coffee.",
    dishes: [
      {
        id: "dish_masala_dosa",
        name: "Masala Dosa",
        price: 140,
        veg: true,
        diet: "veg",
        spiceLevel: "mild",
        allergens: [],
        description: "Golden rice crepe with spiced potato filling.",
        available: true,
      },
      {
        id: "dish_egg_dosa",
        name: "Egg Roast Dosa",
        price: 190,
        veg: false,
        diet: "eggetarian",
        spiceLevel: "medium",
        allergens: ["egg"],
        description: "Crispy dosa topped with spiced egg.",
        available: true,
      },
    ],
  },
  {
    id: "rest_pune_closed",
    name: "Midnight Wok",
    city: "Pune",
    cuisine: "Chinese",
    rating: 4.2,
    minOrder: 200,
    open: false,
    prepTimeMins: 25,
    location: { lat: 18.53, lon: 73.87 },
    description: "Late-night Indo-Chinese bowls and noodles.",
    dishes: [
      {
        id: "dish_veg_hakka",
        name: "Veg Hakka Noodles",
        price: 220,
        veg: true,
        diet: "veg",
        spiceLevel: "medium",
        allergens: ["gluten", "soy"],
        description: "Wok-tossed noodles with crisp vegetables.",
        available: true,
      },
    ],
  },
  {
    id: "rest_blr_meghana",
    name: "Meghana Foods",
    city: "Bangalore",
    cuisine: "Biryani",
    rating: 4.7,
    minOrder: 200,
    open: true,
    prepTimeMins: 25,
    location: { lat: 12.9716, lon: 77.5946 },
    description: "Famous Andhra-style biryanis and starters.",
    dishes: [
      {
        id: "dish_veg_biryani",
        name: "Special Veg Biryani",
        price: 290,
        veg: true,
        diet: "veg",
        spiceLevel: "hot",
        allergens: ["dairy"],
        description: "Fragrant basmati rice with spiced vegetables.",
        available: true,
      },
      {
        id: "dish_chicken_biryani",
        name: "Boneless Chicken Biryani",
        price: 360,
        veg: false,
        diet: "nonveg",
        spiceLevel: "hot",
        allergens: ["dairy"],
        description: "Signature Andhra boneless chicken biryani.",
        available: true,
      },
    ],
  },
];

let cachedDataCatalog: Restaurant[] | null = null;
let mongoClient: MongoClient | null = null;

function resolveDataDir(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "data"),
    path.resolve(process.cwd(), "../../data"),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "restaurants.json")) &&
      fs.existsSync(path.join(dir, "dishes.json"))
    ) {
      return dir;
    }
  }
  return null;
}

function normalizeRawDish(d: Record<string, unknown>): { restaurantId: string; dish: Dish } | null {
  const restaurantId = String(d.restaurantId ?? d.restaurant_id ?? "");
  if (!restaurantId) return null;
  const diet = mapDatasetDiet({
    diet: d.diet as string | undefined,
    veg_type: d.veg_type as string | undefined,
    vegType: d.vegType as string | undefined,
    jain_friendly: d.jain_friendly as boolean | undefined,
    jainFriendly: d.jainFriendly as boolean | undefined,
    veg: d.veg as boolean | undefined,
  });
  return {
    restaurantId,
    dish: {
      id: String(d.id ?? d._id),
      name: String(d.name),
      price: Number(d.price ?? 0),
      veg: diet === "veg" || diet === "jain",
      diet,
      spiceLevel: mapDatasetSpiceLevel((d.spiceLevel ?? d.spice_level) as string | number | undefined),
      allergens: Array.isArray(d.allergens)
        ? d.allergens.map((a) => normalizeAllergen(String(a)))
        : [],
      description: d.description ? String(d.description) : undefined,
      available: d.available !== false,
      prepTimeMins:
        d.prepTimeMins !== undefined
          ? Number(d.prepTimeMins)
          : d.prep_minutes !== undefined
            ? Number(d.prep_minutes)
            : undefined,
    },
  };
}

function normalizeRawRestaurant(
  r: Record<string, unknown>,
  dishMap: Map<string, Dish[]>
): Restaurant {
  const id = String(r.id ?? r._id);
  const lon = r.lon ?? r.lng;
  const location =
    (r.location as { lat: number; lon: number } | undefined) ??
    (r.lat !== undefined && lon !== undefined
      ? { lat: Number(r.lat), lon: Number(lon) }
      : undefined);
  const minOrder =
    r.minOrder !== undefined
      ? Number(r.minOrder)
      : r.min_order !== undefined
        ? Number(r.min_order)
        : r.price_band !== undefined
          ? Number(r.price_band) * 100
          : 0;
  const dishes = dishMap.get(id) ?? [];
  const avgPrep =
    dishes.length > 0
      ? Math.round(dishes.reduce((sum, d) => sum + (d.prepTimeMins ?? 20), 0) / dishes.length)
      : 20;
  return {
    id,
    name: String(r.name),
    city: String(r.city),
    cuisine: String(r.cuisine),
    rating: Number(r.rating ?? 0),
    minOrder,
    open:
      r.open !== undefined
        ? Boolean(r.open)
        : r.isOpen !== undefined
          ? Boolean(r.isOpen)
          : r.is_open !== false,
    prepTimeMins: Number(r.prepTimeMins ?? r.prep_time_mins ?? avgPrep),
    location,
    description: r.description ? String(r.description) : undefined,
    dishes,
  };
}

function groupRawDishes(rawDishes: Array<Record<string, unknown>>): Map<string, Dish[]> {
  const dishMap = new Map<string, Dish[]>();
  for (const raw of rawDishes) {
    const normalized = normalizeRawDish(raw);
    if (!normalized) continue;
    const list = dishMap.get(normalized.restaurantId) ?? [];
    list.push(normalized.dish);
    dishMap.set(normalized.restaurantId, list);
  }
  return dishMap;
}

function loadJsonCatalog(): Restaurant[] | null {
  if (cachedDataCatalog) return cachedDataCatalog;
  const dataDir = resolveDataDir();
  if (!dataDir) return null;

  try {
    const rawRestaurants = JSON.parse(
      fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8")
    ) as Array<Record<string, unknown>>;
    const rawDishes = JSON.parse(
      fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8")
    ) as Array<Record<string, unknown>>;

    const dishMap = groupRawDishes(rawDishes);
    cachedDataCatalog = rawRestaurants.map((r) => normalizeRawRestaurant(r, dishMap));
    return cachedDataCatalog;
  } catch {
    return null;
  }
}

async function loadMongoCatalog(): Promise<Restaurant[] | null> {
  if (!hasMongo || !process.env.MONGODB_URI) return null;
  try {
    if (!mongoClient) {
      mongoClient = new MongoClient(process.env.MONGODB_URI);
      await mongoClient.connect();
    }
    const dbName = process.env.MONGODB_DB || "twiggy_genie";
    const mongoDb = mongoClient.db(dbName);
    const docs = await mongoDb.collection("restaurants").find({}).toArray();
    if (docs.length === 0) return null;

    const dishDocs = await mongoDb.collection("dishes").find({}).toArray();
    const dishMap = groupRawDishes(dishDocs as Array<Record<string, unknown>>);
    return docs.map((r) => normalizeRawRestaurant(r as Record<string, unknown>, dishMap));
  } catch {
    return null;
  }
}

function mapDbDish(d: typeof schema.dishes.$inferSelect): Dish {
  const allergens = Array.isArray(d.allergens) ? d.allergens.map(normalizeAllergen) : [];
  return {
    id: d.id,
    name: d.name,
    price: d.price,
    veg: d.veg,
    diet: (d.diet as DietLevel) ?? (d.veg ? "veg" : "nonveg"),
    spiceLevel: (d.spiceLevel as "mild" | "medium" | "hot") ?? "medium",
    allergens,
    description: d.description ?? undefined,
    available: d.available,
  };
}

export async function listCatalogRestaurants(): Promise<Restaurant[]> {
  const mongoCatalog = await loadMongoCatalog();
  if (mongoCatalog && mongoCatalog.length > 0) {
    return mongoCatalog;
  }

  if (hasDatabase) {
    try {
      const dbRestaurants = await db.select().from(schema.restaurants);
      if (dbRestaurants.length > 0) {
        const dbDishes = await db.select().from(schema.dishes);
        const dishMap = new Map<string, Dish[]>();
        for (const d of dbDishes) {
          if (!d.restaurantId) continue;
          const list = dishMap.get(d.restaurantId) ?? [];
          list.push(mapDbDish(d));
          dishMap.set(d.restaurantId, list);
        }
        return dbRestaurants.map((r) => ({
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          rating: r.rating,
          minOrder: r.minOrder,
          open: r.open,
          prepTimeMins: r.prepTimeMins,
          location: r.location ?? undefined,
          description: r.description ?? undefined,
          dishes: dishMap.get(r.id) ?? [],
        }));
      }
    } catch {
      // Fall back to data/*.json or built-in catalog
    }
  }

  return loadJsonCatalog() ?? FALLBACK_RESTAURANTS;
}

export async function findCatalogRestaurant(
  restaurantId: string
): Promise<Restaurant | undefined> {
  if (hasDatabase) {
    try {
      const rows = await db
        .select()
        .from(schema.restaurants)
        .where(eq(schema.restaurants.id, restaurantId))
        .limit(1);
      if (rows[0]) {
        const dishRows = await db
          .select()
          .from(schema.dishes)
          .where(eq(schema.dishes.restaurantId, restaurantId));
        return {
          id: rows[0].id,
          name: rows[0].name,
          city: rows[0].city,
          cuisine: rows[0].cuisine,
          rating: rows[0].rating,
          minOrder: rows[0].minOrder,
          open: rows[0].open,
          prepTimeMins: rows[0].prepTimeMins,
          location: rows[0].location ?? undefined,
          description: rows[0].description ?? undefined,
          dishes: dishRows.map(mapDbDish),
        };
      }
    } catch {
      // Fall back to JSON/built-in catalog
    }
  }
  const all = await listCatalogRestaurants();
  return all.find((r) => r.id === restaurantId);
}

export async function findCatalogDish(
  dishId: string
): Promise<{ dish: Dish; restaurant: Restaurant } | undefined> {
  if (hasDatabase) {
    try {
      const dishRows = await db
        .select()
        .from(schema.dishes)
        .where(eq(schema.dishes.id, dishId))
        .limit(1);
      if (dishRows[0] && dishRows[0].restaurantId) {
        const rest = await findCatalogRestaurant(dishRows[0].restaurantId);
        if (rest) {
          return { dish: mapDbDish(dishRows[0]), restaurant: rest };
        }
      }
    } catch {
      // Fall back to JSON/built-in catalog
    }
  }

  const all = await listCatalogRestaurants();
  for (const restaurant of all) {
    const dish = restaurant.dishes.find((d) => d.id === dishId);
    if (dish) {
      return { dish, restaurant };
    }
  }
  return undefined;
}
