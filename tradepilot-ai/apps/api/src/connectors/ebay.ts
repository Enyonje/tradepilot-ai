import { env } from "../config/env.js";
import { prisma } from "../db/client.js";
import { getIntegrationValue } from "../services/secrets.js";

const API = env.ebaySandbox ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
const OAUTH = `${API}/identity/v1/oauth2/token`;
const SCOPES = [
  "https://api.ebay.com/oauth/api_scope",
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/sell.account"
];

type EbayConfig = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  merchantLocationKey: string;
  categoryId: string;
  paymentPolicyId: string;
  fulfillmentPolicyId: string;
  returnPolicyId: string;
  marketplaceId: string;
};

const REQUIRED_KEYS: Array<[keyof EbayConfig, string]> = [
  ["clientId", "EBAY_CLIENT_ID"],
  ["clientSecret", "EBAY_CLIENT_SECRET"],
  ["refreshToken", "EBAY_REFRESH_TOKEN"],
  ["merchantLocationKey", "EBAY_MERCHANT_LOCATION_KEY"],
  ["categoryId", "EBAY_CATEGORY_ID"],
  ["paymentPolicyId", "EBAY_PAYMENT_POLICY_ID"],
  ["fulfillmentPolicyId", "EBAY_FULFILLMENT_POLICY_ID"],
  ["returnPolicyId", "EBAY_RETURN_POLICY_ID"]
];

let cached: { token: string; expiresAt: number } | undefined;

async function config(): Promise<EbayConfig> {
  const values: EbayConfig = {
    clientId: await getIntegrationValue("EBAY_CLIENT_ID", env.ebayClientId),
    clientSecret: await getIntegrationValue("EBAY_CLIENT_SECRET", env.ebayClientSecret),
    // OAuth callback persists this token under the lowercase key. Read that exact key first.
    refreshToken: await getIntegrationValue("ebay_refresh_token", await getIntegrationValue("EBAY_REFRESH_TOKEN", env.ebayRefreshToken)),
    merchantLocationKey: await getIntegrationValue("EBAY_MERCHANT_LOCATION_KEY", env.ebayMerchantLocationKey),
    categoryId: await getIntegrationValue("EBAY_CATEGORY_ID", env.ebayCategoryId),
    paymentPolicyId: await getIntegrationValue("EBAY_PAYMENT_POLICY_ID", env.ebayPaymentPolicyId),
    fulfillmentPolicyId: await getIntegrationValue("EBAY_FULFILLMENT_POLICY_ID", env.ebayFulfillmentPolicyId),
    returnPolicyId: await getIntegrationValue("EBAY_RETURN_POLICY_ID", env.ebayReturnPolicyId),
    marketplaceId: await getIntegrationValue("EBAY_MARKETPLACE_ID", env.ebayMarketplaceId)
  };
  const missing = REQUIRED_KEYS.filter(([key]) => !values[key]).map(([, label]) => label);
  if (missing.length) throw new Error(`eBay publishing is not fully configured. Missing: ${missing.join(", ")}`);
  return values;
}

async function accessToken(): Promise<string> {
  const cfg = await config();
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const auth = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: cfg.refreshToken,
    scope: SCOPES.join(" ")
  });
  const response = await fetch(OAUTH, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(env.connectorTimeoutMs)
  });
  const data = await response.json().catch(() => ({})) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `eBay OAuth failed (${response.status}); verify environment, refresh token and scopes.`);
  }
  cached = { token: data.access_token, expiresAt: Date.now() + Number(data.expires_in || 7200) * 1000 };
  return cached.token;
}

async function ebay<T = Record<string, unknown>>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await accessToken();
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (!headers.has("Content-Language")) headers.set("Content-Language", "en-US");
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers,
    signal: init.signal || AbortSignal.timeout(env.connectorTimeoutMs)
  });
  const raw = await response.text();
  let data: any = {};
  if (raw) {
    try { data = JSON.parse(raw); } catch { data = { message: raw }; }
  }
  if (!response.ok) {
    const detail = Array.isArray(data?.errors)
      ? data.errors.map((e: any) => e.longMessage || e.message).filter(Boolean).join("; ")
      : "";
    throw new Error(detail || data?.message || `eBay API request failed (${response.status})`);
  }
  return data as T;
}

export async function ebayConnectorStatus() {
  const values: EbayConfig = {
    clientId: await getIntegrationValue("EBAY_CLIENT_ID", env.ebayClientId),
    clientSecret: await getIntegrationValue("EBAY_CLIENT_SECRET", env.ebayClientSecret),
    refreshToken: await getIntegrationValue("ebay_refresh_token", await getIntegrationValue("EBAY_REFRESH_TOKEN", env.ebayRefreshToken)),
    merchantLocationKey: await getIntegrationValue("EBAY_MERCHANT_LOCATION_KEY", env.ebayMerchantLocationKey),
    categoryId: await getIntegrationValue("EBAY_CATEGORY_ID", env.ebayCategoryId),
    paymentPolicyId: await getIntegrationValue("EBAY_PAYMENT_POLICY_ID", env.ebayPaymentPolicyId),
    fulfillmentPolicyId: await getIntegrationValue("EBAY_FULFILLMENT_POLICY_ID", env.ebayFulfillmentPolicyId),
    returnPolicyId: await getIntegrationValue("EBAY_RETURN_POLICY_ID", env.ebayReturnPolicyId),
    marketplaceId: await getIntegrationValue("EBAY_MARKETPLACE_ID", env.ebayMarketplaceId)
  };
  const missing = REQUIRED_KEYS.filter(([key]) => !values[key]).map(([, label]) => label);
  const connected = Boolean(values.refreshToken);
  return {
    configured: Boolean(values.clientId && values.clientSecret && connected),
    connected,
    listingReady: missing.length === 0,
    environment: env.ebaySandbox ? "sandbox" : "production",
    marketplaceId: values.marketplaceId,
    missing
  };
}

export async function publishOpportunityToEbay(id: string) {
  const cfg = await config();
  const opportunity = await prisma.productOpportunity.findUnique({ where: { id }, include: { supplier: true } });
  if (!opportunity) throw new Error("Opportunity not found.");
  if (opportunity.status !== "APPROVED") throw new Error("Approve and review this opportunity before publishing.");
  if (!opportunity.imageUrl || !/^https:\/\//i.test(opportunity.imageUrl)) throw new Error("A publicly accessible HTTPS product image is required for eBay.");
  if (!opportunity.title.trim() || opportunity.title.length > 80) throw new Error("eBay listing title must be between 1 and 80 characters.");
  if (opportunity.currency !== "USD" && cfg.marketplaceId === "EBAY_US") throw new Error("This configured eBay US marketplace requires USD pricing.");

  const sku = `TP-${opportunity.id.replace(/[^a-zA-Z0-9]/g, "").slice(-32)}`.toUpperCase();
  const description = `<h2>${escapeHtml(opportunity.title)}</h2><p>${escapeHtml(opportunity.title)}.</p>`;
  await ebay(`/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`, {
    method: "PUT",
    body: JSON.stringify({
      availability: { shipToLocationAvailability: { quantity: env.ebayQuantity } },
      condition: "NEW",
      product: { title: opportunity.title, description, imageUrls: [opportunity.imageUrl] }
    })
  });

  const offer = await ebay<{ offerId?: string }>("/sell/inventory/v1/offer", {
    method: "POST",
    body: JSON.stringify({
      sku,
      marketplaceId: cfg.marketplaceId,
      format: "FIXED_PRICE",
      availableQuantity: env.ebayQuantity,
      categoryId: cfg.categoryId,
      merchantLocationKey: cfg.merchantLocationKey,
      listingDescription: description,
      listingDuration: "GTC",
      pricingSummary: { price: { value: Number(opportunity.estimatedSalePrice).toFixed(2), currency: opportunity.currency } },
      listingPolicies: {
        paymentPolicyId: cfg.paymentPolicyId,
        fulfillmentPolicyId: cfg.fulfillmentPolicyId,
        returnPolicyId: cfg.returnPolicyId
      }
    })
  });
  if (!offer.offerId) throw new Error("eBay did not return an offerId; listing has not been published.");

  const published = await ebay<{ listingId?: string }>(`/sell/inventory/v1/offer/${encodeURIComponent(offer.offerId)}/publish`, { method: "POST" });
  await prisma.productOpportunity.update({
    where: { id },
    data: {
      status: "LISTED",
      evidence: {
        ...(opportunity.evidence && typeof opportunity.evidence === "object" && !Array.isArray(opportunity.evidence) ? opportunity.evidence as Record<string, unknown> : {}),
        ebay: { sku, offerId: offer.offerId, listingId: published.listingId || null, marketplaceId: cfg.marketplaceId, publishedAt: new Date().toISOString() }
      }
    }
  });
  return { success: true, sku, offerId: offer.offerId, listingId: published.listingId || null, marketplaceId: cfg.marketplaceId };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] || char);
}
