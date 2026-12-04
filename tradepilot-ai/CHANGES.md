# TradePilot eBay OAuth changes

This patch implements the first eBay seller connection milestone:
- Settings page displays eBay connection state and a Connect/Disconnect action.
- OAuth authorization-code flow using the app's RuName.
- CSRF state persisted once and expired after 10 minutes.
- Seller refresh/access tokens encrypted at rest with AES-256-GCM.
- Access-token refresh using the stored seller refresh token.
- Production and Sandbox OAuth endpoints selected by EBAY_SANDBOX.

Not included yet: eBay business-policy discovery/creation, inventory-location creation, product listing publication, eBay order polling, CJ order placement from eBay orders, or tracking synchronization. Those require subsequent connector/workflow work and should not be represented as completed by this patch.

The project currently has no user authentication/workspace ownership model, so this integration is installation-wide. Do not expose it as a multi-customer SaaS credential store until per-user isolation is implemented.

Apply the migration and follow docs/EBAY_OAUTH_LOCAL_SETUP.md.
