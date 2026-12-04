# TradePilot autonomous commerce implementation

## Included in this change

- CJ API key can be entered in Settings and is encrypted at rest in `IntegrationSecret` using AES-256-GCM.
- A stored CJ API key takes priority over legacy `CJ_ACCESS_TOKEN`, so a stale token cannot shadow the new key. CJ access-token cache is keyed to the API key fingerprint.
- eBay Sell Inventory API connector supports seller refresh-token authentication, inventory item creation, fixed-price offers and publication.
- eBay API credentials and seller policy/location settings can be entered in Settings and are encrypted at rest.
- Autopilot can publish approved eBay opportunities when the eBay listing connection is complete; WooCommerce publishing remains available as a fallback.
- Integration credential writes remain behind the existing `API_ADMIN_TOKEN` write protection when that token is configured.

## Required deployment steps

1. Set `APP_ENCRYPTION_KEY` to a long, random secret (at least 24 characters). Keep it stable; changing it makes previously stored credentials unreadable.
2. Deploy the API and run `npx prisma migrate deploy` from `apps/api` (or the repository's `npm run db:deploy`).
3. Open TradePilot Settings and enter CJ and eBay credentials. The eBay refresh token must include the Sell Inventory and Sell Account scopes.
4. Complete the eBay seller account's business policies and inventory location. The current connector accepts their IDs as settings; it does not yet create those policies automatically.
5. Verify one listing manually in the eBay seller account before enabling production Autopilot.

## Important scope boundary

This change is not yet a fully human-free multi-user dropshipping business. The supplied application has no user/account authentication or workspace ownership model, so the encrypted integration credentials are installation-wide, not isolated per customer. eBay listing publication is connected, but the existing automated order polling and CJ fulfillment worker currently handles WooCommerce orders only. eBay order ingestion, eBay fulfillment/tracking updates, refunds/returns handling, and automatic eBay policy creation still need implementation before claiming end-to-end autonomous eBay dropshipping. Autopilot also requires a valid market research data source and AI provider configuration for its full discovery loop.

Do not enable unrestricted spending. Keep CJ balance/payment limits, per-order caps and daily caps in place, and test with a low-value order first.
