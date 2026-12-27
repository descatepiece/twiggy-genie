import type {
  CartState,
  DietLevel,
  OrderPreview,
  TrackedOrder,
  UserProfile,
} from "./types";

const DEFAULT_API_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

export function getApiBaseUrl(): string {
  if (typeof window !== "undefined") {
    return (
      window.localStorage.getItem("tg_api_url") || DEFAULT_API_URL
    ).replace(/\/$/, "");
  }
  return DEFAULT_API_URL.replace(/\/$/, "");
}

function buildHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

export async function createEvalToken(params: {
  diet: DietLevel;
  allergens: string[];
  city: string;
  budget: number;
}): Promise<{ token: string }> {
  const res = await fetch(`${getApiBaseUrl()}/api/eval/token`, {
    method: "POST",
    headers: buildHeaders(),
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(`Failed to create eval token (${res.status})`);
  }
  return res.json();
}

export async function fetchProfile(token: string): Promise<UserProfile | null> {
  const res = await fetch(`${getApiBaseUrl()}/auth/profile`, {
    headers: buildHeaders(token),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.user ?? null;
}

export async function updateProfile(
  token: string,
  profile: Partial<UserProfile>
): Promise<UserProfile> {
  const res = await fetch(`${getApiBaseUrl()}/profile`, {
    method: "PUT",
    headers: buildHeaders(token),
    body: JSON.stringify(profile),
  });
  if (!res.ok) {
    throw new Error(`Failed to update profile (${res.status})`);
  }
  const data = await res.json();
  return data.user ?? (profile as UserProfile);
}

export async function signOutApi(token: string): Promise<void> {
  await fetch(`${getApiBaseUrl()}/auth/signout`, {
    method: "POST",
    headers: buildHeaders(token),
  }).catch(() => {});
}

export async function callMcpTool<T = unknown>(
  token: string,
  tool: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const url = new URL(`${getApiBaseUrl()}/mcp`);
  url.searchParams.set("tool", tool);
  url.searchParams.set("args", JSON.stringify(args));

  const res = await fetch(url.toString(), {
    method: "GET",
    headers: buildHeaders(token),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(errText || `MCP tool ${tool} failed (${res.status})`);
  }
  return res.json();
}

export async function viewCartApi(
  token: string,
  userId: number
): Promise<CartState> {
  try {
    return await callMcpTool<CartState>(token, "view_cart", { userId });
  } catch {
    const res = await fetch(`${getApiBaseUrl()}/cart/${userId}/view`, {
      headers: buildHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Failed to load cart (${res.status})`);
    }
    return res.json() as Promise<CartState>;
  }
}

export async function addToCartApi(
  token: string,
  dishId: string,
  qty = 1
): Promise<{ success: boolean; reason?: string; cart?: CartState }> {
  const res = await fetch(`${getApiBaseUrl()}/cart/add`, {
    method: "POST",
    headers: buildHeaders(token),
    body: JSON.stringify({ dishId, qty }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    return { success: false, reason: data.reason || data.error || `HTTP ${res.status}` };
  }
  const cartRes = await fetch(`${getApiBaseUrl()}/cart`, {
    headers: buildHeaders(token),
  });
  const cart = cartRes.ok ? ((await cartRes.json()) as CartState) : undefined;
  return { success: true, cart };
}

export async function updateCartQtyApi(
  token: string,
  dishId: string,
  qty: number
): Promise<CartState> {
  const res = await fetch(`${getApiBaseUrl()}/cart/update`, {
    method: "POST",
    headers: buildHeaders(token),
    body: JSON.stringify({ dishId, qty }),
  });
  if (!res.ok) {
    throw new Error(`Failed to update cart (${res.status})`);
  }
  return res.json() as Promise<CartState>;
}

export async function clearCartApi(token: string): Promise<CartState> {
  const res = await fetch(`${getApiBaseUrl()}/cart`, {
    method: "DELETE",
    headers: buildHeaders(token),
  });
  if (!res.ok) {
    throw new Error(`Failed to clear cart (${res.status})`);
  }
  return res.json() as Promise<CartState>;
}

export async function previewOrderApi(
  token: string,
  userId: number
): Promise<OrderPreview> {
  try {
    return await callMcpTool<OrderPreview>(token, "preview_order", { userId });
  } catch {
    const res = await fetch(`${getApiBaseUrl()}/orders/preview`, {
      method: "POST",
      headers: buildHeaders(token),
      body: JSON.stringify({ userId }),
    });
    if (!res.ok) {
      throw new Error(`Preview order failed (${res.status})`);
    }
    return res.json();
  }
}

export async function placeOrderApi(
  token: string,
  params: {
    confirmationId: string;
    confirmHighValue: boolean;
    userId: number;
  }
): Promise<{ success: boolean; orderId?: string; reason?: string }> {
  try {
    return await callMcpTool(token, "place_order", params);
  } catch {
    const res = await fetch(`${getApiBaseUrl()}/orders`, {
      method: "POST",
      headers: buildHeaders(token),
      body: JSON.stringify(params),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return {
        success: false,
        reason: err.reason || `Place order failed (${res.status})`,
      };
    }
    const data = await res.json();
    return { success: true, orderId: String(data.orderId) };
  }
}

export async function trackOrderApi(
  token: string,
  orderId: string
): Promise<TrackedOrder> {
  return callMcpTool<TrackedOrder>(token, "track_order", { orderId });
}

export async function cancelOrderApi(
  token: string,
  orderId: string
): Promise<{ success: boolean; reason?: string }> {
  return callMcpTool<{ success: boolean; reason?: string }>(
    token,
    "cancel_order",
    { orderId }
  );
}

/**
 * Subscribe to SSE live order updates via GET /orders/:id/stream.
 * Uses fetch streaming so Bearer auth header is included.
 */
export function subscribeOrderStream(
  token: string,
  orderId: string,
  onUpdate: (order: Partial<TrackedOrder>) => void,
  onFallback: () => void
): () => void {
  const controller = new AbortController();

  (async () => {
    try {
      const res = await fetch(
        `${getApiBaseUrl()}/orders/${encodeURIComponent(orderId)}/stream`,
        {
          method: "GET",
          headers: {
            Accept: "text/event-stream",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal: controller.signal,
        }
      );

      if (!res.ok || !res.body) {
        onFallback();
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() || "";

        for (const block of blocks) {
          const dataLine = block
            .split("\n")
            .find((l) => l.startsWith("data:"));
          if (!dataLine) continue;
          try {
            const parsed = JSON.parse(dataLine.slice(5).trim());
            onUpdate(parsed);
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        onFallback();
      }
    }
  })();

  return () => controller.abort();
}
