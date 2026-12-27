export type DietLevel = "jain" | "veg" | "eggetarian" | "nonveg";

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export const ALLERGEN_OPTIONS = [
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

export const DIET_OPTIONS: { value: DietLevel; label: string; description: string }[] = [
  { value: "jain", label: "Jain", description: "Strictest: no onion/garlic, veg only" },
  { value: "veg", label: "Veg", description: "Vegetarian dishes only" },
  { value: "eggetarian", label: "Eggetarian", description: "Veg + egg dishes" },
  { value: "nonveg", label: "Non-Veg", description: "All dishes allowed" },
];

export const CITIES = [
  "Pune",
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
] as const;

export interface UserProfile {
  id: number;
  name: string;
  email: string;
  city: string;
  address: string;
  diet: DietLevel;
  allergens: string[];
  budget: number;
}

export interface CartItem {
  dishId: string;
  name: string;
  price: number;
  qty: number;
  restaurantId?: string;
  restaurantName?: string;
  veg?: boolean;
  allergens?: string[];
}

export interface CartState {
  items: CartItem[];
  subtotal: number;
  fees: number;
  total: number;
  etaMins: number;
  requiresHighValueAck: boolean;
  allergenSummary: string[];
  dietSummary: string;
}

export interface OrderPreview {
  confirmationId: string;
  requiresHighValueAck: boolean;
  expiresAt: string;
  cartHash: string;
  total: number;
}

export interface TrackedOrder {
  orderId: string;
  status: OrderStatus;
  total: number;
  address: string;
  createdAt: string;
  etaMins?: number;
  items?: CartItem[];
}

export interface ToolTraceStep {
  id: string;
  tool: string;
  status: "running" | "success" | "rejected" | "error";
  latencyMs?: number;
  args?: Record<string, unknown>;
  result?: unknown;
  error?: string;
}

export interface MenuDishOption {
  id: string;
  name: string;
  price: number;
  diet: string;
  spiceLevel?: string;
  allergens?: string[];
  description?: string;
  restaurantId: string;
  restaurantName: string;
  etaMins: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  toolTrace?: ToolTraceStep[];
  pendingPreview?: OrderPreview;
  menuOptions?: {
    restaurantId: string;
    restaurantName: string;
    etaMins: number;
    dishes: MenuDishOption[];
  };
}
