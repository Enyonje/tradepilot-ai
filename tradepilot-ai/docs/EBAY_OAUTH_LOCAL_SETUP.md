# TradePilot eBay OAuth setup (local build)

This change adds the seller OAuth connection flow. It does not yet implement eBay order ingestion, listing publication, policy creation, or CJ fulfillment for eBay orders.

## 1. Configure local API environment

Add these values to the API environment file loaded by `apps/api`:

```env
EBAY_CLIENT_ID=your_production_app_id
EBAY_CLIENT_SECRET=your_production_cert_id
EBAY_RUNAME=the_production_oauth_ruName_from_ebay
EBAY_SANDBOX=false
APP_ENCRYPTION_KEY=use_a_long_random_secret_at_least_24_characters
WEB_ORIGIN=http://localhost:5173
```

Use the Sandbox App ID, Cert ID, and Sandbox RuName together with `EBAY_SANDBOX=true` for testing. Production credentials and Sandbox RuNames cannot be mixed. The Dev ID is not used by this OAuth REST flow.

Keep `APP_ENCRYPTION_KEY` stable. Changing it makes already stored eBay credentials unreadable. Never commit `.env`.

## 2. Configure eBay's RuName

In eBay Developer Portal, open Application Keys, select the correct keyset, then open User Tokens / Get a Token from eBay via Your Application. Create an OAuth-enabled RuName. Set:

- Display title: TradePilot
- Privacy Policy URL: your publicly accessible TradePilot privacy policy
- Auth Accepted URL: `https://YOUR_PUBLIC_API_HOST/api/integrations/ebay/callback`
- Auth Declined URL: `https://YOUR_PUBLIC_API_HOST/api/integrations/ebay/callback`

The Auth Accepted URL must be public HTTPS. eBay does not accept a plain localhost callback. For local testing, expose the local API port (default 4000) through a temporary HTTPS tunnel and use that tunnel URL in the accepted/declined URL fields. Set the returned RuName (not the callback URL) as `EBAY_RUNAME`.

For a local API exposed through a tunnel, for example `https://YOUR-TUNNEL.example`, the callback becomes `https://YOUR-TUNNEL.example/api/integrations/ebay/callback`. Ensure the tunnel forwards to local port 4000 and remains running during authorization.

## 3. Apply the database migration

From the repository root:

```bash
npm run db:generate
npm run db:migrate -w @tradepilot/api
```

The migration adds encrypted integration-secret storage. If using a shared or production database later, deploy the checked-in migration with `npm run db:deploy` instead of creating a new migration.

## 4. Connect the seller

Start the app, open Settings, and click **Connect eBay seller**. Sign in to the eBay seller account and grant the requested permissions. TradePilot exchanges the authorization code, encrypts the refresh token in the database, and refreshes access tokens automatically.

The seller account must already be registered and eligible to sell. eBay may require account verification, payout details, and seller business setup outside the API.

## 5. Security and current scope

- Refresh/access tokens and OAuth state are encrypted with AES-256-GCM before database storage.
- OAuth state is single-use and expires after 10 minutes.
- Credentials are installation-wide because this project currently has no authenticated user/workspace ownership model. Do not expose this API publicly or onboard multiple unrelated users until per-user credential isolation and authentication are implemented.
- The eBay callback uses the configured `WEB_ORIGIN` for its final redirect.
- This connection alone does not mean listings or orders are automated yet.

Official eBay OAuth guide: https://developer.ebay.com/develop/guides/sell/authorization
