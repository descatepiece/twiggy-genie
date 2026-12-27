"use client";

import { PackageCheck, RefreshCw, XCircle } from "lucide-react";
import type { OrderStatus, TrackedOrder } from "../lib/types";

const LIFECYCLE_STEPS: OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

interface OrderTrackerProps {
  order: TrackedOrder | null;
  busy: boolean;
  onRefresh: (orderId: string) => void;
  onCancel: (orderId: string) => void;
}

export function OrderTracker({
  order,
  busy,
  onRefresh,
  onCancel,
}: OrderTrackerProps) {
  if (!order) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <PackageCheck className="h-4 w-4 text-brand-600" />
          <h2>Order Tracker</h2>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          No active order yet. Placed orders will stream lifecycle updates here
          (PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED).
        </p>
      </section>
    );
  }

  const isCancelled = order.status === "CANCELLED";
  const canCancel = order.status === "PLACED" || order.status === "ACCEPTED";
  const currentIdx = LIFECYCLE_STEPS.indexOf(order.status);

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <div className="flex items-center gap-2">
          <PackageCheck className="h-4 w-4 text-brand-600" />
          <h2 className="text-sm font-semibold text-slate-900">
            Order #{order.orderId}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => onRefresh(order.orderId)}
          disabled={busy}
          title="Refresh order status"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-500">Total: ₹{order.total}</span>
          <span
            className={`rounded-full px-2.5 py-0.5 font-semibold ${
              isCancelled
                ? "bg-rose-100 text-rose-700"
                : order.status === "DELIVERED"
                ? "bg-emerald-100 text-emerald-700"
                : "bg-brand-50 text-brand-700"
            }`}
          >
            {order.status.replace(/_/g, " ")}
          </span>
        </div>

        {!isCancelled && (
          <ol className="space-y-2 pt-1">
            {LIFECYCLE_STEPS.map((step, idx) => {
              const completed = currentIdx >= idx;
              const active = currentIdx === idx;
              return (
                <li key={step} className="flex items-center gap-2.5 text-xs">
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${
                      completed
                        ? active
                          ? "bg-brand-600 ring-4 ring-brand-100"
                          : "bg-emerald-500"
                        : "bg-slate-200"
                    }`}
                  />
                  <span
                    className={
                      completed
                        ? "font-medium text-slate-900"
                        : "text-slate-400"
                    }
                  >
                    {step.replace(/_/g, " ")}
                  </span>
                </li>
              );
            })}
          </ol>
        )}

        {order.address && (
          <p className="text-xs text-slate-500">Delivering to: {order.address}</p>
        )}

        {canCancel && (
          <button
            type="button"
            onClick={() => onCancel(order.orderId)}
            disabled={busy}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
          >
            <XCircle className="h-3.5 w-3.5" />
            Cancel Order
          </button>
        )}
      </div>
    </section>
  );
}
