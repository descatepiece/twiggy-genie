"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Send,
  Sparkles,
  User,
  ShieldCheck,
  MapPin,
  UtensilsCrossed,
} from "lucide-react";
import type {
  CartState,
  ChatMessage,
  DietLevel,
  MenuDishOption,
  OrderPreview,
  ToolTraceStep,
  TrackedOrder,
  UserProfile,
} from "../lib/types";
import {
  addToCartApi,
  cancelOrderApi,
  clearCartApi,
  createEvalToken,
  getApiBaseUrl,
  placeOrderApi,
  previewOrderApi,
  signOutApi,
  subscribeOrderStream,
  trackOrderApi,
  updateCartQtyApi,
  updateProfile,
  viewCartApi,
} from "../lib/api";
import { ToolTrace } from "../components/ToolTrace";
import { CartPanel } from "../components/CartPanel";
import { OrderTracker } from "../components/OrderTracker";
import { AuthProfileModal } from "../components/AuthProfileModal";

const DEFAULT_PROFILE: UserProfile = {
  id: 1,
  name: "Genie Guest",
  email: "guest@twiggy.local",
  city: "Pune",
  address: "Koregaon Park, Lane 5",
  diet: "veg",
  allergens: [],
  budget: 500,
};

const EMPTY_CART: CartState = {
  items: [],
  subtotal: 0,
  fees: 0,
  total: 0,
  etaMins: 0,
  requiresHighValueAck: false,
  allergenSummary: [],
  dietSummary: "veg",
};

const QUICK_PROMPTS = [
  "Veg biryani under ₹400",
  "South Indian breakfast",
  "Preview my order",
  "Order food",
];

export default function GeniePage() {
  const [token, setToken] = useState("");
  const [apiUrl, setApiUrl] = useState("http://localhost:3001");
  const [profile, setProfile] = useState<UserProfile>(DEFAULT_PROFILE);
  const [authOpen, setAuthOpen] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Hi! I'm Genie, your AI food ordering assistant. Tell me what you're craving, and I'll search menus, respect your diet & allergen guardrails, and preview your cart before placing any order.",
      createdAt: new Date().toISOString(),
    },
  ]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);

  const [cart, setCart] = useState<CartState>(EMPTY_CART);
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [cartBusy, setCartBusy] = useState(false);

  const [activeOrder, setActiveOrder] = useState<TrackedOrder | null>(null);
  const [orderBusy, setOrderBusy] = useState(false);

  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const savedToken = window.localStorage.getItem("tg_token") || "";
    const savedUrl =
      window.localStorage.getItem("tg_api_url") || getApiBaseUrl();
    const savedProfile = window.localStorage.getItem("tg_profile");
    if (savedToken) setToken(savedToken);
    if (savedUrl) setApiUrl(savedUrl);
    if (savedProfile) {
      try {
        setProfile(JSON.parse(savedProfile));
      } catch {
        // ignore invalid localStorage JSON
      }
    }
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const refreshCart = useCallback(async () => {
    if (!token) return;
    setCartBusy(true);
    try {
      const nextCart = await viewCartApi(token, profile.id);
      setCart(nextCart);
    } catch {
      // keep current cart state if backend is unreachable
    } finally {
      setCartBusy(false);
    }
  }, [token, profile.id]);

  // Subscribe to SSE GET /orders/:id/stream (G3) with polling fallback
  useEffect(() => {
    if (
      !activeOrder ||
      !token ||
      activeOrder.status === "DELIVERED" ||
      activeOrder.status === "CANCELLED"
    ) {
      return;
    }

    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = setInterval(async () => {
        try {
          const updated = await trackOrderApi(token, activeOrder.orderId);
          if (updated?.status) {
            setActiveOrder((prev) =>
              prev && prev.status !== updated.status
                ? { ...prev, ...updated }
                : prev
            );
          }
        } catch {
          // ignore transient polling errors
        }
      }, 4000);
    };

    let lastStatus: string = activeOrder.status;
    const unsubscribe = subscribeOrderStream(
      token,
      activeOrder.orderId,
      (update) => {
        if (!update.status || update.status === lastStatus) return;
        lastStatus = update.status;
        setActiveOrder((prev) => (prev ? { ...prev, ...update } : prev));
        setMessages((msgs) => [
          ...msgs,
          {
            id: `status_${Date.now()}`,
            role: "assistant",
            content: `Order #${activeOrder.orderId} update: ${update.status.replace(
              /_/g,
              " "
            )}`,
            createdAt: new Date().toISOString(),
          },
        ]);
      },
      startPolling
    );

    return () => {
      unsubscribe();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [activeOrder?.orderId, activeOrder?.status, token]);

  const handleSaveAuth = (nextToken: string, nextApiUrl: string) => {
    setToken(nextToken);
    setApiUrl(nextApiUrl);
    window.localStorage.setItem("tg_token", nextToken);
    window.localStorage.setItem("tg_api_url", nextApiUrl);
  };

  const handleSaveProfile = async (nextProfile: UserProfile) => {
    setProfile(nextProfile);
    window.localStorage.setItem("tg_profile", JSON.stringify(nextProfile));
    if (token) {
      await updateProfile(token, nextProfile).catch(() => {});
    }
  };

  const handleGenerateEvalToken = async (params: {
    diet: DietLevel;
    allergens: string[];
    city: string;
    budget: number;
  }) => {
    const res = await createEvalToken(params);
    handleSaveAuth(res.token, apiUrl);
    const updated: UserProfile = {
      ...profile,
      diet: params.diet,
      allergens: params.allergens,
      city: params.city,
      budget: params.budget,
    };
    setProfile(updated);
    window.localStorage.setItem("tg_profile", JSON.stringify(updated));
  };

  const handleSignOut = async () => {
    if (token) {
      await signOutApi(token);
    }
    handleSaveAuth("", apiUrl);
    setAuthOpen(false);
  };

  const handleUpdateQty = async (dishId: string, delta: number) => {
    const target = cart.items.find((i) => i.dishId === dishId);
    if (!target) return;
    const nextQty = Math.max(0, target.qty + delta);

    setPreview(null);
    if (token) {
      setCartBusy(true);
      try {
        const updated = await updateCartQtyApi(token, dishId, nextQty);
        setCart(updated);
        return;
      } catch {
        // fall through to local update
      } finally {
        setCartBusy(false);
      }
    }

    setCart((prev) => {
      const items = prev.items
        .map((item) =>
          item.dishId === dishId ? { ...item, qty: nextQty } : item
        )
        .filter((item) => item.qty > 0);
      const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
      const fees = items.length > 0 ? prev.fees : 0;
      const total = subtotal + fees;
      return {
        ...prev,
        items,
        subtotal,
        total,
        requiresHighValueAck: total > 2000,
      };
    });
  };

  const handleClearCart = async () => {
    setPreview(null);
    if (token) {
      setCartBusy(true);
      try {
        const cleared = await clearCartApi(token);
        setCart(cleared);
        return;
      } catch {
        // fallback below
      } finally {
        setCartBusy(false);
      }
    }
    setCart(EMPTY_CART);
  };

  const handleAddDishFromMenu = async (dish: MenuDishOption) => {
    if (!token) return;
    setCartBusy(true);
    setPreview(null);
    try {
      const res = await addToCartApi(token, dish.id, 1);
      if (res.success && res.cart) {
        setCart(res.cart);
      } else if (!res.success && res.reason) {
        setMessages((prev) => [
          ...prev,
          {
            id: `guard_${Date.now()}`,
            role: "assistant",
            content: `Blocked adding ${dish.name}: ${res.reason}`,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
    } finally {
      setCartBusy(false);
    }
  };

  const handlePreviewOrder = async () => {
    if (cart.items.length === 0) return;
    setCartBusy(true);
    try {
      if (token) {
        const res = await previewOrderApi(token, profile.id);
        setPreview(res);
      } else {
        setPreview({
          confirmationId: `conf_${Date.now()}`,
          requiresHighValueAck: cart.total > 2000,
          expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
          cartHash: "local_preview",
          total: cart.total,
        });
      }
    } finally {
      setCartBusy(false);
    }
  };

  const handlePlaceOrder = async (confirmHighValue: boolean) => {
    if (!preview) return;
    setCartBusy(true);
    try {
      const res = token
        ? await placeOrderApi(token, {
            confirmationId: preview.confirmationId,
            confirmHighValue,
            userId: profile.id,
          })
        : { success: true, orderId: `order_${Date.now()}` };

      if (res.success && res.orderId) {
        setActiveOrder({
          orderId: res.orderId,
          status: "PLACED",
          total: preview.total,
          address: profile.address,
          createdAt: new Date().toISOString(),
          etaMins: cart.etaMins,
          items: cart.items,
        });
        setCart(EMPTY_CART);
        setPreview(null);
      }
    } finally {
      setCartBusy(false);
    }
  };

  const handleRefreshOrder = async (orderId: string) => {
    if (!token) return;
    setOrderBusy(true);
    try {
      const updated = await trackOrderApi(token, orderId);
      setActiveOrder((prev) => (prev ? { ...prev, ...updated } : updated));
    } finally {
      setOrderBusy(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    setOrderBusy(true);
    try {
      if (token) {
        await cancelOrderApi(token, orderId);
      }
      setActiveOrder((prev) =>
        prev && prev.orderId === orderId
          ? { ...prev, status: "CANCELLED" }
          : prev
      );
    } finally {
      setOrderBusy(false);
    }
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || streaming) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      content: text,
      createdAt: new Date().toISOString(),
    };
    const assistantId = `a_${Date.now() + 1}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      createdAt: new Date().toISOString(),
      toolTrace: [],
    };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    if (!textOverride) setInput("");
    setStreaming(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          history: messages.slice(-8).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          profile,
          cart,
          pendingPreview: preview,
          token,
          apiUrl,
        }),
      });

      if (!res.body) throw new Error("No response stream");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const parts = buffer.split("\n\n");
        buffer = parts.pop() || "";

        for (const part of parts) {
          const lines = part.split("\n");
          let eventType = "message";
          let dataStr = "";
          for (const line of lines) {
            if (line.startsWith("event:")) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataStr += line.slice(5).trim();
            }
          }
          if (!dataStr) continue;
          const payload = JSON.parse(dataStr);

          if (eventType === "text") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: m.content + (payload.delta || "") }
                  : m
              )
            );
          } else if (eventType === "trace") {
            const step = payload as ToolTraceStep;
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantId) return m;
                const existing = m.toolTrace || [];
                const idx = existing.findIndex((t) => t.id === step.id);
                const nextTrace =
                  idx >= 0
                    ? existing.map((t, i) => (i === idx ? step : t))
                    : [...existing, step];
                return { ...m, toolTrace: nextTrace };
              })
            );
          } else if (eventType === "cart") {
            setCart(payload as CartState);
            setPreview(null);
          } else if (eventType === "menu") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, menuOptions: payload as ChatMessage["menuOptions"] }
                  : m
              )
            );
          } else if (eventType === "preview") {
            setPreview(payload as OrderPreview);
          } else if (eventType === "order_placed") {
            setActiveOrder({
              orderId: payload.orderId,
              status: "PLACED",
              total: payload.total,
              address: profile.address,
              createdAt: new Date().toISOString(),
              etaMins: cart.etaMins,
              items: cart.items,
            });
            setCart(EMPTY_CART);
            setPreview(null);
          }
        }
      }
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content:
                  m.content ||
                  `Stream error: ${
                    err instanceof Error ? err.message : "Unknown error"
                  }`,
              }
            : m
        )
      );
    } finally {
      setStreaming(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white shadow-sm">
              <UtensilsCrossed className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900">
                Twiggy Genie
              </h1>
              <p className="text-[11px] text-slate-500">
                AI Food Ordering · MCP Guardrails Active
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="hidden sm:flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs text-slate-700">
              <MapPin className="h-3.5 w-3.5 text-brand-600" />
              <span>{profile.city}</span>
              <span className="text-slate-300">|</span>
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
              <span className="uppercase font-semibold text-[11px]">
                {profile.diet}
              </span>
              {profile.allergens.length > 0 && (
                <>
                  <span className="text-slate-300">|</span>
                  <span className="text-rose-600 font-medium">
                    No {profile.allergens.join(", ")}
                  </span>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setAuthOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <User className="h-3.5 w-3.5 text-brand-600" />
              <span>{token ? "Connected" : "Auth / Profile"}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-5 p-4 lg:grid-cols-12">
        {/* Chat Column */}
        <section className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-sm lg:col-span-8 h-[calc(100vh-7.5rem)]">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Sparkles className="h-4 w-4 text-brand-600" />
              <span>Genie Chat</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => sendMessage(q)}
                  disabled={streaming}
                  className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-brand-50 hover:text-brand-700 hover:border-brand-200 transition-colors disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${
                  msg.role === "user" ? "justify-end" : "justify-start"
                }`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                    msg.role === "user"
                      ? "bg-brand-600 text-white"
                      : "bg-slate-100 text-slate-900"
                  }`}
                >
                  <div className="whitespace-pre-wrap">
                    {msg.content || (streaming && msg.role === "assistant" ? "Thinking..." : "")}
                  </div>
                  {msg.role === "assistant" && msg.menuOptions && msg.menuOptions.dishes.length > 0 && (
                    <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {msg.menuOptions.dishes.map((dish) => (
                        <div
                          key={dish.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs shadow-sm"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-slate-900">{dish.name}</p>
                            <p className="text-[11px] text-slate-500">
                              ₹{dish.price} · <span className="uppercase">{dish.diet}</span>
                              {dish.spiceLevel ? ` · ${dish.spiceLevel}` : ""}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleAddDishFromMenu(dish)}
                            disabled={cartBusy || !token}
                            className="shrink-0 rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                          >
                            + Add
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {msg.role === "assistant" && msg.toolTrace && (
                    <ToolTrace steps={msg.toolTrace} />
                  )}
                </div>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="flex items-center gap-2 border-t border-slate-100 p-3"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder='Ask Genie (e.g. "Veg biryani under ₹400" or "yes" to confirm)...'
              disabled={streaming}
              className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm focus:border-brand-500 focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={streaming || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50 transition-colors"
            >
              <Send className="h-4 w-4" />
              <span>Send</span>
            </button>
          </form>
        </section>

        {/* Right Sidebar: Cart & Order Tracker */}
        <aside className="space-y-4 lg:col-span-4">
          <CartPanel
            cart={cart}
            preview={preview}
            busy={cartBusy}
            onUpdateQty={handleUpdateQty}
            onClearCart={handleClearCart}
            onRefreshCart={refreshCart}
            onPreviewOrder={handlePreviewOrder}
            onPlaceOrder={handlePlaceOrder}
            onCancelPreview={() => setPreview(null)}
          />
          <OrderTracker
            order={activeOrder}
            busy={orderBusy}
            onRefresh={handleRefreshOrder}
            onCancel={handleCancelOrder}
          />
        </aside>
      </main>

      <AuthProfileModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        token={token}
        apiUrl={apiUrl}
        profile={profile}
        onSaveAuth={handleSaveAuth}
        onSaveProfile={handleSaveProfile}
        onGenerateEvalToken={handleGenerateEvalToken}
        onSignOut={handleSignOut}
      />
    </div>
  );
}
