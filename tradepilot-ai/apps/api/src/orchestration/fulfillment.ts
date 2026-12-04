import { prisma } from "../db/client.js";
import { env } from "../config/env.js";
import { toUsd } from "../services/fx.js";
import {
  cheapestFreight,
  createCjOrder,
  getCjFreightOptions,
  getCjOrderDetail,
  getCjVariantByVid
} from "../connectors/cj.js";
import {
  CJ_SKU_PREFIX,
  wooAddOrderNote,
  wooConfigured,
  wooListOrders,
  wooUpdateOrder,
  type WooOrder
} from "../connectors/woocommerce.js";

/**
 * Order fulfillment loop.
 *
 *   paid WooCommerce order -> checks -> CJ order (paid from CJ balance) -> tracking -> customer note
 *
 * Safety model:
 *  - Only orders that are paid (date_paid set), not cash-on-delivery, not refunded, and made up
 *    entirely of CJ-SKU items created by TradePilot are ever touched.
 *  - A FulfillmentOrder row is written BEFORE any CJ call and wooOrderId is unique, so an order is
 *    never sent to CJ twice. If the CJ call fails or times out the row becomes NEEDS_REVIEW and is
 *    never retried automatically, because the order may already exist at CJ.
 *  - Per-order cost cap, daily spend cap, minimum net profit and real freight quotes are enforced
 *    before ordering. CJ balance (CJ_PAY_TYPE=2) is the final hard cap.
 */

const MAX_NEW_ORDERS_PER_CYCLE = 10;
const STUCK_UNPAID_HOURS = 24;

type Summary = {
  submitted: number;
  shipped: number;
  needsReview: number;
  deferred: number;
  errors: string[];
};

let timer: NodeJS.Timeout | null = null;
let running = false;
let lastCycleAt: string | null = null;
let lastSummary: Summary | null = null;

function startOfUtcDay(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) || code;
  } catch {
    return code;
  }
}

async function safeNote(orderId: number, note: string, customerNote = false) {
  try {
    await wooAddOrderNote(orderId, note, customerNote);
  } catch {
    // A failed note must never break fulfillment bookkeeping.
  }
}

async function markReview(rowId: string, wooOrderId: number, reason: string, details: Record<string, unknown> = {}) {
  await prisma.fulfillmentOrder.update({
    where: { id: rowId },
    data: { status: "NEEDS_REVIEW", error: reason.slice(0, 500), details: details as any }
  });
  await safeNote(wooOrderId, `TradePilot: automatic fulfillment stopped. ${reason}`);
}

function isEligible(order: WooOrder): boolean {
  if (!order.date_paid) return false;
  if (env.fulfillBlockedPaymentMethods.includes((order.payment_method || "").toLowerCase())) return false;
  if (order.refunds && order.refunds.length > 0) return false;
  if ((order.meta_data ?? []).some((m) => m.key === "_tradepilot_cj_order_id")) return false;
  return order.line_items.some((li) => (li.sku || "").toUpperCase().startsWith(CJ_SKU_PREFIX));
}

async function fulfillOne(order: WooOrder, rowId: string): Promise<"ordered" | "review" | "deferred"> {
  const review = async (reason: string, details: Record<string, unknown> = {}) => {
    await markReview(rowId, order.id, reason, details);
    return "review" as const;
  };

  const lines = order.line_items;
  const cjLines = lines.filter((li) => (li.sku || "").toUpperCase().startsWith(CJ_SKU_PREFIX));
  if (cjLines.length !== lines.length) return review("Order mixes CJ items with other items; fulfill it manually.");

  const products = cjLines.map((li) => ({ vid: li.sku.slice(CJ_SKU_PREFIX.length), quantity: li.quantity }));
  if (products.some((p) => !p.vid || !Number.isInteger(p.quantity) || p.quantity < 1)) {
    return review("Order has an invalid CJ SKU or quantity.");
  }

  // Revenue actually received, excluding tax that has to be remitted.
  const total = Number(order.total);
  const tax = Number(order.total_tax || 0);
  const revenueUsd = toUsd(total - tax, order.currency);
  if (!Number.isFinite(total) || revenueUsd === undefined) {
    return review(`No exchange rate configured for order currency ${order.currency}.`);
  }

  // Destination
  const ship = order.shipping.address_1 ? order.shipping : order.billing;
  const phone = (order.shipping.phone || order.billing.phone || "").trim();
  const customerName = `${ship.first_name || ""} ${ship.last_name || ""}`.trim();
  if (!ship.address_1 || !ship.city || !ship.country || !customerName || !phone) {
    return review("Shipping name, address, city, country or phone is missing.");
  }

  // Real product cost per line (live from CJ, falling back to the price recorded at listing time).
  let productCostUsd = 0;
  for (const [index, line] of cjLines.entries()) {
    const vid = products[index].vid;
    let priceUsd: number | undefined;
    try {
      priceUsd = (await getCjVariantByVid(vid))?.priceUsd;
    } catch {
      priceUsd = undefined;
    }
    if (priceUsd === undefined) {
      const opp = await prisma.productOpportunity.findFirst({
        where: { evidence: { path: ["wooProductId"], equals: line.product_id } }
      });
      const stored = (opp?.evidence as Record<string, any> | null)?.cjVariantPriceUsd;
      priceUsd = typeof stored === "number" ? stored : undefined;
    }
    if (priceUsd === undefined) return review(`Could not determine the CJ cost for variant ${vid}.`);
    productCostUsd += priceUsd * line.quantity;
  }

  // Real freight quote to the real destination.
  let freight;
  try {
    freight = cheapestFreight(
      await getCjFreightOptions({
        startCountryCode: env.cjStartCountryCode,
        endCountryCode: ship.country.toUpperCase(),
        zip: ship.postcode || undefined,
        products
      })
    );
  } catch (error) {
    return review(`CJ freight lookup failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  if (!freight) return review(`CJ has no shipping route to ${ship.country}.`);

  const cjCostUsd = round2(productCostUsd + freight.priceUsd);
  const paymentFeesUsd = revenueUsd * (env.wooPaymentFeePercent / 100) + env.wooPaymentFixedFee;
  const returnsReserveUsd = revenueUsd * (env.fulfillReturnsReservePercent / 100);
  const estNetUsd = round2(revenueUsd - paymentFeesUsd - returnsReserveUsd - cjCostUsd);
  const details = { productCostUsd: round2(productCostUsd), freightUsd: freight.priceUsd, revenueUsd: round2(revenueUsd) };

  if (cjCostUsd > env.fulfillMaxOrderCostUsd) {
    return review(`CJ cost $${cjCostUsd} exceeds the per-order cap of $${env.fulfillMaxOrderCostUsd}.`, details);
  }
  if (estNetUsd < env.fulfillMinNetProfitUsd) {
    return review(`Estimated net profit $${estNetUsd} is below the minimum of $${env.fulfillMinNetProfitUsd}.`, details);
  }

  const spent = await prisma.fulfillmentOrder.aggregate({
    _sum: { cjCostUsd: true },
    where: { createdAt: { gte: startOfUtcDay() }, status: { in: ["ORDERED", "SHIPPED"] } }
  });
  if ((spent._sum.cjCostUsd ?? 0) + cjCostUsd > env.fulfillDailySpendCapUsd) {
    // Not a problem with the order itself: release it and try again after the cap resets.
    await prisma.fulfillmentOrder.delete({ where: { id: rowId } });
    return "deferred";
  }

  await prisma.fulfillmentOrder.update({
    where: { id: rowId },
    data: { cjCostUsd, estNetUsd, logisticName: freight.name, details: details as any }
  });

  try {
    const cjOrder = await createCjOrder({
      orderNumber: `tp-${order.id}`,
      shipping: {
        customerName,
        phone,
        email: order.billing.email,
        countryCode: ship.country.toUpperCase(),
        country: countryName(ship.country.toUpperCase()),
        province: ship.state || "",
        city: ship.city,
        address: ship.address_1,
        address2: ship.address_2,
        zip: ship.postcode || ""
      },
      logisticName: freight.name,
      fromCountryCode: env.cjStartCountryCode,
      products
    });

    await prisma.fulfillmentOrder.update({
      where: { id: rowId },
      data: { status: "ORDERED", cjOrderId: cjOrder.orderId, cjOrderNumber: `tp-${order.id}`, error: null }
    });
    try {
      await wooUpdateOrder(order.id, { meta_data: [{ key: "_tradepilot_cj_order_id", value: cjOrder.orderId }] });
    } catch {
      // The database row is the source of truth for idempotency.
    }
    await safeNote(order.id, `TradePilot: CJ order ${cjOrder.orderId} placed (cost $${cjCostUsd}, est. net $${estNetUsd}).`);
    return "ordered";
  } catch (error) {
    // The CJ call may have succeeded server-side, so this is never retried automatically.
    return review(`CJ order creation failed: ${error instanceof Error ? error.message : "unknown error"}. Check CJ before retrying.`, {
      ...details,
      cjCallAttempted: true
    });
  }
}

async function submitNewOrders(summary: Summary) {
  const orders = await wooListOrders({ status: "processing", perPage: 50 });
  let handled = 0;
  for (const order of orders) {
    if (handled >= MAX_NEW_ORDERS_PER_CYCLE) break;
    if (!isEligible(order)) continue;
    if (await prisma.fulfillmentOrder.findUnique({ where: { wooOrderId: order.id } })) continue;

    let row;
    try {
      row = await prisma.fulfillmentOrder.create({
        data: { wooOrderId: order.id, status: "PENDING", orderTotal: Number(order.total) || 0, currency: order.currency }
      });
    } catch {
      continue; // lost a race on the unique key: someone else owns this order
    }

    handled += 1;
    try {
      const outcome = await fulfillOne(order, row.id);
      if (outcome === "ordered") summary.submitted += 1;
      else if (outcome === "review") summary.needsReview += 1;
      else {
        summary.deferred += 1;
        break; // daily cap reached: stop for this cycle
      }
    } catch (error) {
      summary.needsReview += 1;
      summary.errors.push(`Order ${order.id}: ${error instanceof Error ? error.message : "unexpected error"}`);
      await markReview(row.id, order.id, "Unexpected error during fulfillment; check logs.").catch(() => undefined);
    }
  }
}

async function syncShipments(summary: Summary) {
  const rows = await prisma.fulfillmentOrder.findMany({ where: { status: "ORDERED" }, orderBy: { createdAt: "asc" }, take: 50 });
  for (const row of rows) {
    if (!row.cjOrderId) continue;
    try {
      const detail = await getCjOrderDetail(row.cjOrderId);

      if (detail.trackingNumber) {
        await prisma.fulfillmentOrder.update({
          where: { id: row.id },
          data: { status: "SHIPPED", trackingNumber: detail.trackingNumber, logisticName: detail.logisticName ?? row.logisticName }
        });
        const carrier = detail.logisticName ?? row.logisticName;
        await safeNote(
          row.wooOrderId,
          `Your order has shipped${carrier ? ` with ${carrier}` : ""}. Tracking number: ${detail.trackingNumber}`,
          true
        );
        try {
          await wooUpdateOrder(row.wooOrderId, {
            status: "completed",
            meta_data: [{ key: "_tracking_number", value: detail.trackingNumber }]
          });
        } catch {
          // Tracking is already stored and sent; completing the order can be done by hand.
        }
        summary.shipped += 1;
        continue;
      }

      if (detail.status.includes("CANCEL")) {
        await markReview(row.id, row.wooOrderId, "CJ cancelled this order. Decide whether to reorder or refund the customer.");
        summary.needsReview += 1;
        continue;
      }

      const ageHours = (Date.now() - row.createdAt.getTime()) / 3_600_000;
      if (ageHours > STUCK_UNPAID_HOURS && ["CREATED", "UNPAID", "IN_CART"].includes(detail.status)) {
        await markReview(row.id, row.wooOrderId, `CJ order is still ${detail.status} after ${STUCK_UNPAID_HOURS}h. Check your CJ balance.`);
        summary.needsReview += 1;
      }
    } catch (error) {
      summary.errors.push(`Tracking sync ${row.wooOrderId}: ${error instanceof Error ? error.message : "unexpected error"}`);
    }
  }
}

export async function runFulfillmentCycle(): Promise<Summary | { skipped: true; reason: string }> {
  if (running) return { skipped: true, reason: "A fulfillment cycle is already running" };
  if (!wooConfigured() || !env.cjApiKey) {
    return { skipped: true, reason: "WooCommerce and CJ credentials must both be configured" };
  }

  running = true;
  const summary: Summary = { submitted: 0, shipped: 0, needsReview: 0, deferred: 0, errors: [] };
  try {
    try {
      await submitNewOrders(summary);
    } catch (error) {
      summary.errors.push(`Order intake: ${error instanceof Error ? error.message : "unexpected error"}`);
    }
    try {
      await syncShipments(summary);
    } catch (error) {
      summary.errors.push(`Shipment sync: ${error instanceof Error ? error.message : "unexpected error"}`);
    }

    // Only log runs where something happened, so the run history stays readable.
    if (summary.submitted || summary.shipped || summary.needsReview || summary.deferred || summary.errors.length) {
      await prisma.agentRun.create({
        data: {
          agentKey: "fulfillment-loop",
          status: summary.errors.length ? "COMPLETED_WITH_ERRORS" : "COMPLETED",
          output: summary as any,
          error: summary.errors.length ? summary.errors.slice(0, 5).join(" | ") : null,
          finishedAt: new Date()
        }
      });
    }
    lastCycleAt = new Date().toISOString();
    lastSummary = summary;
    return summary;
  } finally {
    running = false;
  }
}

export function startFulfillmentLoop() {
  if (timer) clearInterval(timer);
  const ms = Math.max(env.fulfillIntervalMinutes, 1) * 60_000;
  timer = setInterval(() => {
    runFulfillmentCycle().catch((error) => console.error("Fulfillment cycle failed:", error));
  }, ms);
  setTimeout(() => {
    runFulfillmentCycle().catch((error) => console.error("Fulfillment cycle failed:", error));
  }, 15_000);
}

export function stopFulfillmentLoop() {
  if (timer) clearInterval(timer);
  timer = null;
}

export function getFulfillmentState() {
  return {
    scheduled: Boolean(timer),
    running,
    lastCycleAt,
    lastSummary,
    limits: {
      maxOrderCostUsd: env.fulfillMaxOrderCostUsd,
      dailySpendCapUsd: env.fulfillDailySpendCapUsd,
      minNetProfitUsd: env.fulfillMinNetProfitUsd,
      intervalMinutes: env.fulfillIntervalMinutes
    }
  };
}

export function listFulfillments(limit = 50) {
  return prisma.fulfillmentOrder.findMany({ orderBy: { createdAt: "desc" }, take: Math.min(Math.max(limit, 1), 200) });
}

/**
 * Releases a NEEDS_REVIEW order so the next cycle tries it again. Refuses if a CJ order may already
 * exist, unless the caller explicitly confirms they checked CJ and none exists.
 */
export async function releaseFulfillment(wooOrderId: number, confirmNoCjOrderExists: boolean) {
  const row = await prisma.fulfillmentOrder.findUnique({ where: { wooOrderId } });
  if (!row) throw new Error("No fulfillment record for that order.");
  if (row.status !== "NEEDS_REVIEW") throw new Error(`Only NEEDS_REVIEW orders can be released (current status: ${row.status}).`);
  if (row.cjOrderId) throw new Error("This order already has a CJ order id; it cannot be released.");
  const attempted = Boolean((row.details as Record<string, unknown> | null)?.cjCallAttempted);
  if (attempted && !confirmNoCjOrderExists) {
    throw new Error("The CJ call may have succeeded. Check CJ, then retry with confirmNoCjOrderExists=true.");
  }
  await prisma.fulfillmentOrder.delete({ where: { id: row.id } });
  return { released: true, wooOrderId };
}
