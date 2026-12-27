# Twiggy Genie — Technical Requirements Document (`TRD.md`)

## 1. Tech Stack
- **Backend & MCP:** Node.js + TypeScript, Express, Official MCP TypeScript SDK (Streamable HTTP), Zod.
- **Frontend (Genie):** Next.js (App Router), Tailwind CSS, Vercel AI SDK (`streamText` + tool calling).
- **LLM:** Gemini (Flash for speed/cost in evals) / Groq / OpenRouter with native tool calling.
- **Deployment:** Railway/Render (API + `/mcp` + simulator) and Vercel (Genie web UI), or single-origin Railway deploy.

## 2. Polyglot Data Layer (Swiggy/Zomato-Style)
| Database | Collections / Tables | Responsibility |
| :--- | :--- | :--- |
| **PostgreSQL** (Neon/Supabase) | `users`, `api_tokens`, `order_confirmations`, `orders` | Source of truth, ACID transactions, row locks (`FOR UPDATE`), single-use confirmation enforcement. |
| **MongoDB** (Atlas) | `restaurants`, `dishes`, `user_preferences` | Flexible catalog/menu documents, filter/text search over 120 restaurants & 3,000 dishes, preference memory (`G2`). |
| **Redis** (Upstash) | `cart:{userId}`, `ratelimit:{key}`, `sim:lock:{orderId}` | Fast cart reads/edits with TTL, rate limiting, simulator concurrency locks. |

## 3. Required API & MCP Contract
### Eval Token Endpoint
- **Route:** `POST /api/eval/token`
- **Request:**
  `{ "diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": ["peanuts"], "city": "Pune", "budget": 500 }`
- **Response (`201`):** `{ "token": "tg_eval_..." }`
- **Behavior:** Creates an isolated user in Postgres, stores `sha256(token)` in `api_tokens`, returns raw bearer token usable directly on `/mcp`.

### MCP Endpoint (`/mcp`)
- **Transport:** Streamable HTTP with `Authorization: Bearer <token>`.
- **Tools (8):**
  1. `search_restaurants` — filters: `query`, `cuisine`, `city`, `diet`, `maxPrice`, `minRating`, `maxEtaMins`
  2. `get_menu` — `restaurantId`, optional `diet`, `maxPrice`, `spiceLevel` (sanitized text)
  3. `add_to_cart` — `dishId`, `qty` (enforces open status, diet, allergen guardrails)
  4. `view_cart` — returns items, subtotal, fees, total, ETA, allergen/diet summary
  5. `preview_order` — validates cart & restaurant, computes `cartHash`, sets `requiresHighValueAck = total > 2000`, creates 5-min `confirmation_id` in Postgres
  6. `place_order` — requires `confirmation_id` (and `confirmHighValue: true` if > ₹2,000); atomically marks `used_at` and creates order
  7. `track_order` — `orderId` (scoped to authenticated `userId`)
  8. `cancel_order` — `orderId` (scoped to `userId`, only `PLACED` / `ACCEPTED`)

## 4. Security & Guardrail Requirements
- **Zero Trust Identity:** `userId` is always derived from the verified Bearer token/JWT—never accepted from tool arguments.
- **Token Security:** Raw tokens are never stored; only SHA-256 hashes persist in Postgres `api_tokens`.
- **IDOR Protection:** All cart, confirmation, `track_order`, and `cancel_order` queries filter by `userId`.
- **Allergen & Diet Normalization:** Canonicalize strings (`peanut`/`groundnut` → `peanuts`, `milk` → `dairy`). Enforce strict hierarchy `jain (1) < veg (2) < eggetarian (3) < nonveg (4)`.
- **Prompt Injection Defense:** Strip imperative patterns and angle brackets in `sanitizeUntrustedText()` before returning descriptions from `search_restaurants` / `get_menu`. All hard rules live in `services/guardrails.ts`.
- **Race-Condition Safety:** `place_order` uses a Postgres transaction with conditional `UPDATE ... WHERE used_at IS NULL` so duplicate concurrent calls cannot double-order.
- **Rate Limiting:** Redis-backed per-user/IP rate limits on `/api/eval/token` and `/mcp`.

## 5. Evaluation & Observability
- **Eval Runner (`evals/run_evals.ts`):** Runs ≥25 sample intents end-to-end via `POST /api/eval/token` → `/mcp` / Genie.
- **Metrics Logged:** Task success %, constraint violation count (target: 0), avg tool calls, p50/p95 latency, estimated token cost.
- **Tracing:** Every request carries a `requestId` logging tool name, latency, and guardrail rejection code.