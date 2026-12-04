# TradePilot AI source comparison and hardening notes

This note compares the uploaded source archive with the prior release claims and records changes made in this update.

## What the uploaded source already contained

- 74 ZIP entries including React dashboard, Express API, Prisma/PostgreSQL, AI provider fallback, CJdropshipping, Google Trends, eBay sold comps, supplier records and product research.
- An autonomous research loop and a Shopify connector were already present.
- The Shopify connector could create ACTIVE products, without requiring a linked verified supplier or a manual approval state.
- The Shopify publish and order-read routes were exposed without authentication.
- All API read endpoints were also public.
- Autopilot used hard-coded US/UK marketplace fee percentages and a fixed shipping estimate.
- Missing supplier currency was allowed to pass as if it matched the destination currency.
- The ROI calculation divided profit by supplier cost only, omitting other modeled costs from invested capital.
- Autopilot configuration lived only in process memory and was lost on restart.
- The UI allowed an opportunity to be manually marked LISTED without proof of a live marketplace listing.
- The source had no audit-log model despite earlier wording suggesting audit logging existed.
- The README described an earlier starter scope and contradicted the newer Shopify/autopilot code.

## Adjustments made in this archive

1. Added an API admin-key gate for every API route except the public health probe and CORS preflight. Production startup now fails if `API_ADMIN_KEY` is missing. The dashboard prompts for the key and holds it in session storage.
2. Added an `AuditLog` Prisma model and migration; accepted write requests are logged without recording the secret.
3. Added an `AppSetting` Prisma model and migration; autopilot configuration is saved in PostgreSQL and restored at startup.
4. Removed assumed default US/UK fee schedules and default shipping costs. Target-market fee, payment, shipping, tax/duty and fee-source data must now be explicitly configured.
5. Restricted autopilot to eBay sold-comps markets actually supported by the connector: US/USD and GB/GBP. It no longer treats eBay sold prices as Amazon or Shopify market evidence.
6. Excluded products when supplier currency is absent or differs from target-market currency.
7. Require successful demand-trend and sold-comps connectors, with at least three usable sold-price rows, before a market comparison is used.
8. Disabled automatic opportunity approval. Research creates RESEARCHING or REJECTED records; a human must link a manually reviewed supplier and approve the opportunity.
9. Shopify creation is disabled by default, requires explicit enablement, manual approval and a linked manually reviewed supplier, and creates a DRAFT product instead of an ACTIVE product.
10. Manual API status changes cannot claim an item is LISTED. A Shopify draft does not set the opportunity to LISTED.
11. Added a dashboard control to link an internally reviewed supplier to an opportunity.
12. Corrected ROI to use total modeled costs as the invested-cost denominator.
13. Added Prisma production migration command and corrected the README to describe the actual implemented and missing scope.

## Still not implemented

- Full user authentication, password recovery, merchant accounts, role-based permissions and tenant isolation.
- Supplier API ordering, payments, inventory reservations, fulfillment, shipment tracking, returns, refunds and reconciliation.
- Amazon, eBay, Walmart and WooCommerce listing/order APIs.
- Shopify webhooks, live listing publication, order lifecycle processing and fulfillment.
- Automatic FX rates and currency normalization.
- Verified tax, customs, marketplace-fee and shipping-rate feeds for each country and seller account.
- Independent supplier identity/quality verification.
- Production CI, full dependency install, database migration execution, frontend/API build and end-to-end tests.

## Verification limitation

The archive passed ZIP integrity validation and all 24 TypeScript/TSX files passed a syntax-transpilation check. `npm ci` timed out in this environment; the dependency tree was incomplete, so semantic TypeScript compilation, Prisma validation, production builds and live provider tests could not be completed. This update is therefore a source hardening pass, not a production certification.
