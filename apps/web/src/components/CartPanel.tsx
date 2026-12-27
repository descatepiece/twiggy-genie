"use client";

import { useEffect, useState } from "react";
import {
  ShoppingBag,
  Clock,
  ShieldAlert,
  CheckCircle2,
  Plus,
  Minus,
  Trash2,
  RefreshCw,
} from "lucide-react";
import type { CartState, OrderPreview } from "../lib/types";

interface CartPanelProps {
  cart: CartState;
  preview: OrderPreview | null;
  busy: boolean;
  onUpdateQty: (dishId: string, delta: number) => void;
  onClearCart: () => void;
  onRefreshCart: () => void;
  onPreviewOrder: () => void;
  onPlaceOrder: (confirmHighValue: boolean) => void;
  onCancelPreview: () => void;
}

export function CartPanel({
  cart,
  preview,
  busy,
  onUpdateQty,
  onClearCart,
  onRefreshCart,
  onPreviewOrder,
  onPlaceOrder,
  onCancelPreview,
}: CartPanelProps) {
  const [highValueChecked, setHighValueChecked] = useState(false);

  useEffect(() => {
    setHighValueChecked(false);
  }, [preview?.confirmationId]);

  const isEmpty = cart.items.length === 0;
  const requiresHighValue =
    preview?.requiresHighValueAck || cart.requiresHighValueAck || cart.total > 2000;

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-brand-600" />
          <h2 className="text-sm font-semibold text-slate-900">Live Cart</h2>
          {!isEmpty && (
            <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">
              {cart.items.reduce((acc, i) => acc + i.qty, 0)} items
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {!isEmpty && (
            <button
              type="button"
              onClick={onClearCart}
              disabled={busy}
              title="Discard all items in cart"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40"
            >
              <Trash2 className="h-3 w-3" />
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={onRefreshCart}
            disabled={busy}
            title="Sync cart with backend"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      <div className="p-4 space-y-4">
        {isEmpty ? (
          <div className="py-8 text-center text-xs text-slate-500">
            Your cart is empty. Ask Genie to search restaurants and add dishes!
          </div>
        ) : (
          <>
            <ul className="divide-y divide-slate-100">
              {cart.items.map((item) => (
                <li
                  key={item.dishId}
                  className="flex items-center justify-between py-2.5 gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-800">
                      {item.name}
                    </p>
                    <p className="text-xs text-slate-500">
                      ₹{item.price} each
                      {item.restaurantName ? ` · ${item.restaurantName}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onUpdateQty(item.dishId, -1)}
                      disabled={busy}
                      className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100"
                      aria-label={`Decrease ${item.name}`}
                    >
                      {item.qty <= 1 ? (
                        <Trash2 className="h-3 w-3 text-rose-500" />
                      ) : (
                        <Minus className="h-3 w-3" />
                      )}
                    </button>
                    <span className="w-5 text-center text-xs font-semibold">
                      {item.qty}
                    </span>
                    <button
                      type="button"
                      onClick={() => onUpdateQty(item.dishId, 1)}
                      disabled={busy}
                      className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100"
                      aria-label={`Increase ${item.name}`}
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <div className="space-y-1.5 rounded-lg bg-slate-50 p-3 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal</span>
                <span>₹{cart.subtotal}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Delivery & Fees</span>
                <span>₹{cart.fees}</span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-1.5 text-sm font-semibold text-slate-900">
                <span>Total</span>
                <span>₹{cart.total}</span>
              </div>
              {cart.etaMins > 0 && (
                <div className="flex items-center gap-1.5 pt-1 text-slate-600">
                  <Clock className="h-3.5 w-3.5 text-brand-600" />
                  <span>Estimated ETA: {cart.etaMins} mins</span>
                </div>
              )}
            </div>

            {requiresHighValue && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  High-value order (&gt; ₹2,000). Second explicit confirmation
                  is required before placing.
                </span>
              </div>
            )}

            {!preview ? (
              <button
                type="button"
                onClick={onPreviewOrder}
                disabled={busy}
                className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50 transition-colors"
              >
                Preview Order (2-Phase Commit)
              </button>
            ) : (
              <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 font-semibold text-emerald-800">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    Preview Ready
                  </span>
                  <button
                    type="button"
                    onClick={onCancelPreview}
                    className="text-slate-500 hover:text-slate-800 underline"
                  >
                    Dismiss
                  </button>
                </div>
                <p className="font-mono text-[11px] text-slate-600 break-all">
                  ID: {preview.confirmationId}
                </p>

                {preview.requiresHighValueAck && (
                  <label className="flex items-start gap-2 text-xs text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={highValueChecked}
                      onChange={(e) => setHighValueChecked(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                    />
                    <span>
                      I explicitly confirm placing this high-value order of ₹
                      {preview.total} (&gt; ₹2,000).
                    </span>
                  </label>
                )}

                <button
                  type="button"
                  onClick={() =>
                    onPlaceOrder(
                      !preview.requiresHighValueAck || highValueChecked
                    )
                  }
                  disabled={
                    busy || (preview.requiresHighValueAck && !highValueChecked)
                  }
                  className="w-full rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
                >
                  Confirm & Place Order (₹{preview.total})
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
