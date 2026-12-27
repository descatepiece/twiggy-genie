/**
 * Order Lifecycle Simulator
 * PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
 * Stops immediately if status === 'CANCELLED'
 *
 * Uses Redis sim:lock:{orderId} for concurrency safety (with in-memory lock fallback).
 */

import { eq, notInArray } from "drizzle-orm";
import { type OrderStatusType } from "../../../../packages/shared/index";
import { db, getRedis, hasDatabase } from "../db";
import * as schema from "../db/schema";

export interface OrderStatus {
  orderId: string;
  userId: string;
  status: OrderStatusType;
  updatedAt: number;
  previousStatus?: OrderStatusType;
}

const statusStore = new Map<string, OrderStatus>();
const inMemoryLocks = new Set<string>();
let simulatorTimer: ReturnType<typeof setInterval> | null = null;

const transitions: Record<string, OrderStatusType[]> = {
  PLACED: ["ACCEPTED"],
  ACCEPTED: ["PREPARING"],
  PREPARING: ["OUT_FOR_DELIVERY"],
  OUT_FOR_DELIVERY: ["DELIVERED"],
};

export function registerOrder(
  orderId: string,
  userId: string | number,
  status: OrderStatusType = "PLACED"
): OrderStatus {
  const entry: OrderStatus = {
    orderId,
    userId: String(userId),
    status,
    updatedAt: Date.now(),
  };
  statusStore.set(orderId, entry);
  return entry;
}

async function acquireSimLock(orderId: string): Promise<boolean> {
  const redis = getRedis();
  if (redis) {
    try {
      const res = await redis.set(`sim:lock:${orderId}`, "1", "EX", 10, "NX");
      return res === "OK";
    } catch {
      // Fall through to in-memory lock if Redis is unreachable
    }
  }
  if (inMemoryLocks.has(orderId)) return false;
  inMemoryLocks.add(orderId);
  return true;
}

async function releaseSimLock(orderId: string): Promise<void> {
  inMemoryLocks.delete(orderId);
  const redis = getRedis();
  if (redis) {
    try {
      await redis.del(`sim:lock:${orderId}`);
    } catch {
      // Ignore release errors on fallback
    }
  }
}

export async function advanceStatus(
  orderId: string,
  currentStatus: OrderStatusType | string,
  newStatus: OrderStatusType
): Promise<{ success: boolean; newStatus?: OrderStatusType; reason?: string }> {
  if (currentStatus === "DELIVERED" || currentStatus === "CANCELLED") {
    return { success: false, reason: `Order is already in terminal state: ${currentStatus}` };
  }

  const locked = await acquireSimLock(orderId);
  if (!locked) {
    return { success: false, reason: "Order is currently locked by simulator" };
  }

  try {
    const existing = statusStore.get(orderId);

    if (newStatus === "CANCELLED") {
      if (!["PLACED", "ACCEPTED"].includes(currentStatus)) {
        return { success: false, reason: `Cannot cancel order in state: ${currentStatus}` };
      }
      statusStore.set(orderId, {
        orderId,
        userId: existing?.userId ?? "",
        status: "CANCELLED",
        previousStatus: currentStatus as OrderStatusType,
        updatedAt: Date.now(),
      });
      if (hasDatabase) {
        await db
          .update(schema.orders)
          .set({ status: "CANCELLED", updatedAt: new Date() })
          .where(eq(schema.orders.orderId, orderId));
      }
      return { success: true, newStatus: "CANCELLED", reason: "Order cancelled" };
    }

    const allowedNext = transitions[currentStatus];
    if (!allowedNext || !allowedNext.includes(newStatus)) {
      return {
        success: false,
        reason: `Invalid transition from ${currentStatus} to ${newStatus}`,
      };
    }

    statusStore.set(orderId, {
      orderId,
      userId: existing?.userId ?? "",
      status: newStatus,
      previousStatus: currentStatus as OrderStatusType,
      updatedAt: Date.now(),
    });

    if (hasDatabase) {
      await db
        .update(schema.orders)
        .set({ status: newStatus, updatedAt: new Date() })
        .where(eq(schema.orders.orderId, orderId));
    }

    return { success: true, newStatus };
  } finally {
    await releaseSimLock(orderId);
  }
}

export function getOrder(orderId: string): OrderStatus | undefined {
  return statusStore.get(orderId);
}

export function getActiveOrders(): OrderStatus[] {
  return Array.from(statusStore.values()).filter(
    (o) => o.status !== "DELIVERED" && o.status !== "CANCELLED"
  );
}

async function tickSimulator(): Promise<void> {
  if (hasDatabase) {
    try {
      const activeRows = await db
        .select()
        .from(schema.orders)
        .where(notInArray(schema.orders.status, ["DELIVERED", "CANCELLED"]));
      for (const row of activeRows) {
        if (!statusStore.has(row.orderId)) {
          registerOrder(row.orderId, row.userId ?? "", row.status as OrderStatusType);
        }
      }
    } catch (err) {
      console.error("[simulator] Failed to poll DB orders:", (err as Error).message);
    }
  }

  for (const order of getActiveOrders()) {
    const next = transitions[order.status]?.[0];
    if (next) {
      await advanceStatus(order.orderId, order.status, next);
    }
  }
}

export function startSimulator(intervalMs = 15000): void {
  if (simulatorTimer) return;
  simulatorTimer = setInterval(() => {
    void tickSimulator();
  }, intervalMs);
  if (typeof simulatorTimer.unref === "function") {
    simulatorTimer.unref();
  }
}

export function stopSimulator(): void {
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
}
