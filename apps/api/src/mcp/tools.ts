import { z } from "zod";
import {
  type AuthUser,
  type DietLevel,
  type MenuGetInput,
  type RestaurantSearchInput,
  computeEtaMins,
  isDietCompatible,
  menuGetSchema,
  normalizeAllergen,
  restaurantSearchSchema,
} from "../../../../packages/shared/index";
import {
  addToCart,
  cancelOrder,
  placeOrder,
  previewOrder,
  sanitizeUntrustedText,
  trackOrder,
  viewCart,
} from "../services";
import {
  findCatalogDish,
  findCatalogRestaurant,
  listCatalogRestaurants,
} from "./catalog";

// --- Additional Zod Schemas for the 8 MCP Tools ---
export const addToCartSchema = z
  .object({
    dish_id: z.string().min(1).optional(),
    dishId: z.string().min(1).optional(),
    qty: z.number().int().positive().max(50).default(1),
  })
  .refine((v) => Boolean(v.dish_id || v.dishId), {
    message: "dish_id is required",
  });
export type AddToCartInput = z.infer<typeof addToCartSchema>;

export const viewCartSchema = z.object({});

export const previewOrderSchema = z.object({
  address: z.string().optional(),
});
export type PreviewOrderInput = z.infer<typeof previewOrderSchema>;

export const placeOrderSchema = z
  .object({
    confirmation_id: z.string().min(1).optional(),
    confirmationId: z.string().min(1).optional(),
    confirm_high_value: z.boolean().optional(),
    confirmHighValue: z.boolean().optional(),
    address: z.string().optional(),
  })
  .refine((v) => Boolean(v.confirmation_id || v.confirmationId), {
    message: "confirmation_id is required",
  });
export type PlaceOrderInput = z.infer<typeof placeOrderSchema>;

export const orderIdSchema = z
  .object({
    order_id: z.string().min(1).optional(),
    orderId: z.string().min(1).optional(),
  })
  .refine((v) => Boolean(v.order_id || v.orderId), {
    message: "order_id is required",
  });
export type OrderIdInput = z.infer<typeof orderIdSchema>;

const DEFAULT_USER_LAT = 18.51;
const DEFAULT_USER_LON = 73.85;

const SEARCH_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "for",
  "with",
  "without",
  "no",
  "in",
  "of",
  "to",
  "under",
  "below",
  "less",
  "than",
  "within",
  "around",
  "please",
  "want",
  "order",
  "get",
  "me",
  "give",
  "i",
  "am",
  "food",
  "meal",
  "breakfast",
  "lunch",
  "dinner",
  "something",
  "nice",
  "light",
  "rs",
  "inr",
  "minutes",
  "mins",
  "min",
  "veg",
  "vegetarian",
  "nonveg",
  "jain",
  "eggetarian",
]);

function extractSearchTerms(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[₹,?!.]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !/^\d+$/.test(t) && !SEARCH_STOP_WORDS.has(t));
}

// --- 1. search_restaurants ---
export async function handleSearchRestaurants(
  rawArgs: RestaurantSearchInput,
  user?: AuthUser
) {
  const args = restaurantSearchSchema.parse(rawArgs ?? {});
  const safeQuery = args.query ? sanitizeUntrustedText(args.query).toLowerCase() : undefined;
  const queryTerms = safeQuery ? extractSearchTerms(safeQuery) : [];
  const effectiveCity = args.city ?? user?.city;
  const effectiveDiet = args.diet ?? user?.diet;
  const effectiveMaxEta = args.maxEta ?? args.maxEtaMins;

  const restaurants = await listCatalogRestaurants();

  const scored = restaurants
    .map((r) => {
      const etaMins = computeEtaMins(
        DEFAULT_USER_LAT,
        DEFAULT_USER_LON,
        r.location?.lat ?? 18.52,
        r.location?.lon ?? 73.86,
        r.prepTimeMins
      );
      const haystack = `${r.name} ${r.cuisine} ${r.description ?? ""} ${r.dishes
        .map((d) => d.name)
        .join(" ")}`.toLowerCase();

      let matchScore = 0;
      if (queryTerms.length > 0) {
        if (safeQuery && haystack.includes(safeQuery)) {
          matchScore = queryTerms.length + 1;
        } else {
          matchScore = queryTerms.filter((t) => haystack.includes(t)).length;
        }
      }
      return { restaurant: r, etaMins, matchScore };
    })
    .filter(({ restaurant: r, etaMins, matchScore }) => {
      if (effectiveCity && r.city.toLowerCase() !== effectiveCity.toLowerCase()) {
        return false;
      }
      if (args.cuisine && !r.cuisine.toLowerCase().includes(args.cuisine.toLowerCase())) {
        return false;
      }
      if (args.minRating !== undefined && r.rating < args.minRating) {
        return false;
      }
      if (effectiveMaxEta !== undefined && etaMins > effectiveMaxEta) {
        return false;
      }
      if (effectiveDiet) {
        const hasCompatibleDish =
          r.dishes.length === 0 ||
          r.dishes.some((d) => {
            const dishDiet = d.diet ?? (d.veg ? "veg" : "nonveg");
            return isDietCompatible(effectiveDiet, dishDiet);
          });
        if (!hasCompatibleDish) return false;
      }
      if (args.maxPrice !== undefined && r.dishes.length > 0) {
        const hasAffordableDish = r.dishes.some((d) => d.price <= args.maxPrice!);
        if (!hasAffordableDish) return false;
      }
      if (queryTerms.length > 0 && matchScore === 0) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.restaurant.open !== b.restaurant.open) return a.restaurant.open ? -1 : 1;
      if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
      return b.restaurant.rating - a.restaurant.rating;
    });

  return scored.map(({ restaurant: r, etaMins }) => ({
    id: r.id,
    name: sanitizeUntrustedText(r.name),
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    minOrder: r.minOrder,
    open: r.open,
    prepTimeMins: r.prepTimeMins,
    etaMins,
    description: r.description ? sanitizeUntrustedText(r.description) : undefined,
  }));
}

// --- 2. get_menu ---
export async function handleGetMenu(rawArgs: MenuGetInput, user?: AuthUser) {
  const args = menuGetSchema.parse(rawArgs);
  const restaurantId = (args.restaurant_id ?? args.restaurantId)!;
  const restaurant = await findCatalogRestaurant(restaurantId);
  if (!restaurant) {
    throw new Error(`Restaurant not found: ${restaurantId}`);
  }

  const effectiveDiet = args.diet ?? user?.diet;
  const userAllergens = new Set((user?.allergens ?? []).map(normalizeAllergen));

  const filteredDishes = restaurant.dishes
    .filter((d) => {
      if (d.available === false) return false;
      const dishDiet: DietLevel = d.diet ?? (d.veg ? "veg" : "nonveg");
      if (effectiveDiet && !isDietCompatible(effectiveDiet, dishDiet)) {
        return false;
      }
      if (args.maxPrice !== undefined && d.price > args.maxPrice) {
        return false;
      }
      if (
        args.spiceLevel &&
        d.spiceLevel.toLowerCase() !== args.spiceLevel.toLowerCase()
      ) {
        return false;
      }
      return true;
    })
    .map((d) => {
      const allergens = Array.from(d.allergens).map(normalizeAllergen);
      const containsUserAllergen = allergens.some((a) => userAllergens.has(a));
      return {
        id: d.id,
        name: sanitizeUntrustedText(d.name),
        price: d.price,
        veg: d.veg,
        diet: d.diet ?? (d.veg ? "veg" : "nonveg"),
        spiceLevel: d.spiceLevel,
        allergens,
        containsUserAllergen,
        description: d.description ? sanitizeUntrustedText(d.description) : undefined,
      };
    });

  return {
    restaurant: {
      id: restaurant.id,
      name: sanitizeUntrustedText(restaurant.name),
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      rating: restaurant.rating,
      open: restaurant.open,
      prepTimeMins: restaurant.prepTimeMins,
      description: restaurant.description
        ? sanitizeUntrustedText(restaurant.description)
        : undefined,
    },
    dishes: filteredDishes,
  };
}

// --- 3. add_to_cart ---
export async function handleAddToCart(rawArgs: AddToCartInput, user?: AuthUser) {
  const args = addToCartSchema.parse(rawArgs);
  const dishId = (args.dish_id ?? args.dishId)!;
  const userId = user?.id ?? 0;
  const userDiet: DietLevel = user?.diet ?? "veg";
  const userAllergens = (user?.allergens ?? []).map(normalizeAllergen);

  const found = await findCatalogDish(dishId);
  if (!found) {
    return {
      success: false,
      cartTotal: 0,
      etaMins: 0,
      requiresHighValueAck: false,
      reason: `Dish not found: ${dishId}`,
    };
  }

  return addToCart(
    userDiet,
    userAllergens,
    found.restaurant.open,
    found.dish,
    found.restaurant,
    userId,
    args.qty
  );
}

// --- 4. view_cart ---
export async function handleViewCart(_rawArgs: Record<string, never> = {}, user?: AuthUser) {
  const userId = user?.id ?? 0;
  const cart = await viewCart(userId);
  return {
    ...cart,
    dietSummary: user?.diet ?? cart.dietSummary,
  };
}

// --- 5. preview_order ---
export async function handlePreviewOrder(rawArgs: PreviewOrderInput = {}, user?: AuthUser) {
  const args = previewOrderSchema.parse(rawArgs ?? {});
  const userId = user?.id ?? 0;
  const cart = await viewCart(userId);

  if (cart.items.length === 0) {
    throw new Error("Cart is empty. Add at least one item before previewing an order.");
  }

  if (cart.restaurantId) {
    const restaurant = await findCatalogRestaurant(cart.restaurantId);
    if (restaurant && !restaurant.open) {
      throw new Error("Restaurant is currently closed.");
    }
  }

  return previewOrder(
    userId,
    cart.total,
    undefined,
    args.address ?? user?.address ?? ""
  );
}

// --- 6. place_order ---
export async function handlePlaceOrder(rawArgs: PlaceOrderInput, user?: AuthUser) {
  const args = placeOrderSchema.parse(rawArgs);
  const confirmationId = args.confirmation_id ?? args.confirmationId!;
  const confirmHighValue = args.confirm_high_value ?? args.confirmHighValue ?? false;
  const userId = user?.id ?? 0;
  const cart = await viewCart(userId);

  let restaurantOpen: boolean | undefined;
  const dishesById = new Map<string, Awaited<ReturnType<typeof findCatalogDish>> extends infer R ? R extends { dish: infer D } ? D : never : never>();

  if (cart.restaurantId) {
    const restaurant = await findCatalogRestaurant(cart.restaurantId);
    if (restaurant) {
      restaurantOpen = restaurant.open;
      for (const d of restaurant.dishes) {
        dishesById.set(d.id, d);
      }
    }
  }

  for (const item of cart.items) {
    if (!dishesById.has(item.dishId)) {
      const found = await findCatalogDish(item.dishId);
      if (found) {
        dishesById.set(found.dish.id, found.dish);
        if (restaurantOpen === undefined) restaurantOpen = found.restaurant.open;
      }
    }
  }

  return placeOrder(
    confirmationId,
    confirmHighValue,
    userId,
    cart.total > 0 ? cart.total : undefined,
    args.address ?? user?.address ?? "",
    {
      userDiet: user?.diet ?? "veg",
      userAllergens: (user?.allergens ?? []).map(normalizeAllergen),
      restaurantOpen,
      dishesById,
    }
  );
}

// --- 7. track_order ---
export async function handleTrackOrder(rawArgs: OrderIdInput, user?: AuthUser) {
  const args = orderIdSchema.parse(rawArgs);
  const orderId = (args.order_id ?? args.orderId)!;
  const userId = user?.id ?? 0;
  return trackOrder(orderId, userId);
}

// --- 8. cancel_order ---
export async function handleCancelOrder(rawArgs: OrderIdInput, user?: AuthUser) {
  const args = orderIdSchema.parse(rawArgs);
  const orderId = (args.order_id ?? args.orderId)!;
  const userId = user?.id ?? 0;
  return cancelOrder(orderId, userId);
}

// Export all 8 MCP tools
export const mcpTools = {
  search_restaurants: handleSearchRestaurants,
  get_menu: handleGetMenu,
  add_to_cart: handleAddToCart,
  view_cart: handleViewCart,
  preview_order: handlePreviewOrder,
  place_order: handlePlaceOrder,
  track_order: handleTrackOrder,
  cancel_order: handleCancelOrder,
};
