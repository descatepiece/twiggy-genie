import crypto from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import {
  type AllergenSet,
  type DietLevel,
  type Dish,
  type OrderStatusType,
  type Restaurant,
  computeEtaMins,
} from "../../../../packages/shared/index";
import { db, getRedis, hasDatabase } from "../db";
import * as schema from "../db/schema";
import {
  checkAllergens,
  checkDiet,
  checkHighValueAck,
  checkRestaurantOpen,
  validateAddToCart,
} from "./guardrails";
import { advanceStatus, getOrder, registerOrder } from "./simulator";

export type PlaceOrderErrorCode =
  | "CONFIRMATION_MISSING"
  | "CONFIRMATION_NOT_FOUND"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_ALREADY_USED"
  | "CONFIRMATION_USER_MISMATCH"
  | "CART_EMPTY"
  | "CART_HASH_MISMATCH"
  | "HIGH_VALUE_ACK_REQUIRED"
  | "RESTAURANT_CLOSED"
  | "DIET_INCOMPATIBLE"
  | "ALLERGEN_CONFLICT"
  | "DISH_UNAVAILABLE";

export interface PlaceOrderValidationContext {
  userDiet?: DietLevel;
  userAllergens?: AllergenSet | Iterable<string>;
  restaurantOpen?: boolean;
  dishesById?: Map<string, Dish>;
}

export class PlaceOrderError extends Error {
  constructor(
    public readonly code: PlaceOrderErrorCode,
    message: string
  ) {
    super(message);
    this.name = "PlaceOrderError";
  }
}

export interface CartItem {
  dishId: string;
  name: string;
  qty: number;
  price: number;
  diet?: DietLevel;
  allergens?: string[];
}

export interface CartState {
  restaurantId: string | null;
  items: CartItem[];
  subtotal: number;
  fees: number;
  total: number;
  etaMins: number;
  requiresHighValueAck: boolean;
  allergenSummary: string[];
  dietSummary: string;
}

interface ConfirmationRecord {
  confirmationId: string;
  userId: number;
  cartHash: string;
  total: number;
  requiresHighValueAck: boolean;
  expiresAt: Date;
  usedAt: Date | null;
}

const inMemoryCarts = new Map<string, CartState>();
const inMemoryConfirmations = new Map<string, ConfirmationRecord>();
const inMemoryOrders = new Map<
  string,
  { orderId: string; userId: number; status: OrderStatusType; total: number; address: string; items: CartItem[] }
>();

const CART_TTL_SECONDS = 3600;

function emptyCart(): CartState {
  return {
    restaurantId: null,
    items: [],
    subtotal: 0,
    fees: 0,
    total: 0,
    etaMins: 0,
    requiresHighValueAck: false,
    allergenSummary: [],
    dietSummary: "veg",
  };
}

async function readCart(userId: number): Promise<CartState> {
  const key = `cart:${userId}`;
  const redis = getRedis();
  if (redis) {
    try {
      const raw = await redis.get(key);
      if (raw) return JSON.parse(raw) as CartState;
    } catch {
      // Fall back to in-memory cart
    }
  }
  return inMemoryCarts.get(key) ?? emptyCart();
}

async function writeCart(userId: number, cart: CartState): Promise<void> {
  const key = `cart:${userId}`;
  inMemoryCarts.set(key, cart);
  const redis = getRedis();
  if (redis) {
    try {
      await redis.set(key, JSON.stringify(cart), "EX", CART_TTL_SECONDS);
    } catch {
      // Ignore Redis write failure in fallback mode
    }
  }
}

async function clearCart(userId: number): Promise<void> {
  const key = `cart:${userId}`;
  inMemoryCarts.delete(key);
  const redis = getRedis();
  if (redis) {
    try {
      await redis.del(key);
    } catch {
      // Ignore
    }
  }
}

export function computeCartHash(userId: number, cart: CartState): string {
  const payload = JSON.stringify({
    userId,
    restaurantId: cart.restaurantId,
    items: cart.items.map((i) => ({ dishId: i.dishId, qty: i.qty, price: i.price })),
    total: cart.total,
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

// --- Cart & Order Service Functions ---

export async function addToCart(
  userDiet: DietLevel,
  userAllergens: AllergenSet | Iterable<string>,
  restaurantOpen: boolean,
  dish: Dish,
  restaurant: Restaurant,
  userId = 0,
  qty = 1
): Promise<{
  success: boolean;
  cartTotal: number;
  etaMins: number;
  requiresHighValueAck: boolean;
  reason?: string;
}> {
  const check = validateAddToCart(userDiet, userAllergens, restaurantOpen, dish);
  if (!check.ok) {
    return {
      success: false,
      cartTotal: 0,
      etaMins: 0,
      requiresHighValueAck: false,
      reason: check.reason,
    };
  }

  const cart = await readCart(userId);
  if (cart.restaurantId && cart.restaurantId !== restaurant.id && cart.items.length > 0) {
    return {
      success: false,
      cartTotal: cart.total,
      etaMins: cart.etaMins,
      requiresHighValueAck: cart.requiresHighValueAck,
      reason: "Cart already contains items from another restaurant. Clear cart first.",
    };
  }

  cart.restaurantId = restaurant.id;
  const existing = cart.items.find((item) => item.dishId === dish.id);
  if (existing) {
    existing.qty += qty;
  } else {
    cart.items.push({
      dishId: dish.id,
      name: dish.name,
      qty,
      price: dish.price,
      diet: dish.diet ?? (dish.veg ? "veg" : "nonveg"),
      allergens: Array.from(dish.allergens),
    });
  }

  cart.subtotal = cart.items.reduce((sum, item) => sum + item.price * item.qty, 0);
  cart.fees = cart.subtotal > 0 ? 30 : 0;
  cart.total = cart.subtotal + cart.fees;
  cart.etaMins = computeEtaMins(
    18.51,
    73.85,
    restaurant.location?.lat ?? 18.52,
    restaurant.location?.lon ?? 73.86,
    dish.prepTimeMins ?? restaurant.prepTimeMins
  );
  cart.requiresHighValueAck = cart.total > 2000;
  cart.allergenSummary = Array.from(
    new Set(cart.items.flatMap((i) => i.allergens ?? []))
  );
  cart.dietSummary = userDiet;

  await writeCart(userId, cart);

  return {
    success: true,
    cartTotal: cart.total,
    etaMins: cart.etaMins,
    requiresHighValueAck: cart.requiresHighValueAck,
  };
}

export async function viewCart(userId: number): Promise<CartState> {
  return readCart(userId);
}

export async function updateCartItemQty(
  userId: number,
  dishId: string,
  qty: number
): Promise<CartState> {
  const cart = await readCart(userId);
  if (qty <= 0) {
    cart.items = cart.items.filter((i) => i.dishId !== dishId);
  } else {
    const item = cart.items.find((i) => i.dishId === dishId);
    if (item) item.qty = qty;
  }

  if (cart.items.length === 0) {
    await clearCart(userId);
    return emptyCart();
  }

  cart.subtotal = cart.items.reduce((sum, item) => sum + item.price * item.qty, 0);
  cart.fees = 30;
  cart.total = cart.subtotal + cart.fees;
  cart.requiresHighValueAck = cart.total > 2000;
  cart.allergenSummary = Array.from(new Set(cart.items.flatMap((i) => i.allergens ?? [])));
  await writeCart(userId, cart);
  return cart;
}

export async function clearUserCart(userId: number): Promise<CartState> {
  await clearCart(userId);
  return emptyCart();
}

export async function previewOrder(
  userId: number,
  cartTotal?: number,
  cartHash?: string,
  _address = "",
  ttlMs = 5 * 60 * 1000
): Promise<{
  confirmationId: string;
  requiresHighValueAck: boolean;
  expiresAt: Date;
  cartHash: string;
  total: number;
}> {
  const cart = await readCart(userId);
  const effectiveTotal = cartTotal ?? cart.total;
  const effectiveHash = cartHash ?? computeCartHash(userId, cart);

  const confirmationId = `conf_${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + ttlMs);
  const requiresHighValueAck = effectiveTotal > 2000;

  if (hasDatabase) {
    await db.insert(schema.orderConfirmations).values({
      confirmationId,
      userId,
      cartHash: effectiveHash,
      total: effectiveTotal,
      requiresHighValueAck,
      expiresAt,
    });
  } else {
    inMemoryConfirmations.set(confirmationId, {
      confirmationId,
      userId,
      cartHash: effectiveHash,
      total: effectiveTotal,
      requiresHighValueAck,
      expiresAt,
      usedAt: null,
    });
  }

  return {
    confirmationId,
    requiresHighValueAck,
    expiresAt,
    cartHash: effectiveHash,
    total: effectiveTotal,
  };
}

export async function placeOrder(
  confirmationId: string | undefined | null,
  confirmHighValue: boolean,
  userId: number,
  cartTotal?: number,
  address = "",
  validation?: PlaceOrderValidationContext
): Promise<{
  success: boolean;
  orderId?: string;
  code?: PlaceOrderErrorCode;
  reason?: string;
}> {
  if (!confirmationId || !confirmationId.trim()) {
    return {
      success: false,
      code: "CONFIRMATION_MISSING",
      reason: "confirmation_id is required.",
    };
  }

  const cart = await readCart(userId);
  const currentHash = computeCartHash(userId, cart);

  const validateLiveCatalog = (): { ok: true } | { ok: false; code: PlaceOrderErrorCode; reason: string } => {
    if (!validation) return { ok: true };

    if (validation.restaurantOpen !== undefined) {
      const openCheck = checkRestaurantOpen(validation.restaurantOpen);
      if (!openCheck.ok) {
        return { ok: false, code: "RESTAURANT_CLOSED", reason: openCheck.reason };
      }
    }

    if (validation.dishesById && cart.items.length > 0) {
      for (const item of cart.items) {
        const dish = validation.dishesById.get(item.dishId);
        if (!dish || dish.available === false) {
          return {
            ok: false,
            code: "DISH_UNAVAILABLE",
            reason: `Dish "${item.name}" (${item.dishId}) is no longer available.`,
          };
        }
        if (validation.userDiet) {
          const dishDiet: DietLevel = dish.diet ?? (dish.veg ? "veg" : "nonveg");
          const dietCheck = checkDiet(validation.userDiet, dishDiet);
          if (!dietCheck.ok) {
            return { ok: false, code: "DIET_INCOMPATIBLE", reason: dietCheck.reason };
          }
        }
        if (validation.userAllergens) {
          const allergenCheck = checkAllergens(validation.userAllergens, dish.allergens);
          if (!allergenCheck.ok) {
            return { ok: false, code: "ALLERGEN_CONFLICT", reason: allergenCheck.reason };
          }
        }
      }
    }

    return { ok: true };
  };

  const orderId = `order_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

  if (hasDatabase) {
    return db
      .transaction(async (tx) => {
        const now = new Date();
        // Atomic conditional update prevents concurrent double-orders
        const updated = await tx
          .update(schema.orderConfirmations)
          .set({ usedAt: now })
          .where(
            and(
              eq(schema.orderConfirmations.confirmationId, confirmationId),
              eq(schema.orderConfirmations.userId, userId),
              isNull(schema.orderConfirmations.usedAt),
              gt(schema.orderConfirmations.expiresAt, now)
            )
          )
          .returning();

        const conf = updated[0];
        if (!conf) {
          const [existing] = await tx
            .select()
            .from(schema.orderConfirmations)
            .where(eq(schema.orderConfirmations.confirmationId, confirmationId))
            .limit(1);

          if (!existing) {
            throw new PlaceOrderError("CONFIRMATION_NOT_FOUND", "Unknown confirmation_id.");
          }
          if (existing.userId !== userId) {
            throw new PlaceOrderError(
              "CONFIRMATION_USER_MISMATCH",
              "confirmation_id belongs to a different user."
            );
          }
          if (existing.usedAt !== null) {
            throw new PlaceOrderError(
              "CONFIRMATION_ALREADY_USED",
              "confirmation_id has already been used."
            );
          }
          if (existing.expiresAt <= now) {
            throw new PlaceOrderError("CONFIRMATION_EXPIRED", "confirmation_id has expired.");
          }
          throw new PlaceOrderError(
            "CONFIRMATION_NOT_FOUND",
            "Invalid, expired, or already used confirmation_id."
          );
        }

        if (conf.cartHash !== currentHash) {
          throw new PlaceOrderError(
            "CART_HASH_MISMATCH",
            "Cart changed after preview_order; please preview again."
          );
        }

        const effectiveTotal = cartTotal ?? conf.total;
        const highValueCheck = checkHighValueAck(effectiveTotal, confirmHighValue);
        if (!highValueCheck.ok) {
          throw new PlaceOrderError("HIGH_VALUE_ACK_REQUIRED", highValueCheck.reason);
        }

        const liveCheck = validateLiveCatalog();
        if (!liveCheck.ok) {
          throw new PlaceOrderError(liveCheck.code, liveCheck.reason);
        }

        await tx.insert(schema.orders).values({
          orderId,
          userId,
          confirmationId,
          status: "PLACED",
          total: effectiveTotal,
          address,
          items: cart.items.map((i) => ({
            dishId: i.dishId,
            name: i.name,
            qty: i.qty,
            price: i.price,
          })),
        });

        await clearCart(userId);
        registerOrder(orderId, userId, "PLACED");
        return { success: true as const, orderId };
      })
      .catch((err: Error) => ({
        success: false as const,
        code: err instanceof PlaceOrderError ? err.code : ("CONFIRMATION_NOT_FOUND" as const),
        reason: err.message,
      }));
  }

  // In-memory fallback with identical error codes & checks
  const conf = inMemoryConfirmations.get(confirmationId);
  if (!conf) {
    return {
      success: false,
      code: "CONFIRMATION_NOT_FOUND",
      reason: "Unknown confirmation_id.",
    };
  }
  if (conf.userId !== userId) {
    return {
      success: false,
      code: "CONFIRMATION_USER_MISMATCH",
      reason: "confirmation_id belongs to a different user.",
    };
  }
  if (conf.usedAt !== null) {
    return {
      success: false,
      code: "CONFIRMATION_ALREADY_USED",
      reason: "confirmation_id has already been used.",
    };
  }
  if (conf.expiresAt <= new Date()) {
    return {
      success: false,
      code: "CONFIRMATION_EXPIRED",
      reason: "confirmation_id has expired.",
    };
  }
  if (conf.cartHash !== currentHash) {
    return {
      success: false,
      code: "CART_HASH_MISMATCH",
      reason: "Cart changed after preview_order; please preview again.",
    };
  }

  const effectiveTotal = cartTotal ?? conf.total;
  const highValueCheck = checkHighValueAck(effectiveTotal, confirmHighValue);
  if (!highValueCheck.ok) {
    return {
      success: false,
      code: "HIGH_VALUE_ACK_REQUIRED",
      reason: highValueCheck.reason,
    };
  }

  const liveCheck = validateLiveCatalog();
  if (!liveCheck.ok) {
    return {
      success: false,
      code: liveCheck.code,
      reason: liveCheck.reason,
    };
  }

  conf.usedAt = new Date();
  inMemoryOrders.set(orderId, {
    orderId,
    userId,
    status: "PLACED",
    total: effectiveTotal,
    address,
    items: cart.items,
  });
  await clearCart(userId);
  registerOrder(orderId, userId, "PLACED");

  return { success: true, orderId };
}

export async function trackOrder(
  orderId: string,
  userId: number
): Promise<{ status: OrderStatusType | "NOT_FOUND"; error?: string }> {
  const sim = getOrder(orderId);
  if (sim) {
    if (sim.userId && sim.userId !== String(userId)) {
      return { status: "NOT_FOUND", error: "Order not found" };
    }
    return { status: sim.status };
  }

  if (hasDatabase) {
    const rows = await db
      .select()
      .from(schema.orders)
      .where(and(eq(schema.orders.orderId, orderId), eq(schema.orders.userId, userId)))
      .limit(1);
    if (!rows[0]) return { status: "NOT_FOUND", error: "Order not found" };
    return { status: rows[0].status as OrderStatusType };
  }

  const mem = inMemoryOrders.get(orderId);
  if (!mem || mem.userId !== userId) {
    return { status: "NOT_FOUND", error: "Order not found" };
  }
  return { status: mem.status };
}

export async function cancelOrder(
  orderId: string,
  userId: number
): Promise<{ success: boolean; reason?: string }> {
  const current = await trackOrder(orderId, userId);
  if (current.status === "NOT_FOUND") {
    return { success: false, reason: "Order not found" };
  }
  if (!["PLACED", "ACCEPTED"].includes(current.status)) {
    return { success: false, reason: `Cannot cancel order in state: ${current.status}` };
  }

  const result = await advanceStatus(orderId, current.status, "CANCELLED");
  if (!result.success) {
    return { success: false, reason: result.reason };
  }

  const mem = inMemoryOrders.get(orderId);
  if (mem) mem.status = "CANCELLED";

  return { success: true };
}
