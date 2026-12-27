/**
 * Twiggy Genie — Shared Types & Zod Schemas
 * Diet/allergen hierarchy: jain(1) < veg(2) < eggetarian(3) < nonveg(4)
 * Allergen normalization: peanut/groundnut → peanuts, milk → dairy, etc.
 */

import { z } from "zod";

// --- Diet Levels (strict hierarchy) ---
export const dietLevel = z.enum(["jain", "veg", "eggetarian", "nonveg"]);
export type DietLevel = z.infer<typeof dietLevel>;

export const dietOrder: Record<DietLevel, number> = {
  jain: 1,
  veg: 2,
  eggetarian: 3,
  nonveg: 4,
};

export function isDietCompatible(userDiet: DietLevel, dishDiet: DietLevel): boolean {
  return dietOrder[dishDiet] <= dietOrder[userDiet];
}

// --- Allergen Canonicalization ---
export const canonicalAllergens = [
  "peanuts",
  "tree nuts",
  "dairy",
  "egg",
  "gluten",
  "soy",
  "shellfish",
  "fish",
  "sesame",
] as const;

export const allergenEnum = z.enum(canonicalAllergens);
export const allergenSet = z.set(allergenEnum);
export type AllergenSet = z.infer<typeof allergenSet>;

export function normalizeAllergen(term: string): string {
  const map: Record<string, string> = {
    peanut: "peanuts",
    groundnut: "peanuts",
    milk: "dairy",
    eggs: "egg",
    wheat: "gluten",
    soya: "soy",
    nuts: "tree nuts",
    "tree nut": "tree nuts",
    tree_nut: "tree nuts",
    tree_nuts: "tree nuts",
    cashew: "tree nuts",
    almond: "tree nuts",
  };
  const key = term.toLowerCase().trim();
  return map[key] || key;
}

export function mapDatasetDiet(input: {
  diet?: string;
  veg_type?: string;
  vegType?: string;
  jain_friendly?: boolean;
  jainFriendly?: boolean;
  veg?: boolean;
}): DietLevel {
  if (input.jain_friendly === true || input.jainFriendly === true) return "jain";
  if (input.diet) {
    const d = input.diet.toLowerCase().trim();
    if (d === "jain" || d === "veg" || d === "eggetarian" || d === "nonveg") return d;
    if (d === "egg") return "eggetarian";
  }
  const vt = (input.veg_type ?? input.vegType ?? "").toLowerCase().trim();
  if (vt === "egg" || vt === "eggetarian") return "eggetarian";
  if (vt === "nonveg" || vt === "non-veg") return "nonveg";
  if (vt === "veg") return "veg";
  if (input.veg === false) return "nonveg";
  return "veg";
}

export function mapDatasetSpiceLevel(
  input: string | number | undefined
): "mild" | "medium" | "hot" {
  if (typeof input === "number") {
    if (input <= 2) return "mild";
    if (input === 3) return "medium";
    return "hot";
  }
  if (typeof input === "string") {
    const trimmed = input.trim().toLowerCase();
    const num = Number(trimmed);
    if (!Number.isNaN(num) && trimmed !== "") return mapDatasetSpiceLevel(num);
    if (trimmed === "mild" || trimmed === "low") return "mild";
    if (trimmed === "hot" || trimmed === "spicy" || trimmed === "high") return "hot";
  }
  return "medium";
}

// --- Zod Schemas for MCP Tools ---
export const restaurantSearchSchema = z.object({
  query: z.string().optional(),
  cuisine: z.string().optional(),
  city: z.string().optional(),
  diet: dietLevel.optional(),
  maxPrice: z.number().int().optional(),
  minRating: z.number().min(0).max(5).optional(),
  maxEta: z.number().int().positive().optional(),
  maxEtaMins: z.number().int().positive().optional(),
});

export type RestaurantSearchInput = z.infer<typeof restaurantSearchSchema>;

export const menuGetSchema = z
  .object({
    restaurant_id: z.string().min(1).optional(),
    restaurantId: z.string().min(1).optional(),
    diet: dietLevel.optional(),
    maxPrice: z.number().int().optional(),
    spiceLevel: z.string().optional(),
  })
  .refine((v) => Boolean(v.restaurant_id || v.restaurantId), {
    message: "restaurant_id is required",
  });

export type MenuGetInput = z.infer<typeof menuGetSchema>;

// --- ETA Formula ---
/**
 * Haversine-based ETA calculation.
 * ETA in minutes = prepTimeMins + travelTimeMins(userCoords, restaurantCoords)
 * travelTimeMins = distanceKm / 30 * 60 (assuming ~30 km/h average speed)
 */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.asin(Math.sqrt(a));
  return R * c;
}

export function computeEtaMins(
  userLat: number,
  userLon: number,
  restLat: number,
  restLon: number,
  prepTimeMins: number
): number {
  const travelKm = haversineKm(userLat, userLon, restLat, restLon);
  const travelMins = Math.round((travelKm / 30) * 60); // 30 km/h average
  return prepTimeMins + travelMins;
}

// --- Domain Types ---
export type OrderStatusType =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  diet: DietLevel;
  allergens: string[];
  budget: number | null;
  city: string;
  address: string | null;
}

export interface Dish {
  id: string;
  name: string;
  price: number;
  veg: boolean;
  diet?: DietLevel;
  spiceLevel: "mild" | "medium" | "hot";
  allergens: AllergenSet | string[];
  description?: string;
  available?: boolean;
  prepTimeMins?: number;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  minOrder: number;
  open: boolean;
  dishes: Dish[];
  prepTimeMins: number;
  location?: { lat: number; lon: number };
  description?: string;
}
