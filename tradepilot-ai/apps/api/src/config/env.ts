import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

for (const candidate of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(__dirname, "../../.env"),
  path.resolve(__dirname, "../../../../.env")
]) {
  if (fs.existsSync(candidate)) {
    dotenv.config({ path: candidate, override: false });
  }
}

function parseBool(value: string | undefined, defaultValue = false): boolean {
  if (value === undefined) return defaultValue;
  const normalized = value.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
}

function parseFloatOr(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseOptionalPositiveFloat(value: string | undefined): number | undefined {
  const parsed = Number(value);
  return value && Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseList(value: string | undefined): string[] {
  return (value || "").split(",").map((x) => x.trim()).filter(Boolean);
}

const storeCurrency = (process.env.STORE_CURRENCY || "USD").trim().toUpperCase();

const databaseUrl = (process.env.DATABASE_URL || "").trim();
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required in .env");
}

export const env = {
  // Core server & database
  port: parsePositiveInt(process.env.PORT, 4000),
  webOrigin: (process.env.WEB_ORIGIN || "http://localhost:5173").trim(),
  databaseUrl,

  // AI Gateway & failover order
  providerOrder: (process.env.AI_PROVIDER_ORDER || "openai,gemini,groq")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean),
  timeoutMs: parsePositiveInt(process.env.AI_REQUEST_TIMEOUT_MS, 25000),
  openaiKey: (process.env.OPENAI_API_KEY || "").trim(),
  openaiModel: (process.env.OPENAI_MODEL || "gpt-4.1-mini").trim(),
  geminiKey: (process.env.GEMINI_API_KEY || "").trim(),
  geminiModel: (process.env.GEMINI_MODEL || "gemini-2.5-flash").trim(),
  groqKey: (process.env.GROQ_API_KEY || "").trim(),
  groqModel: (process.env.GROQ_MODEL || "llama-3.3-70b-versatile").trim(),

  // Sourcing & market intelligence connectors
  cjAccessToken: (process.env.CJ_ACCESS_TOKEN || "").trim(),
  cjEmail: (process.env.CJ_EMAIL || "").trim(),
  cjApiKey: (process.env.CJ_API_KEY || "").trim(),
  serpApiKey: (process.env.SERPAPI_API_KEY || "").trim(),
  trawlApiKey: (process.env.TRAWL_API_KEY || "").trim(),
  trawlApiBase: (process.env.TRAWL_API_BASE || "https://api.trawl.dev").trim(),
  connectorTimeoutMs: parsePositiveInt(process.env.COMMERCE_CONNECTOR_TIMEOUT_MS, 15000),

  // Additional suppliers (Printful, Printify, AliExpress / DSers, AutoDS, Spocket, Zendrop)
  printfulApiKey: (process.env.PRINTFUL_API_KEY || "").trim(),
  printifyApiToken: (process.env.PRINTIFY_API_TOKEN || "").trim(),
  printifyShopId: (process.env.PRINTIFY_SHOP_ID || "").trim(),
  aliexpressAppKey: (process.env.ALIEXPRESS_APP_KEY || "").trim(),
  aliexpressAppSecret: (process.env.ALIEXPRESS_APP_SECRET || "").trim(),
  aliexpressAccessToken: (process.env.ALIEXPRESS_ACCESS_TOKEN || "").trim(),
  autodsApiKey: (process.env.AUTODS_API_KEY || "").trim(),
  spocketApiKey: (process.env.SPOCKET_API_KEY || "").trim(),
  zendropApiKey: (process.env.ZENDROP_API_KEY || "").trim(),

  // Autonomous sourcing & marketplace publishing
  autopilotEnabled: parseBool(process.env.AUTOPILOT_ENABLED, false),
  autopilotIntervalMinutes: parsePositiveInt(process.env.AUTOPILOT_INTERVAL_MINUTES, 360),
  autoPublishEnabled: parseBool(process.env.AUTO_PUBLISH_ENABLED, false),
  autoPublishMaxPerDay: parsePositiveInt(process.env.AUTO_PUBLISH_MAX_PER_DAY, 5),
  autopilotSeedKeywords: parseList(process.env.AUTOPILOT_SEED_KEYWORDS),

  // Store currency. CJ catalogue prices are treated as USD. A non-USD store needs an explicit rate.
  storeCurrency,
  usdToStoreRate: storeCurrency === "USD" ? 1 : parseOptionalPositiveFloat(process.env.USD_TO_STORE_RATE),
  wooPaymentFeePercent: parseFloatOr(process.env.WOO_PAYMENT_FEE_PERCENT, 2.9),
  wooPaymentFixedFee: parseFloatOr(process.env.WOO_PAYMENT_FIXED_FEE, 0.3),

  // Automatic fulfillment guardrails (all amounts in USD)
  autoFulfillEnabled: parseBool(process.env.AUTO_FULFILL_ENABLED, false),
  fulfillIntervalMinutes: parsePositiveInt(process.env.FULFILL_INTERVAL_MINUTES, 10),
  fulfillMaxOrderCostUsd: parseFloatOr(process.env.FULFILL_MAX_ORDER_COST_USD, 50),
  fulfillDailySpendCapUsd: parseFloatOr(process.env.FULFILL_DAILY_SPEND_CAP_USD, 100),
  fulfillMinNetProfitUsd: parseFloatOr(process.env.FULFILL_MIN_NET_PROFIT_USD, 1),
  fulfillReturnsReservePercent: parseFloatOr(process.env.FULFILL_RETURNS_RESERVE_PERCENT, 3),
  fulfillBlockedPaymentMethods: parseList(process.env.FULFILL_BLOCKED_PAYMENT_METHODS || "cod").map((x) => x.toLowerCase()),
  cjStartCountryCode: (process.env.CJ_START_COUNTRY_CODE || "CN").trim().toUpperCase(),
  cjPayType: parsePositiveInt(process.env.CJ_PAY_TYPE, 2),

  // Optional bearer token required on every non-GET API call (recommended once autopilot can spend money)
  apiAdminToken: (process.env.API_ADMIN_TOKEN || "").trim(),

  // Storefronts & marketplaces (Shopify, eBay, WooCommerce, Amazon SP-API, Walmart)
  shopifyStoreDomain: (process.env.SHOPIFY_STORE_DOMAIN || "").trim(),
  shopifyAdminToken: (process.env.SHOPIFY_ADMIN_TOKEN || "").trim(),
  shopifyApiVersion: (process.env.SHOPIFY_API_VERSION || "2026-10").trim(),
  shopifyDraftCreationEnabled: parseBool(process.env.SHOPIFY_DRAFT_CREATION_ENABLED, false),

  ebayClientId: (process.env.EBAY_CLIENT_ID || "").trim(),
  ebayClientSecret: (process.env.EBAY_CLIENT_SECRET || "").trim(),
  ebayUserToken: (process.env.EBAY_USER_TOKEN || "").trim(),
  ebayRefreshToken: (process.env.EBAY_REFRESH_TOKEN || "").trim(),
  ebayMerchantLocationKey: (process.env.EBAY_MERCHANT_LOCATION_KEY || "").trim(),
  ebayCategoryId: (process.env.EBAY_CATEGORY_ID || "").trim(),
  ebayPaymentPolicyId: (process.env.EBAY_PAYMENT_POLICY_ID || "").trim(),
  ebayFulfillmentPolicyId: (process.env.EBAY_FULFILLMENT_POLICY_ID || "").trim(),
  ebayReturnPolicyId: (process.env.EBAY_RETURN_POLICY_ID || "").trim(),
  ebayMarketplaceId: (process.env.EBAY_MARKETPLACE_ID || "EBAY_US").trim().toUpperCase(),
  ebayQuantity: parsePositiveInt(process.env.EBAY_LISTING_QUANTITY, 1),
  ebaySandbox: parseBool(process.env.EBAY_SANDBOX, false),
  ebayRuName: (process.env.EBAY_RUNAME || "").trim(),
  appEncryptionKey: (process.env.APP_ENCRYPTION_KEY || "").trim(),

  wooCommerceUrl: (process.env.WOOCOMMERCE_URL || "").trim(),
  wooCommerceConsumerKey: (process.env.WOOCOMMERCE_CONSUMER_KEY || "").trim(),
  wooCommerceConsumerSecret: (process.env.WOOCOMMERCE_CONSUMER_SECRET || "").trim(),

  amazonClientId: (process.env.AMAZON_SP_CLIENT_ID || "").trim(),
  amazonClientSecret: (process.env.AMAZON_SP_CLIENT_SECRET || "").trim(),
  amazonRefreshToken: (process.env.AMAZON_SP_REFRESH_TOKEN || "").trim(),
  amazonMarketplaceId: (process.env.AMAZON_MARKETPLACE_ID || "").trim(),

  walmartClientId: (process.env.WALMART_CLIENT_ID || "").trim(),
  walmartClientSecret: (process.env.WALMART_CLIENT_SECRET || "").trim()
};