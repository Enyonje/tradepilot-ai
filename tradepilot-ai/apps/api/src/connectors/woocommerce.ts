import { OpportunityStatus } from "@prisma/client";
import { prisma } from "../db/client.js";
import { env } from "../config/env.js";
import { calculateProfit } from "../services/profit.js";
import { usdToCurrency } from "../services/fx.js";
import { cheapestVariant, getCjVariants } from "./cj.js";

export function wooConfigured(): boolean {
  return Boolean(env.wooCommerceUrl && env.wooCommerceConsumerKey && env.wooCommerceConsumerSecret);
}

function assertWooConfig() {
  if (!wooConfigured()) {
    throw new Error("WOOCOMMERCE_URL, WOOCOMMERCE_CONSUMER_KEY and WOOCOMMERCE_CONSUMER_SECRET must be configured on the server.");
  }
  if (!/^https:\/\//i.test(env.wooCommerceUrl)) {
    throw new Error("WOOCOMMERCE_URL must start with https:// (WooCommerce REST keys are only safe over HTTPS).");
  }
}

async function wooRequest<T>(
  method: "GET" | "POST" | "PUT",
  path: string,
  opts: { query?: Record<string, string | number | undefined>; body?: unknown } = {}
): Promise<T> {
  assertWooConfig();
  const url = new URL(`${env.wooCommerceUrl.replace(/\/+$/, "")}/wp-json/wc/v3/${path}`);
  for (const [key, value] of Object.entries(opts.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const auth = Buffer.from(`${env.wooCommerceConsumerKey}:${env.wooCommerceConsumerSecret}`).toString("base64");
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Basic ${auth}`,
      Accept: "application/json",
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {})
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(env.connectorTimeoutMs || 15000)
  });
  const raw = await response.text();
  let data: any;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { message: raw.slice(0, 300) };
  }
  if (!response.ok) {
    throw new Error(`WooCommerce ${method} ${path} failed (${response.status}): ${data?.message || response.statusText}`);
  }
  return data as T;
}

// ---------------------------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------------------------

export interface WooAddress {
  first_name?: string;
  last_name?: string;
  address_1?: string;
  address_2?: string;
  city?: string;
  state?: string;
  postcode?: string;
  country?: string;
  email?: string;
  phone?: string;
}

export interface WooOrder {
  id: number;
  status: string;
  currency: string;
  total: string;
  total_tax: string;
  date_paid: string | null;
  payment_method: string;
  billing: WooAddress;
  shipping: WooAddress;
  line_items: Array<{ id: number; product_id: number; name: string; sku: string; quantity: number }>;
  refunds?: Array<{ id: number; total: string }>;
  meta_data?: Array<{ key: string; value: unknown }>;
}

export function wooListOrders(input: { status?: string; perPage?: number; page?: number } = {}): Promise<WooOrder[]> {
  return wooRequest<WooOrder[]>("GET", "orders", {
    query: {
      status: input.status,
      per_page: Math.min(Math.max(input.perPage ?? 25, 1), 100),
      page: input.page ?? 1,
      orderby: "date",
      order: "asc"
    }
  });
}

export function wooUpdateOrder(id: number, body: Record<string, unknown>): Promise<WooOrder> {
  return wooRequest<WooOrder>("PUT", `orders/${id}`, { body });
}

export function wooAddOrderNote(id: number, note: string, customerNote = false) {
  return wooRequest("POST", `orders/${id}/notes`, { body: { note, customer_note: customerNote } });
}

// ---------------------------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------------------------

interface ListingDraft {
  title?: string;
  description?: string;
  bullets: string[];
  flags: string[];
}

function parseListingDraft(raw: unknown): ListingDraft | null {
  if (!raw) return null;
  let obj: any = raw;
  if (typeof raw === "string") {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try {
      obj = JSON.parse(cleaned);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : []);
  return {
    title: typeof obj.optimizedTitle === "string" && obj.optimizedTitle.trim() ? obj.optimizedTitle.trim().slice(0, 150) : undefined,
    description: typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : undefined,
    bullets: strings(obj.bulletPoints),
    flags: strings(obj.complianceFlags)
  };
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};
}

export const CJ_SKU_PREFIX = "CJ-";

/** Publishes one opportunity to WooCommerce. Used by the manual route and by autopilot. */
export async function publishOpportunityToWooCommerce(
  opportunityId: string,
  options: { status?: "publish" | "draft"; requireCleanDraft?: boolean } = {}
) {
  assertWooConfig();
  const opp = await prisma.productOpportunity.findUnique({ where: { id: opportunityId } });
  if (!opp) throw new Error(`Opportunity not found: ${opportunityId}`);

  const evidence = asRecord(opp.evidence);
  if (evidence.wooProductId) {
    const updated = await prisma.productOpportunity.update({ where: { id: opp.id }, data: { status: OpportunityStatus.LISTED } });
    return { opportunity: updated, wooProductId: evidence.wooProductId, alreadyCreated: true };
  }

  const pid = String(evidence.cjPid || evidence.supplierSourceId || "");
  if (!pid) throw new Error("Opportunity has no CJ product id; only CJ-sourced opportunities can be listed automatically.");
  if (opp.currency !== env.storeCurrency) {
    throw new Error(`Opportunity currency ${opp.currency} does not match STORE_CURRENCY ${env.storeCurrency}.`);
  }

  const draft = parseListingDraft(evidence.listingDraft);
  if (options.requireCleanDraft) {
    if (!draft) throw new Error("No usable AI listing draft; configure an AI provider or publish manually.");
    if (draft.flags.length) throw new Error(`Listing draft has compliance flags: ${draft.flags.join("; ")}`);
  }

  const variant = cheapestVariant(await getCjVariants(pid));
  if (!variant) throw new Error("CJ returned no priced variants for this product.");

  const title = (draft?.title || opp.title).slice(0, 150);
  const descriptionHtml = [
    draft?.description ? `<p>${esc(draft.description)}</p>` : `<p>${esc(opp.title)}</p>`,
    draft?.bullets.length ? `<ul>${draft.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""
  ].join("");

  const created = await wooRequest<{ id: number; permalink: string; status: string; sku: string }>("POST", "products", {
    body: {
      name: title,
      type: "simple",
      status: options.status ?? "publish",
      regular_price: Number(opp.estimatedSalePrice).toFixed(2),
      description: descriptionHtml,
      short_description: draft?.bullets.length ? `<ul>${draft.bullets.slice(0, 3).map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : "",
      sku: `${CJ_SKU_PREFIX}${variant.vid}`,
      manage_stock: false,
      stock_status: "instock",
      images: opp.imageUrl ? [{ src: opp.imageUrl, alt: title }] : [],
      meta_data: [
        { key: "_cj_pid", value: pid },
        { key: "_cj_vid", value: variant.vid },
        { key: "_tradepilot_opportunity_id", value: opp.id }
      ]
    }
  });

  const updated = await prisma.productOpportunity.update({
    where: { id: opp.id },
    data: {
      status: OpportunityStatus.LISTED,
      evidence: {
        ...evidence,
        cjPid: pid,
        cjVid: variant.vid,
        cjVariantPriceUsd: variant.priceUsd,
        wooProductId: created.id,
        wooPermalink: created.permalink,
        wooStatus: created.status,
        listedAt: new Date().toISOString()
      } as any
    }
  });
  return { opportunity: updated, wooProduct: created };
}

function startOfUtcDay(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * Autopilot listing step: publishes APPROVED CJ opportunities that still pass the profit gates
 * when re-priced with the real CJ variant cost. Capped per day. Skips (and records why) anything
 * without a clean AI draft so risky listings wait for a human.
 */
export async function autoPublishApproved(gates: { minNetProfit: number; minRoiPercent: number }) {
  const result = { enabled: env.autoPublishEnabled && wooConfigured(), published: 0, skipped: 0, rejected: 0, errors: [] as string[] };
  if (!result.enabled) return result;

  const listedToday = await prisma.productOpportunity.count({
    where: { status: OpportunityStatus.LISTED, updatedAt: { gte: startOfUtcDay() } }
  });
  let remaining = env.autoPublishMaxPerDay - listedToday;
  if (remaining <= 0) return { ...result, note: "Daily auto-publish cap reached" };

  const candidates = await prisma.productOpportunity.findMany({
    where: { status: OpportunityStatus.APPROVED, currency: env.storeCurrency, sourceName: "CJdropshipping" },
    orderBy: { createdAt: "asc" },
    take: 50
  });

  for (const opp of candidates) {
    if (remaining <= 0) break;
    const evidence = asRecord(opp.evidence);
    if (evidence.wooProductId || evidence.autoPublishBlocked) continue;

    const block = async (reason: string, reject = false) => {
      await prisma.productOpportunity.update({
        where: { id: opp.id },
        data: {
          ...(reject ? { status: OpportunityStatus.REJECTED } : {}),
          evidence: { ...evidence, autoPublishBlocked: reason, autoPublishBlockedAt: new Date().toISOString() } as any
        }
      });
      if (reject) result.rejected += 1;
      else result.skipped += 1;
    };

    try {
      const pid = String(evidence.cjPid || evidence.supplierSourceId || "");
      const rate = usdToCurrency(opp.currency);
      if (!pid || !rate) {
        await block("Missing CJ product id or currency rate");
        continue;
      }

      const variant = cheapestVariant(await getCjVariants(pid));
      if (!variant) {
        await block("CJ returned no priced variants");
        continue;
      }

      // Re-price with the real variant cost before anything goes live.
      const profit = calculateProfit({
        salePrice: Number(opp.estimatedSalePrice),
        supplierCost: variant.priceUsd * rate,
        shipping: Number(opp.shippingCost),
        platformFees: Number(opp.platformFees),
        paymentFees: Number(opp.paymentFees),
        advertisingCost: 0,
        returnsReserve: Number(opp.returnsReserve),
        taxAndDuty: Number(opp.taxAndDutyReserve),
        currency: opp.currency
      });
      if (!profit.profitable || profit.netProfit < gates.minNetProfit || (profit.roiPercent ?? 0) < gates.minRoiPercent) {
        await block(`Fails profit gates at real CJ variant price (net ${profit.netProfit}, ROI ${profit.roiPercent}%)`, true);
        continue;
      }

      await publishOpportunityToWooCommerce(opp.id, { status: "publish", requireCleanDraft: true });
      result.published += 1;
      remaining -= 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Auto-publish failed";
      result.errors.push(`${opp.title.slice(0, 60)}: ${message}`);
      // Drafts with flags or missing drafts need a human; do not retry them every cycle.
      if (/compliance flags|No usable AI listing draft/.test(message)) await block(message);
    }
  }
  return result;
}
