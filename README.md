# Twiggy Genie

AI-native food ordering platform across 6 Indian cities (Mumbai, Delhi, Bengaluru, Pune, Hyderabad, Chennai) with a Streamable HTTP MCP server, deterministic safety guardrails, two-phase order commits, live SSE order tracking, and a Next.js Genie web agent (including Hinglish support).

---

## Repository Structure

| Path | Description |
| :--- | :--- |
| `apps/api` | Hono + TypeScript backend, `/mcp` Streamable HTTP & stdio MCP server, `/api/eval/token`, guardrails, order simulator, SSE stream |
| `apps/web` | Next.js 14 App Router Genie web UI (`/` and `/api/chat` streaming agent, `CartPanel`, `OrderTracker`, `AuthProfileModal`) |
| `packages/shared` | Shared Zod schemas, diet hierarchy (`jain < veg < eggetarian < nonveg`), allergen canonicalization, Haversine ETA |
| `data/` | Deterministic catalog & eval dataset: `restaurants.json` (120), `dishes.json` (3,000), `sample_intents.json` (40) |
| `evals/` | Reproducible end-to-end eval runner (`run_evals.ts`) and output (`report.json`) |
| `ARCHITECTURE.md` | System layers, two-phase commit flow, simulator, and security invariants |

---

## Quick Start (Local Development)

### 1. Install Dependencies
```bash
npm install
npm --prefix apps/api install
npm --prefix apps/web install
```

### 2. Optional: Seed PostgreSQL
If `DATABASE_URL` is configured, seed the 120 restaurants and 3,000 dishes idempotently:
```bash
npm --prefix apps/api run seed
```
> Without `DATABASE_URL`, `REDIS_URL`, or `MONGODB_URI`, the API boots using in-memory stores and the JSON catalog in `data/`.

### 3. Start API & Web Servers
```bash
# Terminal 1: API + MCP server (port 3001)
npm --prefix apps/api run start

# Terminal 2: Genie Web App (port 3000)
npm --prefix apps/web run dev
```
Verify health:
```bash
curl http://localhost:3001/health
```

### 4. Run Unit & Guardrail Tests
```bash
npm --prefix apps/api run test
```

---

## Test-Token Instructions (`POST /api/eval/token`)

Create an isolated test user with custom diet, allergens, city, and budget, and receive a Bearer token usable directly on `/mcp` and `/orders/*`:

```bash
curl -s -X POST http://localhost:3001/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Pune","budget":500}'
```

Response (`201`):
```json
{
  "token": "tg_eval_..."
}
```

Use the token against `/mcp`:
```bash
curl -s -X POST http://localhost:3001/mcp \
  -H "Authorization: Bearer tg_eval_..." \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_restaurants","arguments":{"city":"Pune"}}}'
```

---

## MCP Client Configuration

### Option A: Remote Streamable HTTP (`/mcp`)
Point any MCP client (Cursor, Claude Desktop, MCP Inspector) at:
- **URL:** `http://localhost:3001/mcp` (or your deployed API URL + `/mcp`)
- **Headers:** `Authorization: Bearer <tg_eval_...>`

Example `.cursor/mcp.json`:
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:3001/mcp",
      "headers": {
        "Authorization": "Bearer tg_eval_your_token_here"
      }
    }
  }
}
```

### Option B: Local Stdio Transport
```json
{
  "mcpServers": {
    "twiggy-genie-stdio": {
      "command": "npm",
      "args": ["--prefix", "apps/api", "run", "mcp"]
    }
  }
}
```

### Exposed MCP Tools (8)
1. `search_restaurants` — filter by `query`, `cuisine`, `city`, `diet`, `maxPrice`, `minRating`, `maxEtaMins`
2. `get_menu` — sanitized restaurant menu with `diet`, `maxPrice`, `spiceLevel` filters
3. `add_to_cart` — enforces restaurant-open, diet hierarchy, and canonicalized allergen guardrails
4. `view_cart` — items, subtotal, fees, total, ETA, diet/allergen summary
5. `preview_order` — validates cart, computes `cartHash`, sets `requiresHighValueAck` if `> ₹2,000`, issues 5-min single-use `confirmationId`
6. `place_order` — requires `confirmation_id` (and `confirmHighValue: true` if `> ₹2,000`)
7. `track_order` — scoped to authenticated `userId`
8. `cancel_order` — scoped to `userId` (`PLACED` or `ACCEPTED` only)

---

## Deployment Guide

### Backend (`apps/api` on Railway / Render)
1. Provision **PostgreSQL** (Neon / Supabase), **MongoDB** (Atlas, optional), and **Redis** (Upstash, optional).
2. Set environment variables:
   - `PORT=3001`
   - `DATABASE_URL=postgres://...`
   - `REDIS_URL=rediss://...` (optional)
   - `MONGODB_URI=mongodb+srv://...` (optional)
3. Build & start commands:
   - **Build:** `npm --prefix apps/api run build`
   - **Start:** `npm --prefix apps/api run start`
4. Run `npm --prefix apps/api run seed` once against production `DATABASE_URL`.

### Frontend (`apps/web` on Vercel)
1. Set root directory to `apps/web` (or monorepo root with `npm --prefix apps/web run build`).
2. Set `NEXT_PUBLIC_API_URL` to your deployed `apps/api` URL.

---

## Evaluation Suite (`evals/run_evals.ts`)

Run the reproducible end-to-end eval suite against a running API server:
```bash
npx tsx evals/run_evals.ts
```
- Executes 40 intents from `data/sample_intents.json` (normal orders, multi-turn edits, Hinglish, allergen traps, diet traps, closed-restaurant traps, `> ₹2,000` high-value traps, prompt-injection traps, and ambiguous intents).
- Writes detailed metrics to `evals/report.json`.

### Eval Results (`evals/report.json`)

| Metric | Value |
| :--- | :--- |
| Intents Evaluated | 40 / 40 (`data/sample_intents.json` via `POST /api/eval/token` → `POST /mcp`) |
| Task Success Rate | 40/40 (100%) |
| Constraint Violations | 0 |
| Avg Tool Calls / Intent | 4.38 |
| p50 / p95 Latency | 48ms / 69ms |
| Est. Cost (USD) | $0.0168 |
