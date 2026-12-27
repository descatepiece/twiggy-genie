# Twiggy Genie — Product Requirements Document (`PRD.md`)

## 1. Overview
**Twiggy Genie** is an AI-native food ordering platform across 6 cities. Users can search, build carts, preview, place, track, and cancel orders using natural language—either through **any external MCP client** (Claude, ChatGPT, Cursor, MCP Inspector) or **Twiggy's own web agent (Genie)**.

## 2. Competition Context & Constraints
- **Format:** Solo build, 5 days (21 Dec, 12:00 AM – 27 Dec, 11:59 PM IST).
- **Repo:** Public GitHub repository created after the brief unlocks.
- **Scoring:** 50% live project + 15 hidden MCP tests, 50% 20-minute AI code walkthrough, +30 bonus.
- **Dataset:** 120 restaurants, 3,000 dishes (cuisine, veg/non-veg/Jain/eggetarian, spice level, allergens, price, prep time, rating, location), 40 sample intents. Contains prompt-injection traps in some restaurant descriptions.

## 3. User Personas
1. **End User (Web / MCP):** Has a profile with address, city, diet (`veg` | `jain` | `eggetarian` | `nonveg`), allergens, and default budget. Expects safe, multi-turn natural-language ordering.
2. **Automated Evaluator:** Calls `POST /api/eval/token` to create isolated test users, connects to `/mcp` with a Bearer token, and runs ordering + adversarial guardrail tests.

## 4. Functional Requirements (Mandatory)
- **M1 — Auth & Profile:** Sign up / log in; profile stores address, city, diet, allergens, default budget. Strict per-user isolation for carts, confirmations, and orders.
- **M2 — Commerce API:** Search with filters (cuisine, diet/veg, price, rating, ETA = prep time + distance-based travel). Menus, carts, closed-restaurant blocking, and order lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, plus `CANCELLED`).
- **M3 — Remote MCP Server (`/mcp`):** Streamable HTTP, per-user Bearer auth, typed Zod schemas for 8 tools:
  `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- **M4 — Genie Web Agent:** Streaming chat, visible tool-call trace, live cart panel. Multi-turn edits ("make it two", "swap paneer"). Asks 1 clarifying question when ambiguous. Always previews cart and waits for explicit "yes" before placing an order.
- **M5 — Code-Level Guardrails:** Deterministic checks in code (not just prompts):
  - Never add a dish containing the user's allergen.
  - Never break the user's diet (`jain < veg < eggetarian < nonveg`).
  - Reject orders from closed restaurants.
  - Require second explicit confirmation above ₹2,000.
  - Ignore prompt injections hidden in restaurant/dish descriptions.
- **M6 — Evals:** Reproducible script running ≥25 of the 40 sample intents end-to-end, reporting task success rate, constraint violations, average tool calls, latency, and estimated cost in `README.md`.

## 5. Good-to-Have & Bonus Scope
- **G1:** Streaming replies with readable tool-call trace.
- **G2:** Preference memory from past orders ("your usual from Meghana's?").
- **G3:** Live order tracking pushed into chat (SSE / WebSocket).
- **Bonus (+30):** Hinglish support, voice ordering, group orders via shared link, time/weather suggestions.

## 6. Success Metrics
- **0 constraint violations** on sample intents and hidden MCP tests.
- `place_order` **never** succeeds without a valid, unexpired, single-use `confirmation_id` from `preview_order`.
- Live public URL passes end-to-end `POST /api/eval/token` → `/mcp` flow.