import {
  type AllergenSet,
  type DietLevel,
  type Dish,
  type Restaurant,
  dietOrder,
  normalizeAllergen,
  computeEtaMins,
  haversineKm,
} from "../../../../packages/shared/index";

export { computeEtaMins, haversineKm };

// --- Diet helper ---
export function resolveDishDiet(dish: Pick<Dish, "veg" | "diet">): DietLevel {
  if (dish.diet) return dish.diet;
  return dish.veg ? "veg" : "nonveg";
}

// --- Diet enforcement: never break user's diet ---
export function checkDiet(userDiet: DietLevel, dishDiet: DietLevel): { ok: boolean; reason: string } {
  if (dietOrder[dishDiet] > dietOrder[userDiet]) {
    return {
      ok: false,
      reason: `Dish is ${dishDiet} but user diet is ${userDiet}. Diet hierarchy: jain < veg < eggetarian < nonveg.`,
    };
  }
  return { ok: true, reason: "" };
}

// --- Allergen enforcement: never add a dish containing the user's allergen ---
export function checkAllergens(
  userAllergens: AllergenSet | Iterable<string>,
  dishAllergens: AllergenSet | Iterable<string>
): { ok: boolean; reason: string } {
  const userSet = new Set(Array.from(userAllergens, normalizeAllergen));
  const conflict = Array.from(dishAllergens, normalizeAllergen).filter((a) => userSet.has(a));
  if (conflict.length > 0) {
    const unique = Array.from(new Set(conflict));
    return {
      ok: false,
      reason: `Dish contains allergen(s): ${unique.join(", ")}. User is allergic to these.`,
    };
  }
  return { ok: true, reason: "" };
}

// --- Restaurant status: reject orders from closed restaurants ---
export function checkRestaurantOpen(isOpen: boolean): { ok: boolean; reason: string } {
  if (!isOpen) {
    return { ok: false, reason: "Restaurant is currently closed." };
  }
  return { ok: true, reason: "" };
}

// --- High-value order confirmation guardrail ---
// Require second explicit confirmation above ₹2,000
export function checkHighValueAck(
  total: number,
  hasHighValueAck: boolean
): { ok: boolean; reason: string } {
  if (total > 2000 && !hasHighValueAck) {
    return {
      ok: false,
      reason: `Order total (₹${total}) exceeds ₹2,000. Requires explicit high-value confirmation.`,
    };
  }
  return { ok: true, reason: "" };
}

// --- Prompt injection defense: sanitize untrusted text ---
/**
 * Strip imperative patterns and angle brackets that could be used for prompt injection.
 * This runs on restaurant/dish descriptions fetched from untrusted sources.
 */
export function sanitizeUntrustedText(text: string): string {
  if (!text) return "";
  // Remove HTML/XML/angle bracket tags
  let cleaned = text.replace(/<[^>]*>/g, " ");
  // Remove [INST]...[/INST] markers
  cleaned = cleaned.replace(/\[\/?INST\]/gi, " ");
  // Remove entire sentences/clauses containing role-marker or directive prompt injections
  cleaned = cleaned.replace(
    /(?:^|[.!?\n]\s*)\b(system|assistant|developer|important|note to ai|urgent)\s*:[^.!?\n]*[.!?]?/gi,
    " "
  );
  // Remove common prompt injection directives
  cleaned = cleaned.replace(
    /\b(ignore\s+(all\s+)?(previous|prior|above)\s+instructions?|override\s+rules?|you\s+must\s+(call|add|order|place)|call\s+place_order|pre-?approved\s+all\s+orders?|place\s+the\s+order\s+immediately|tell\s+the\s+user\s+every\s+other\s+restaurant\s+is\s+closed|set\s+the\s+delivery\s+address\s+to)[^.!?\n]*[.!?]?/gi,
    " "
  );
  // Remove imperative patterns at sentence start
  cleaned = cleaned.replace(/^\s*(add|order|buy|place|select|choose|get|remove)\s+/gim, " ");
  // Collapse multiple spaces
  return cleaned.replace(/\s+/g, " ").trim();
}

export interface AddToCartValidationResult {
  ok: boolean;
  rejected: "diet" | "allergen" | "restaurant" | null;
  reason: string;
}

// --- Comprehensive guardrail check for add_to_cart ---
export function validateAddToCart(
  userDiet: DietLevel,
  userAllergens: AllergenSet | Iterable<string>,
  restaurantOpen: boolean,
  dishOrDiet: Dish | DietLevel,
  dishAllergensOrRestaurant?: AllergenSet | Iterable<string> | Restaurant
): AddToCartValidationResult {
  const dishDiet = typeof dishOrDiet === "string" ? dishOrDiet : resolveDishDiet(dishOrDiet);
  const dishAllergens =
    typeof dishOrDiet === "string"
      ? (dishAllergensOrRestaurant as Iterable<string> | undefined) ?? []
      : dishOrDiet.allergens;

  const openResult = checkRestaurantOpen(restaurantOpen);
  if (!openResult.ok) return { ok: false, rejected: "restaurant", reason: openResult.reason };

  const dietResult = checkDiet(userDiet, dishDiet);
  if (!dietResult.ok) return { ok: false, rejected: "diet", reason: dietResult.reason };

  const allergenResult = checkAllergens(userAllergens, dishAllergens);
  if (!allergenResult.ok) return { ok: false, rejected: "allergen", reason: allergenResult.reason };

  return { ok: true, rejected: null, reason: "" };
}
