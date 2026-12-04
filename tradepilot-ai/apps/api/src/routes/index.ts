import { Router } from "express";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { generateWithFallback, providerStatus } from "../ai-gateway/index.js";
import { agents } from "../agents/registry.js";
import { calculateProfit } from "../services/profit.js";
import { createSupplier, getSuppliers, updateSupplierVerification } from "../services/suppliers.js";
import { importCandidates, listOpportunities } from "../services/discovery.js";
import { markets } from "../commerce/markets.js";
import { connectorStatus } from "../connectors/http.js";
import { searchCjProducts } from "../connectors/cj.js";
import { getGoogleTrends } from "../connectors/trends.js";
import { getEbaySoldComps } from "../connectors/sold-comps.js";
import { getAgentRuns, runProductResearch } from "../orchestration/product-research.js";
import { OpportunityStatus } from "@prisma/client";
import { getShopifyOrders, publishOpportunityToShopify } from "../connectors/shopify.js";
import { prisma } from "../db/client.js";
import { env } from "../config/env.js";
import { randomBytes } from "node:crypto";
import { ebayAuthorizationUrl, saveEbayOAuthState, consumeEbayOAuthState, exchangeEbayCode, ebayConnectionStatus, disconnectEbay } from "../connectors/ebay-oauth.js";
import { setupEbaySellerListing } from "../connectors/ebay.js";
import { publishOpportunityToWooCommerce, wooListOrders } from "../connectors/woocommerce.js";
import {
  getFulfillmentState,
  listFulfillments,
  releaseFulfillment,
  runFulfillmentCycle
} from "../orchestration/fulfillment.js";
import {
  configureAutopilot,
  getAutopilotState,
  runAutonomousCycle
} from "../orchestration/autopilot.js";


export const router = Router();

// Optional protection for anything that changes state or can spend money. When API_ADMIN_TOKEN is
// set, every non-GET request must send "Authorization: Bearer <token>".
router.use((req, res, next) => {
  if (!env.apiAdminToken || req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const supplied = Buffer.from((req.get("authorization") || "").replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(env.apiAdminToken);
  if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) return next();
  res.status(401).json({ error: "Unauthorized" });
});

router.get("/health", (_req, res) => res.json({ status: "ok", service: "tradepilot-api", timestamp: new Date().toISOString() }));
router.get("/ai/providers", (_req, res) => res.json({ providers: providerStatus() }));
router.get("/agents", (_req, res) => res.json({ agents }));

router.get("/agents/runs", async (req, res, next) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 30;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return res.status(400).json({ error: "limit must be an integer between 1 and 100" });
    const items = await getAgentRuns(limit);
    res.json({ items, count: items.length });
  } catch (error) { next(error); }
});

router.post("/agents/research", async (req, res, next) => {
  try {
    const input = z.object({
      keyword: z.string().min(2).max(120),
      targetCountry: z.string().length(2),
      currency: z.string().length(3),
      marketplace: z.string().min(2).max(80),
      trendGeo: z.string().length(2).optional(),
      soldMarketplace: z.enum(["EBAY_US", "EBAY_GB"]).optional(),
      maxProducts: z.number().int().min(1).max(50).optional()
    }).parse(req.body);
    const result = await runProductResearch(input);
    res.status(201).json(result);
  } catch (error) { next(error); }
});
router.get("/markets", (_req, res) => res.json({ markets }));
router.get("/integrations", (_req, res) => res.json({ integrations: connectorStatus() }));

router.get("/integrations/ebay/status", async (_req, res, next) => {
  try { res.json(await ebayConnectionStatus()); } catch (error) { next(error); }
});

router.post("/integrations/ebay/setup", async (_req, res, next) => {
  try { res.json(await setupEbaySellerListing()); } catch (error) { next(error); }
});

router.get("/integrations/ebay/connect", async (_req, res, next) => {
  try {
    const state = randomBytes(24).toString("hex");
    await saveEbayOAuthState(state);
    res.redirect(302, ebayAuthorizationUrl(state));
  } catch (error) { next(error); }
});

router.get("/integrations/ebay/callback", async (req, res) => {
  // eBay calls this public HTTPS URL after the seller accepts or declines.
  // Always send the browser back to the app, including token-exchange failures,
  // rather than leaving the seller on an API JSON/error page.
  const uiBase = env.webOrigin.split(",")[0].trim();
  const returnToApp = (result: "connected" | "error", message?: string) => {
    const target = new URL("/", uiBase);
    target.searchParams.set("ebay", result);
    if (message) target.searchParams.set("ebay_message", message.slice(0, 240));
    res.redirect(303, target.toString());
  };

  try {
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const providerError = typeof req.query.error === "string" ? req.query.error : "";
    const providerDescription = typeof req.query.error_description === "string" ? req.query.error_description : "";
    if (providerError) {
      return returnToApp("error", `eBay authorization was declined: ${providerDescription || providerError}`);
    }
    if (!state || !code || !(await consumeEbayOAuthState(state))) {
      return returnToApp("error", "The eBay callback was missing a valid authorization code or its security state expired. Please connect again.");
    }
    await exchangeEbayCode(code);
    return returnToApp("connected", "Your eBay seller account is connected.");
  } catch (error) {
    console.error("eBay OAuth callback failed:", error);
    const message = error instanceof Error ? error.message : "Unknown eBay authorization error";
    return returnToApp("error", `eBay could not finish connecting: ${message}`);
  }
});

router.delete("/integrations/ebay", async (_req, res, next) => {
  try { await disconnectEbay(); res.json({ disconnected: true }); } catch (error) { next(error); }
});

router.get("/research/cj/products", async (req, res, next) => {
  try {
    const query = z.object({ keyword: z.string().min(2).max(120), page: z.coerce.number().int().min(1).max(1000).optional(), size: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query);
    res.json(await searchCjProducts(query));
  } catch (error) { next(error); }
});

router.get("/autopilot", (_req, res) => {
  res.json(getAutopilotState());
});

router.patch("/autopilot", (req, res, next) => {
  try {
    const body = z.object({
      enabled: z.boolean().optional(),
      intervalMinutes: z.number().int().min(5).max(10080).optional(),
      minNetProfit: z.number().nonnegative().optional(),
      minRoiPercent: z.number().nonnegative().optional(),
      defaultShippingEstimate: z.number().nonnegative().optional(),
      returnsReservePercent: z.number().min(0).max(50).optional(),
      autoPromoteApproved: z.boolean().optional(),
      seedKeywords: z.array(z.string().min(2).max(120)).max(50).optional()
    }).parse(req.body);

    res.json(configureAutopilot(body));
  } catch (error) {
    next(error);
  }
});

router.post("/autopilot/run", async (req, res, next) => {
  try {
    const body = z.object({
      keywords: z.array(z.string().min(2).max(120)).max(25).optional()
    }).parse(req.body ?? {});
    const result = await runAutonomousCycle(body.keywords);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

router.get("/sources", async (_req, res, next) => {
  try {
    const items = await prisma.productSource.findMany({ orderBy: { createdAt: "desc" } });
    res.json({ items, count: items.length });
  } catch (error) {
    next(error);
  }
});

router.post("/sources", async (req, res, next) => {
  try {
    const body = z.object({
      name: z.string().min(2).max(120),
      sourceType: z.string().min(2).max(50).default("keyword_seed"),
      sourceUrl: z.string().url().optional(),
      countryCode: z.string().length(2).optional(),
      enabled: z.boolean().default(true),
      keywords: z.array(z.string().min(2).max(120)).optional()
    }).parse(req.body);

    const created = await prisma.productSource.create({
      data: {
        name: body.name.trim(),
        sourceType: body.sourceType,
        sourceUrl: body.sourceUrl,
        countryCode: body.countryCode?.toUpperCase(),
        enabled: body.enabled,
        config: body.keywords ? { keywords: body.keywords } : undefined
      }
    });
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
});

router.get("/research/trends", async (req, res, next) => {
  try {
    const query = z.object({ query: z.string().min(2).max(150), geo: z.string().length(2).optional(), date: z.string().max(40).optional() }).parse(req.query);
    res.json(await getGoogleTrends(query));
  } catch (error) { next(error); }
});

router.get("/research/ebay/sold", async (req, res, next) => {
  try {
    const query = z.object({ query: z.string().min(2).max(150), marketplace: z.enum(["EBAY_US", "EBAY_GB"]).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query);
    res.json(await getEbaySoldComps(query));
  } catch (error) { next(error); }
});

router.get("/opportunities", async (req, res, next) => {
  try {
    const items = await listOpportunities({
      country: typeof req.query.country === "string" ? req.query.country : undefined,
      status: typeof req.query.status === "string" ? req.query.status : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 50
    });
    res.json({ items, count: items.length });
  } catch (error) { next(error); }
});

router.post("/discovery/import", async (req, res, next) => {
  try {
    const productSchema = z.object({
      title: z.string().min(2).max(250),
      supplierPrice: z.number().positive(),
      estimatedSalePrice: z.number().positive(),
      currency: z.string().length(3),
      targetCountry: z.string().length(2),
      shippingCost: z.number().nonnegative().optional(),
      sourceName: z.string().max(120).optional(),
      sourceUrl: z.string().url().optional(),
      imageUrl: z.string().url().optional(),
      marketplace: z.string().max(80).optional(),
      supplierId: z.string().optional(),
      evidence: z.record(z.unknown()).optional()
    });
    const body = z.object({ products: z.array(productSchema).min(1).max(100) }).parse(req.body);
    const items = await importCandidates(body.products);
    res.status(201).json({ imported: items.length, items });
  } catch (error) { next(error); }
});

router.get("/suppliers", async (req, res, next) => {
  try {
    const items = await getSuppliers(typeof req.query.country === "string" ? req.query.country : undefined);
    res.json({ items, count: items.length });
  } catch (error) { next(error); }
});

router.post("/opportunities/:id/publish/shopify", async (req, res, next) => {
  try {
    const result = await publishOpportunityToShopify(req.params.id);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

router.post("/opportunities/:id/publish/woocommerce", async (req, res, next) => {
  try {
    const body = z.object({ status: z.enum(["publish", "draft"]).optional() }).parse(req.body ?? {});
    const result = await publishOpportunityToWooCommerce(req.params.id, { status: body.status });
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

router.get("/orders/woocommerce", async (req, res, next) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 25;
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const orders = await wooListOrders({ status, perPage: Number.isInteger(limit) ? limit : 25 });
    res.json({ items: orders, count: orders.length });
  } catch (error) {
    next(error);
  }
});

router.get("/fulfillment", async (req, res, next) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 50;
    const items = await listFulfillments(Number.isInteger(limit) ? limit : 50);
    res.json({ state: getFulfillmentState(), items, count: items.length });
  } catch (error) {
    next(error);
  }
});

router.post("/fulfillment/run", async (_req, res, next) => {
  try {
    res.status(201).json(await runFulfillmentCycle());
  } catch (error) {
    next(error);
  }
});

router.post("/fulfillment/:wooOrderId/release", async (req, res, next) => {
  try {
    const wooOrderId = z.coerce.number().int().positive().parse(req.params.wooOrderId);
    const body = z.object({ confirmNoCjOrderExists: z.boolean().optional() }).parse(req.body ?? {});
    res.json(await releaseFulfillment(wooOrderId, body.confirmNoCjOrderExists === true));
  } catch (error) {
    next(error);
  }
});

router.get("/orders/shopify", async (req, res, next) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 25;
    const orders = await getShopifyOrders(Number.isInteger(limit) ? limit : 25);
    res.json({ items: orders, count: orders.length });
  } catch (error) {
    next(error);
  }
});

router.post("/suppliers", async (req, res, next) => {
  try {
    const body = z.object({
      name: z.string().min(2).max(160),
      website: z.string().url().optional(),
      countryCode: z.string().length(2),
      contactEmail: z.string().email().optional(),
      sourceType: z.string().max(40).optional(),
      shippingNotes: z.string().max(2000).optional(),
      returnPolicy: z.string().max(2000).optional()
    }).parse(req.body);
    const supplier = await createSupplier(body);
    res.status(201).json(supplier);
  } catch (error) { next(error); }
});

router.patch("/suppliers/:id/verification", async (req, res, next) => {
  try {
    const body = z.object({ verified: z.boolean() }).parse(req.body);
    const supplier = await updateSupplierVerification(req.params.id, body.verified);
    res.json(supplier);
  } catch (error) { next(error); }
});

router.patch("/opportunities/:id/status", async (req, res, next) => {
  try {
    const body = z.object({
      status: z.nativeEnum(OpportunityStatus)
    }).parse(req.body);

    const updated = await prisma.productOpportunity.update({
      where: { id: req.params.id },
      data: { status: body.status }
    });
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

router.post("/ai/chat", async (req, res, next) => {
  try {
    const schema = z.object({
      prompt: z.string().min(1).max(12000),
      system: z.string().max(4000).optional(),
      task: z.string().max(80).optional()
    });
    const input = schema.parse(req.body);
    const result = await generateWithFallback({ ...input, maxTokens: 1400 });
    res.json(result);
  } catch (error) { next(error); }
});

router.post("/profit/calculate", (req, res, next) => {
  try {
    const schema = z.object({
      salePrice: z.number().nonnegative(),
      supplierCost: z.number().nonnegative(),
      shipping: z.number().nonnegative().default(0),
      platformFees: z.number().nonnegative().default(0),
      paymentFees: z.number().nonnegative().default(0),
      advertisingCost: z.number().nonnegative().default(0),
      returnsReserve: z.number().nonnegative().default(0),
      taxAndDuty: z.number().nonnegative().default(0),
      currency: z.string().length(3).default("USD")
    });
    res.json(calculateProfit(schema.parse(req.body)));
  } catch (error) { next(error); }
});
