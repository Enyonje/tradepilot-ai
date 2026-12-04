# TradePilot AI

TradePilot AI is an independent commerce research and operations application. It has its own React frontend, Express API, PostgreSQL database, Prisma schema, AI gateway and deployment configuration. It has no Nexus Core dependency.

## Current implemented modules

- React + Vite + TypeScript dashboard.
- Express + TypeScript API and PostgreSQL persistence.
- OpenAI → Gemini → Groq provider fallback.
- CJdropshipping catalogue search.
- Google Trends via SerpApi.
- eBay sold-comps via Trawl (third-party provider, not an official eBay API).
- Product research orchestration with persisted agent runs.
- Autonomous scheduled research loop (configuration persisted in PostgreSQL).
- Profit / ROI / break-even calculator.
- Supplier records and manual supplier-review flag.
- Shopify Admin API read-orders connector and DRAFT product creation.
- Admin-key protection for all write operations.
- Human approval gate and audit history through agent runs / evidence metadata.

## Important scope boundaries

This release is **not a fully autonomous dropshipping business** and must not be represented as production-certified. It automates research and evaluation only. It does not place supplier orders, charge payment methods, synchronize order webhooks, buy shipping labels, fulfill orders, handle returns/refunds, or operate Amazon/eBay/Walmart/WooCommerce stores.

Shopify integration can create a **DRAFT** product only. It is disabled by default and requires all of:
1. `SHOPIFY_DRAFT_CREATION_ENABLED=true`,
2. an opportunity manually moved to `APPROVED`,
3. a manually reviewed supplier linked to the opportunity,
4. a configured Shopify store and Admin API token.

The opportunity status is not changed to `LISTED` when a draft is created. A Shopify draft is not a live listing. No autonomous purchasing is implemented.

Supplier `verified` is a manual internal review flag, not third-party identity verification or proof of supplier reliability.

## Research and profit safeguards

- Supplier prices without explicit currency are excluded.
- Supplier currency must exactly match the target market currency; there is no automatic FX conversion.
- eBay sold-comps are supported only for US (USD) and UK (GBP).
- Autopilot only evaluates eBay target markets; it will not use eBay sold prices as Amazon or Shopify sold-price evidence.
- At least three usable sold-price records and a successful trend connector response are required to create a market comparison.
- Marketplace fees, payment fees, shipping estimates, tax/duty estimates and fee-source reference must be explicitly configured for each target market. No default global fee schedule is assumed.
- Fee rates are user-provided and should be verified against the seller's own marketplace account and local tax/customs advice.
- ROI is net profit divided by total modeled costs, not supplier cost alone.
- AI output is advisory and cannot approve purchases, publish products, or override evidence gates.

## Requirements

- Node.js 20+
- npm 10+
- Docker Desktop / Docker Engine

## Local setup

```bash
cp .env.example .env
# Set API_ADMIN_KEY to a long random secret.
docker compose up -d
npm ci
npm run db:generate
npm run db:migrate
npm run dev
```

Frontend: http://localhost:5173  
API health: http://localhost:4000/api/health

On Windows PowerShell, use `Copy-Item .env.example .env`.

All API requests except `GET /api/health` and CORS preflight require the `x-tradepilot-admin-key` header when `API_ADMIN_KEY` is configured. The dashboard prompts for the key and stores it in `sessionStorage` for the current browser session. In production, the API refuses to start without `API_ADMIN_KEY`. This is a single-operator access gate, **not** multi-user authentication, tenant isolation, or a substitute for a full account system.

## Environment variables

See `.env.example`. Keep every provider/store secret on the backend. Never put secret keys in `VITE_` variables.

Optional connectors:
- `CJ_API_KEY`
- `SERPAPI_API_KEY`
- `TRAWL_API_KEY` and `TRAWL_API_BASE`
- `SHOPIFY_STORE_DOMAIN` and `SHOPIFY_ADMIN_TOKEN`

AI provider keys:
- `OPENAI_API_KEY`
- `GEMINI_API_KEY`
- `GROQ_API_KEY`

## API routes

- `GET /api/health` (public health probe; all other API routes require the admin key)\n- `GET /api/audit`
- `GET /api/ai/providers`
- `POST /api/ai/chat`
- `GET /api/agents`
- `GET /api/agents/runs`
- `POST /api/agents/research`
- `GET /api/markets`
- `GET /api/integrations`
- `GET /api/research/cj/products`
- `GET /api/research/trends`
- `GET /api/research/ebay/sold`
- `GET /api/opportunities`
- `POST /api/discovery/import`
- `GET|POST /api/suppliers`
- `PATCH /api/suppliers/:id/verification`
- `PATCH /api/opportunities/:id/supplier` — links a manually reviewed supplier.
- `PATCH /api/opportunities/:id/status` — manual approval/rejection; `LISTED` cannot be assigned manually.
- `GET|PATCH /api/autopilot`
- `POST /api/autopilot/run`
- `POST /api/opportunities/:id/publish/shopify` — creates a Shopify DRAFT only when enabled and approved.
- `GET /api/orders/shopify` — read-only order listing.
- `POST /api/profit/calculate`

## Configuring the research loop

The autopilot schedule and target-market configuration are stored in the `AppSetting` table. The scheduler is re-created on API startup. Target markets are intentionally empty by default because fees and shipping vary by seller account and region.

Use `PATCH /api/autopilot` with an admin key and a `targetMarkets` array. Each entry must include:
- `country`, `currency`, `marketplace` (`EBAY` only), and `soldMarketplace` (`EBAY_US` or `EBAY_GB`);
- `platformFeePercent`, `paymentFeePercent`, `paymentFixedFee`;
- `shippingEstimate`, `taxAndDutyPercent`;
- `feeSource` (reference URL or description) and `feesReviewedAt` (ISO timestamp).

The current sold-comps connector supports only:
- US / USD / `EBAY_US`
- GB / GBP / `EBAY_GB`

The system does not automatically convert currencies or determine legal tax rates.

## Production readiness checklist

Before production use:
1. Configure a strong `API_ADMIN_KEY` and restrict API network access.
2. Configure PostgreSQL backups, TLS, monitoring, log retention and secret rotation.
3. Run `npm ci`, Prisma generation/migrations, API build and web build in CI.
4. Validate each external provider against real account credentials and documented response payloads.
5. Verify seller-specific fees, shipping, tax, duties and return reserves.
6. Review supplier identity, contracts, stock, shipping promises and return terms independently.
7. Test Shopify draft creation in a development store and verify the exact scopes/API version.
8. Complete a full authentication/tenant-isolation system before offering this as multi-merchant SaaS.
9. Build order webhooks, supplier ordering/payment, fulfillment, tracking, returns/refunds and reconciliation before enabling end-to-end autonomy.

## Verification status for this archive

The source ZIP was structurally readable. A full `npm ci` attempt timed out in the build environment, and TypeScript compilation could not run because dependencies/type definitions were unavailable. Therefore this archive is a **hardening update, not a verified production build**. Do not deploy it as production-ready until the checklist and build checks pass.
