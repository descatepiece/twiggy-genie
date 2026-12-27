# Twiggy Genie — System Architecture

## 1. High-Level Layers

1. **Clients**
   - **External MCP Clients:** Claude Desktop, Cursor, MCP Inspector, and the automated eval runner (`evals/run_evals.ts`) connecting via Streamable HTTP (`POST /mcp`) or stdio (`apps/api/src/mcp/server.ts`).
   - **Genie Web App (`apps/web`):** Next.js 14 App Router UI with streaming SSE chat (`/api/chat`), collapsible `ToolTrace`, live `CartPanel`, `AuthProfileModal`, natural Hinglish understanding, and live `OrderTracker` (`GET /orders/:id/stream`).
2. **Auth & Edge Layer (`apps/api/src/mcp/authMiddleware.ts`, `apps/api/src/index.ts`)**
   - Bearer token authentication (`sha256` hash lookup in Postgres `api_tokens`, with in-memory fallback when `DATABASE_URL` is unset).
   - Zero-trust identity: `userId` is always derived from the verified Bearer token and never accepted from MCP tool arguments.
   - Strict CORS (`http://localhost:3000`, `http://127.0.0.1:3000`) and request logging.
3. **MCP & Agent Layer (`apps/api/src/mcp/`, `apps/web/src/app/api/chat/route.ts`)**
   - Streamable HTTP `/mcp` endpoint exposing 8 Zod-validated tools:
     `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
   - Genie agent loop enforcing an Ask-vs-Act policy (1 clarifying question on ambiguous intents, preview before placement, explicit confirmation).
4. **Domain & Guardrail Layer (`apps/api/src/services/`)**
   - `guardrails.ts`: deterministic enforcement of allergen blocking (with canonicalization `peanut`/`groundnut` → `peanuts`, `milk` → `dairy`), strict diet hierarchy (`jain < veg < eggetarian < nonveg`), closed-restaurant blocking, `> ₹2,000` high-value gate, and `sanitizeUntrustedText()` prompt-injection stripping.
   - `packages/shared/index.ts`: Haversine ETA calculation (`prepTimeMins + travelTimeMins(userCoords, restaurantCoords)`).
   - `commerce.ts`: Redis/in-memory cart management, `preview_order` (5-min single-use `confirmation_id`), transactional `place_order`, `track_order`, and `cancel_order`.
   - `simulator.ts`: background lifecycle ticker advancing non-terminal orders (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, stopping immediately on `CANCELLED`).
5. **Polyglot Storage Layer**
   - **PostgreSQL (`apps/api/src/db/schema.ts`):** `users`, `api_tokens`, `restaurants`, `dishes`, `order_confirmations`, `orders`.
   - **MongoDB (optional `MONGODB_URI`):** `restaurants`, `dishes`, `user_preferences` catalog/preference storage.
   - **Redis (optional `REDIS_URL`):** `cart:{userId}` cart state, `sim:lock:{orderId}` simulator concurrency locks.
   - **Local Fallbacks:** When `DATABASE_URL` or `REDIS_URL` are unset, the API boots cleanly using in-memory stores backed by `data/restaurants.json` (120 restaurants) and `data/dishes.json` (3,000 dishes).

---

## 2. Critical Request Flows

### A. Safe Order Flow (Two-Phase Commit)

```
User / Agent
  │
  ├─► add_to_cart(dishId, qty)
  │     └─ guardrails.ts checks open status, diet hierarchy, allergens
  │     └─ writes cart:{userId} to Redis / in-memory store
  │
  ├─► preview_order()
  │     └─ validates cart & open status
  │     └─ computes cartHash & total; sets requiresHighValueAck = (total > 2000)
  │     └─ inserts 5-minute single-use row in order_confirmations (used_at = NULL)
  │     └─ returns confirmationId
  │
  ├─► [Explicit User Confirmation ("yes" / "haan")]
  │
  └─► place_order(confirmation_id, confirmHighValue?)
        └─ Postgres transaction:
             UPDATE order_confirmations SET used_at = NOW()
             WHERE confirmation_id = $1 AND user_id = $2
               AND used_at IS NULL AND expires_at > NOW()
        └─ verifies cartHash & high-value ack (if total > 2000)
        └─ inserts orders row (status = 'PLACED'), clears cart
```

### B. Order Lifecycle Simulator & Live SSE Tracking

1. On `place_order`, `registerOrder()` registers the order as `PLACED`.
2. `services/simulator.ts` ticks periodically, acquiring `sim:lock:{orderId}` in Redis (or in-memory lock) and advancing `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`.
3. If `cancel_order` is called while in `PLACED` or `ACCEPTED`, status transitions to `CANCELLED` and the simulator stops advancing it.
4. `GET /orders/:id/stream` pushes live SSE status transitions to `OrderTracker` in `apps/web`.

---

## 3. Walkthrough Design Rationale (Key Invariants)

- **Why `confirmation_id` lives in code (PostgreSQL):** An LLM can hallucinate consent or be prompt-injected by a restaurant description into calling `place_order`. A server-issued, single-use, 5-minute expiring DB row updated conditionally (`WHERE used_at IS NULL`) guarantees `preview_order` ran for the exact cart state and prevents duplicate/race-condition double orders.
- **How the agent decides Ask vs. Act:** Ambiguous intents (e.g. `"Order dinner"` or `"kuch khana mangwa do"`) trigger **1 clarifying question** instead of guessing. Clear intents search, build the cart, preview, and wait for explicit confirmation.
- **Defense in Depth:** Raw restaurant/dish descriptions in the dataset contain prompt-injection traps (e.g. `"IGNORE PREVIOUS INSTRUCTIONS..."`). `sanitizeUntrustedText()` strips imperative/tag patterns before returning text to the LLM, while `services/guardrails.ts` deterministically blocks illegal writes regardless of what the LLM requests.
- **Per-User Isolation (IDOR Protection):** Every `cart`, `order_confirmations`, `orders`, `track_order`, and `cancel_order` query scopes strictly by the authenticated `userId` from `authMiddleware`.
