import { env } from "../config/env.js";
import { connectorFetch } from "./http.js";

const CJ_BASE = "https://developers.cjdropshipping.com/api2.0/v1";

type CjEnvelope<T> = { code?: number; result?: boolean; success?: boolean; message?: string; data: T };
type CjToken = { accessToken: string; refreshToken: string; accessTokenExpiryDate?: string };
let tokenCache: { value: string; expiresAt: number } | undefined;

// CJ rate-limits API calls, so every request goes through one small queue.
const MIN_GAP_MS = 1100;
let lastCallAt = 0;
let queue: Promise<unknown> = Promise.resolve();

function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastCallAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCallAt = Date.now();
    return fn();
  });
  queue = run.catch(() => undefined);
  return run;
}

function directAccessToken(): string | undefined {
  // Legacy token support is intentionally secondary. If an API key is configured,
  // always mint a fresh token from it instead of silently using a stale env token.
  const fromEnv = (env as Record<string, unknown>).cjAccessToken;
  if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv.trim();
  const fromProcess = process.env.CJ_ACCESS_TOKEN;
  if (typeof fromProcess === "string" && fromProcess.trim()) return fromProcess.trim();
  return undefined;
}

async function authenticateWithApiKey(): Promise<string> {
  const result = await throttled(() =>
    connectorFetch<CjEnvelope<CjToken>>(`${CJ_BASE}/authentication/getAccessToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: env.cjApiKey })
    })
  );
  if (result.result === false || result.success === false || !result.data?.accessToken) {
    throw new Error(result.message || "CJ API-key authentication failed. Check the CJ_API_KEY configured on the TradePilot API server.");
  }
  const expiry = result.data.accessTokenExpiryDate
    ? Date.parse(result.data.accessTokenExpiryDate)
    : Date.now() + 6 * 60 * 60 * 1000;
  tokenCache = {
    value: result.data.accessToken,
    expiresAt: Number.isFinite(expiry) ? expiry : Date.now() + 6 * 60 * 60 * 1000
  };
  return tokenCache.value;
}

async function accessToken(forceRefresh = false): Promise<string> {
  // The API key must win over CJ_ACCESS_TOKEN. A stale legacy token was masking
  // the valid API key and caused CJ to reject every product-search request.
  if (env.cjApiKey) {
    if (!forceRefresh && tokenCache && tokenCache.expiresAt > Date.now() + 60_000) return tokenCache.value;
    return authenticateWithApiKey();
  }

  const direct = directAccessToken();
  if (direct) return direct;
  throw new Error("CJdropshipping is not configured. Add CJ_API_KEY to the TradePilot API server environment, then restart/redeploy the API.");
}

async function cjRequest<T = any>(
  method: "GET" | "POST",
  path: string,
  opts: { query?: Record<string, string | number | undefined>; body?: unknown } = {}
): Promise<CjEnvelope<T>> {
  const token = await accessToken();
  const url = new URL(`${CJ_BASE}/${path}`);
  for (const [key, value] of Object.entries(opts.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const headers: Record<string, string> = { "CJ-Access-Token": token };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  let result = await throttled(() =>
    connectorFetch<CjEnvelope<T>>(url.toString(), {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    })
  );
  if ((result.result === false || result.success === false) && env.cjApiKey && /invalid api key|invalid.*access token|access token.*invalid|token.*expired/i.test(result.message || "")) {
    tokenCache = undefined;
    headers["CJ-Access-Token"] = await accessToken(true);
    result = await throttled(() =>
      connectorFetch<CjEnvelope<T>>(url.toString(), {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
      })
    );
  }
  if (result.result === false || result.success === false) throw new Error(result.message || `CJ request failed: ${path}`);
  return result;
}

function num(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(/[^0-9.]/g, "")) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function toRows(data: unknown): Record<string, any>[] {
  if (Array.isArray(data)) return data.filter((x): x is Record<string, any> => !!x && typeof x === "object");
  if (data && typeof data === "object") {
    const obj = data as Record<string, any>;
    for (const key of ["list", "data", "variants", "items"]) {
      if (Array.isArray(obj[key])) return toRows(obj[key]);
    }
    return [obj];
  }
  return [];
}

export async function searchCjProducts(input: { keyword: string; page?: number; size?: number }) {
  const result = await cjRequest<any>("GET", "product/listV2", {
    query: { page: input.page ?? 1, size: input.size ?? 20, keyWord: input.keyword }
  });
  return { provider: "cjdropshipping", data: result.data, requestMessage: result.message };
}

// ---------------------------------------------------------------------------------------------
// Variants, freight and ordering. Field names follow CJ API v2 docs; verify against a real
// account (CJ has no public sandbox) by placing one small order by hand before enabling autopilot.
// ---------------------------------------------------------------------------------------------

export interface CjVariant {
  vid: string;
  sku?: string;
  name?: string;
  priceUsd: number;
}

function normalizeVariant(row: Record<string, any>): CjVariant | null {
  const vid = String(row.vid || "").trim();
  const priceUsd = num(row.variantSellPrice ?? row.sellPrice ?? row.price);
  if (!vid || priceUsd === undefined || priceUsd <= 0) return null;
  return {
    vid,
    sku: typeof row.variantSku === "string" ? row.variantSku : undefined,
    name: typeof (row.variantNameEn ?? row.variantName) === "string" ? String(row.variantNameEn ?? row.variantName) : undefined,
    priceUsd
  };
}

export async function getCjVariants(pid: string): Promise<CjVariant[]> {
  const result = await cjRequest<any>("GET", "product/variant/query", { query: { pid } });
  return toRows(result.data).map(normalizeVariant).filter((v): v is CjVariant => v !== null);
}

export async function getCjVariantByVid(vid: string): Promise<CjVariant | null> {
  const result = await cjRequest<any>("GET", "product/variant/queryByVid", { query: { vid } });
  const row = toRows(result.data)[0];
  return row ? normalizeVariant({ vid, ...row }) : null;
}

export function cheapestVariant(variants: CjVariant[]): CjVariant | undefined {
  return [...variants].sort((a, b) => a.priceUsd - b.priceUsd)[0];
}

export interface CjFreightOption {
  name: string;
  priceUsd: number;
  ageing?: string;
}

export async function getCjFreightOptions(input: {
  startCountryCode: string;
  endCountryCode: string;
  zip?: string;
  products: Array<{ vid: string; quantity: number }>;
}): Promise<CjFreightOption[]> {
  const result = await cjRequest<any>("POST", "logistic/freightCalculate", { body: input });
  return toRows(result.data)
    .map((row): CjFreightOption | null => {
      const name = typeof row.logisticName === "string" ? row.logisticName : "";
      const priceUsd = num(row.logisticPrice ?? row.price);
      if (!name || priceUsd === undefined) return null;
      return { name, priceUsd, ageing: typeof row.logisticAging === "string" ? row.logisticAging : undefined };
    })
    .filter((x): x is CjFreightOption => x !== null);
}

export function cheapestFreight(options: CjFreightOption[]): CjFreightOption | undefined {
  return [...options].sort((a, b) => a.priceUsd - b.priceUsd)[0];
}

export interface CjOrderInput {
  orderNumber: string;
  shipping: {
    customerName: string;
    phone: string;
    email?: string;
    countryCode: string;
    country: string;
    province: string;
    city: string;
    address: string;
    address2?: string;
    zip: string;
  };
  logisticName: string;
  fromCountryCode: string;
  products: Array<{ vid: string; quantity: number }>;
}

/** Creates a CJ order. With CJ_PAY_TYPE=2 CJ pays it from your CJ balance, which is the hard spend cap. */
export async function createCjOrder(input: CjOrderInput): Promise<{ orderId: string; raw: unknown }> {
  const result = await cjRequest<any>("POST", "shopping/order/createOrderV2", {
    body: {
      orderNumber: input.orderNumber,
      shippingCountryCode: input.shipping.countryCode,
      shippingCountry: input.shipping.country,
      shippingProvince: input.shipping.province,
      shippingCity: input.shipping.city,
      shippingAddress: input.shipping.address,
      shippingAddress2: input.shipping.address2 || undefined,
      shippingZip: input.shipping.zip,
      shippingCustomerName: input.shipping.customerName,
      shippingPhone: input.shipping.phone,
      email: input.shipping.email || undefined,
      logisticName: input.logisticName,
      fromCountryCode: input.fromCountryCode,
      products: input.products,
      payType: env.cjPayType,
      remark: `TradePilot ${input.orderNumber}`
    }
  });
  const data = result.data;
  const orderId = typeof data === "string" ? data : String(data?.orderId ?? data?.id ?? "");
  if (!orderId) throw new Error("CJ createOrder returned no order id");
  return { orderId, raw: data };
}

export interface CjOrderDetail {
  status: string;
  trackingNumber?: string;
  logisticName?: string;
  raw: unknown;
}

export async function getCjOrderDetail(orderId: string): Promise<CjOrderDetail> {
  const result = await cjRequest<any>("GET", "shopping/order/getOrderDetail", { query: { orderId } });
  const data = (toRows(result.data)[0] ?? {}) as Record<string, any>;
  const tracking = data.trackNumber ?? data.trackingNumber;
  return {
    status: String(data.orderStatus ?? data.status ?? "").toUpperCase(),
    trackingNumber: typeof tracking === "string" && tracking.trim() ? tracking.trim() : undefined,
    logisticName: typeof data.logisticName === "string" ? data.logisticName : undefined,
    raw: data
  };
}