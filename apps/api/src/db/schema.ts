import { pgTable, serial, text, integer, real, boolean, timestamp, json } from "drizzle-orm/pg-core";

// Users table
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  password: text("password").notNull(),
  diet: text("diet").notNull().default("veg"),
  allergens: json("allergens").$type<string[]>().default([]),
  budget: integer("budget"),
  city: text("city").notNull().default("Pune"),
  address: text("address"),
  createdAt: timestamp("created_at").defaultNow(),
});

// API tokens table (stores sha256 hashes)
export const apiTokens = pgTable("api_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Restaurants table (MongoDB sync / source of menu catalog)
export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").notNull(),
  rating: real("rating").notNull().default(0),
  minOrder: integer("min_order").notNull().default(0),
  open: boolean("open").notNull().default(true),
  prepTimeMins: integer("prep_time_mins").notNull().default(20),
  location: json("location").$type<{ lat: number; lon: number }>(),
  description: text("description"),
});

// Dishes table (MongoDB sync)
export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  price: integer("price").notNull(),
  veg: boolean("veg").notNull().default(false),
  diet: text("diet").notNull().default("veg"),
  spiceLevel: text("spice_level").notNull().default("medium"),
  allergens: json("allergens").$type<string[]>().default([]),
  description: text("description"),
  available: boolean("available").notNull().default(true),
});

// Order confirmations table (single-use, 5-min expiry)
export const orderConfirmations = pgTable("order_confirmations", {
  id: serial("id").primaryKey(),
  confirmationId: text("confirmation_id").notNull().unique(),
  userId: integer("user_id").references(() => users.id),
  cartHash: text("cart_hash").notNull(),
  total: integer("total").notNull(),
  requiresHighValueAck: boolean("requires_high_value_ack").notNull().default(false),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Orders table
export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  orderId: text("order_id").notNull().unique(),
  userId: integer("user_id").references(() => users.id),
  confirmationId: text("confirmation_id").references(() => orderConfirmations.confirmationId),
  status: text("status").notNull().default("PLACED"),
  total: integer("total").notNull(),
  address: text("address"),
  items: json("items").$type<Array<{ dishId: string; name: string; qty: number; price: number }>>().default([]),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
