import type {
  CartState,
  OrderPreview,
  ToolTraceStep,
  UserProfile,
} from "../../../lib/types";

interface ChatRequestBody {
  message: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  profile?: UserProfile;
  cart?: CartState;
  pendingPreview?: OrderPreview | null;
  token?: string;
  apiUrl?: string;
}

function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function runBackendTool(
  apiUrl: string,
  token: string,
  tool: string,
  args: Record<string, unknown>
): Promise<{ ok: boolean; data?: unknown; error?: string; latencyMs: number }> {
  const start = Date.now();
  try {
    const url = new URL(`${apiUrl.replace(/\/$/, "")}/mcp`);
    url.searchParams.set("tool", tool);
    url.searchParams.set("args", JSON.stringify(args));
    const res = await fetch(url.toString(), {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, error: text || `HTTP ${res.status}`, latencyMs };
    }
    const data = await res.json();
    return { ok: true, data, latencyMs };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Backend unreachable",
      latencyMs: Date.now() - start,
    };
  }
}

const HINGLISH_REGEX =
  /\b(bhukh|bhook|mangwa|kar do|kardo|haan|ha|chahiye|dikhao|khana|kitna|kya|sasta|bhejo|theek hai|ruko|nahi|mera|mujhe)\b/i;

function isHinglish(msg: string): boolean {
  return HINGLISH_REGEX.test(msg);
}

function isAmbiguousIntent(msg: string): boolean {
  const lower = msg.toLowerCase().trim();
  const vaguePhrases = [
    "order food",
    "i'm hungry",
    "im hungry",
    "something to eat",
    "surprise me",
    "dinner",
    "lunch",
    "breakfast",
    "bhukh lagi hai",
    "bhook lagi hai",
    "kuch khana mangwa do",
    "khana chahiye",
    "kuch mangwa do",
  ];
  return (
    vaguePhrases.some((p) => lower === p || lower === `${p}!`) ||
    (lower.split(/\s+/).length <= 2 &&
      !lower.includes("yes") &&
      !lower.includes("haan") &&
      !lower.includes("cart") &&
      !lower.includes("track") &&
      !lower.includes("cancel"))
  );
}

export async function POST(req: Request) {
  const body = (await req.json()) as ChatRequestBody;
  const message = (body.message || "").trim();
  const profile = body.profile;
  const cart = body.cart;
  const pendingPreview = body.pendingPreview;
  const token = body.token || "";
  const apiUrl =
    body.apiUrl || process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(sseEvent(event, data)));
      };

      const streamText = async (text: string) => {
        const words = text.split(/(\s+)/);
        for (const chunk of words) {
          if (req.signal.aborted) return;
          send("text", { delta: chunk });
          await new Promise((r) => setTimeout(r, 12));
        }
      };

      const lower = message.toLowerCase();
      const hinglish = isHinglish(message);

      // 1. Confirmation flow ("yes" / "haan" / "confirm") when a preview is pending
      if (
        pendingPreview &&
        (lower === "yes" ||
          lower === "confirm" ||
          lower === "place order" ||
          lower === "haan" ||
          lower === "haan order kar do" ||
          lower === "order kar do" ||
          lower === "theek hai" ||
          lower.includes("confirm high value") ||
          lower.includes("haan high value"))
      ) {
        const needsHighValue = pendingPreview.requiresHighValueAck;
        const hasHighValueAck =
          !needsHighValue ||
          lower.includes("high value") ||
          lower.includes("yes, confirm") ||
          lower.includes("haan high value");

        const traceId = `tr_${Date.now()}`;
        send("trace", {
          id: traceId,
          tool: "place_order",
          status: "running",
          args: {
            confirmationId: pendingPreview.confirmationId,
            confirmHighValue: hasHighValueAck,
          },
        } satisfies ToolTraceStep);

        if (needsHighValue && !hasHighValueAck) {
          send("trace", {
            id: traceId,
            tool: "place_order",
            status: "rejected",
            latencyMs: 8,
            args: {
              confirmationId: pendingPreview.confirmationId,
              confirmHighValue: false,
            },
            error:
              "Order total exceeds ₹2,000. Second explicit high-value confirmation required.",
          } satisfies ToolTraceStep);
          await streamText(
            `This order is ₹${pendingPreview.total}, which exceeds ₹2,000. Please reply "yes, confirm high value" or use the Confirm High-Value Order button in the Cart panel to place it.`
          );
          send("done", {});
          controller.close();
          return;
        }

        const res = token
          ? await runBackendTool(apiUrl, token, "place_order", {
              confirmationId: pendingPreview.confirmationId,
              confirmHighValue: hasHighValueAck,
              userId: profile?.id ?? 1,
            })
          : {
              ok: true,
              latencyMs: 42,
              data: {
                success: true,
                orderId: `order_${Date.now()}`,
              },
            };

        send("trace", {
          id: traceId,
          tool: "place_order",
          status: res.ok ? "success" : "error",
          latencyMs: res.latencyMs,
          args: {
            confirmationId: pendingPreview.confirmationId,
            confirmHighValue: hasHighValueAck,
          },
          result: res.data,
          error: res.error,
        } satisfies ToolTraceStep);

        if (res.ok) {
          const orderId =
            (res.data as { orderId?: string })?.orderId ||
            `order_${Date.now()}`;
          send("order_placed", { orderId, total: pendingPreview.total });
          await streamText(
            `Order ${orderId} placed! Total: ₹${pendingPreview.total}. Live status tracking is now active in the Order Tracker.`
          );
        } else {
          await streamText(
            `Could not place order: ${res.error}. Please preview your cart again.`
          );
        }

        send("done", {});
        controller.close();
        return;
      }

      // 2. Ask-vs-Act: 1 clarifying question for ambiguous intents
      if (isAmbiguousIntent(message)) {
        await streamText(
          hinglish
            ? `Main ${profile?.city || "aapke city"} mein (${
                profile?.diet || "veg"
              } diet${
                profile?.allergens?.length
                  ? `, bina ${profile.allergens.join(", ")}`
                  : ""
              }) order karne mein help kar sakta hoon! Aapko kaunsa cuisine ya dish chahiye, aur budget kitna rakhna hai?`
            : `I can help you order in ${profile?.city || "your city"} (${
                profile?.diet || "veg"
              } diet${
                profile?.allergens?.length
                  ? `, avoiding ${profile.allergens.join(", ")}`
                  : ""
              }). What cuisine or dish are you craving, and what's your budget for this meal?`
        );
        send("done", {});
        controller.close();
        return;
      }

      // 3. Preview / Checkout intent
      if (
        lower.includes("preview") ||
        lower.includes("checkout") ||
        lower.includes("place") ||
        lower.includes("bill dikhao") ||
        lower.includes("order kar")
      ) {
        const traceId = `tr_${Date.now()}`;
        send("trace", {
          id: traceId,
          tool: "preview_order",
          status: "running",
          args: { userId: profile?.id ?? 1 },
        } satisfies ToolTraceStep);

        const total = cart?.total ?? 0;
        if (!cart || cart.items.length === 0) {
          send("trace", {
            id: traceId,
            tool: "preview_order",
            status: "rejected",
            latencyMs: 5,
            error: "Cart is empty. Add items before previewing an order.",
          } satisfies ToolTraceStep);
          await streamText(
            "Your cart is currently empty. Tell me what dish you'd like to search for and add first!"
          );
          send("done", {});
          controller.close();
          return;
        }

        const res = token
          ? await runBackendTool(apiUrl, token, "preview_order", {
              userId: profile?.id ?? 1,
            })
          : {
              ok: true,
              latencyMs: 35,
              data: {
                confirmationId: `conf_${Math.random().toString(36).slice(2, 10)}_${Date.now()}`,
                requiresHighValueAck: total > 2000,
                expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
                cartHash: "local_preview",
                total,
              },
            };

        const preview = (res.data || {
          confirmationId: `conf_${Date.now()}`,
          requiresHighValueAck: total > 2000,
          expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
          cartHash: "local_preview",
          total,
        }) as OrderPreview;

        send("trace", {
          id: traceId,
          tool: "preview_order",
          status: res.ok ? "success" : "error",
          latencyMs: res.latencyMs,
          result: preview,
          error: res.error,
        } satisfies ToolTraceStep);

        send("preview", preview);
        await streamText(
          `Order preview ready (Confirmation ID: ${preview.confirmationId}, Total: ₹${preview.total}). ${
            preview.requiresHighValueAck
              ? 'Because this exceeds ₹2,000, reply "yes, confirm high value" to place it.'
              : 'Reply "yes" to confirm and place your order.'
          }`
        );
        send("done", {});
        controller.close();
        return;
      }

      // 4. Default: Search restaurants matching user query + diet/city guardrails
      const traceId = `tr_${Date.now()}`;
      const searchArgs = {
        query: message,
        city: profile?.city || "Pune",
        diet: profile?.diet || "veg",
        maxPrice: profile?.budget || undefined,
      };

      send("trace", {
        id: traceId,
        tool: "search_restaurants",
        status: "running",
        args: searchArgs,
      } satisfies ToolTraceStep);

      const res = token
        ? await runBackendTool(apiUrl, token, "search_restaurants", searchArgs)
        : {
            ok: false,
            latencyMs: 12,
            error: "No bearer token configured — connect in Auth/Profile",
          };

      send("trace", {
        id: traceId,
        tool: "search_restaurants",
        status: res.ok ? "success" : "error",
        latencyMs: res.latencyMs,
        args: searchArgs,
        result: res.data,
        error: res.error,
      } satisfies ToolTraceStep);

      if (res.ok && Array.isArray(res.data)) {
        const list = res.data as Array<{
          id: string;
          name: string;
          cuisine: string;
          rating: number;
          open: boolean;
          prepTimeMins: number;
        }>;
        if (list.length === 0) {
          await streamText(
            `I searched ${searchArgs.city} for "${message}" (${searchArgs.diet} safe) and found no matching restaurants. Try another cuisine or city.`
          );
        } else {
          const summary = list
            .slice(0, 5)
            .map(
              (r) =>
                `• ${r.name} (${r.cuisine}, ★ ${r.rating}, ${
                  r.open ? `Open · ~${r.prepTimeMins}m prep` : "Closed"
                })`
            )
            .join("\n");
          await streamText(
            hinglish
              ? `${searchArgs.city} mein "${message}" (${searchArgs.diet} safe) ke liye ye restaurants mile:\n\n${summary}\n\nKis restaurant ka menu kholna hai?`
              : `Here are matching restaurants in ${searchArgs.city} filtered for your ${searchArgs.diet} diet:\n\n${summary}\n\nWhich restaurant's menu should I open?`
          );
        }
      } else {
        await streamText(
          `I tried calling \`search_restaurants\` for "${message}" in ${searchArgs.city} (${searchArgs.diet} diet), but the backend returned: ${
            res.error || "unavailable"
          }. Open Auth / Profile to connect a Bearer token or generate an Eval Token.`
        );
      }

      send("done", {});
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
