import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { type AppVariables, authMiddleware } from "../mcp/authMiddleware";
import {
  handleCancelOrder,
  handlePlaceOrder,
  handlePreviewOrder,
  handleTrackOrder,
  placeOrderSchema,
  previewOrderSchema,
} from "../mcp/tools";

const router = new Hono<{ Variables: AppVariables }>();

router.use("*", authMiddleware);

router.post("/preview", async (c) => {
  const user = c.get("user");
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = previewOrderSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid preview payload", details: parsed.error.flatten() }, 400);
  }

  try {
    const result = await handlePreviewOrder(parsed.data, user);
    return c.json(result);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Failed to preview order" }, 400);
  }
});

router.post("/", async (c) => {
  const user = c.get("user");
  const rawBody = await c.req.json().catch(() => null);
  const parsed = placeOrderSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Invalid place_order payload", details: parsed.error.flatten() }, 400);
  }

  const result = await handlePlaceOrder(parsed.data, user);
  if (!result.success) {
    return c.json(result, 400);
  }
  return c.json(result, 201);
});

router.get("/:orderId/stream", async (c) => {
  const user = c.get("user");
  const orderId = c.req.param("orderId");
  const initial = await handleTrackOrder({ orderId }, user);
  if (initial.status === "NOT_FOUND") {
    return c.json(initial, 404);
  }

  return streamSSE(c, async (stream) => {
    let lastStatus = initial.status;
    let closed = false;

    c.req.raw.signal.addEventListener("abort", () => {
      closed = true;
    });

    await stream.writeSSE({
      event: "status",
      data: JSON.stringify({ orderId, status: lastStatus, timestamp: Date.now() }),
    });

    while (!closed && lastStatus !== "DELIVERED" && lastStatus !== "CANCELLED") {
      await stream.sleep(1000);
      if (closed) break;

      const current = await handleTrackOrder({ orderId }, user);
      if (current.status === "NOT_FOUND") break;

      if (current.status !== lastStatus) {
        lastStatus = current.status;
        await stream.writeSSE({
          event: "status",
          data: JSON.stringify({ orderId, status: lastStatus, timestamp: Date.now() }),
        });
      }
    }
  });
});

router.get("/:orderId", async (c) => {
  const user = c.get("user");
  const orderId = c.req.param("orderId");
  const result = await handleTrackOrder({ orderId }, user);
  if (result.status === "NOT_FOUND") {
    return c.json(result, 404);
  }
  return c.json(result);
});

router.post("/:orderId/cancel", async (c) => {
  const user = c.get("user");
  const orderId = c.req.param("orderId");
  const result = await handleCancelOrder({ orderId }, user);
  if (!result.success) {
    const status = result.reason === "Order not found" ? 404 : 400;
    return c.json(result, status);
  }
  return c.json(result);
});

export default router;
