import { generateWithFallback, providerStatus } from "../ai-gateway/index.js";
import { searchCjProducts } from "../connectors/cj.js";
import { getGoogleTrends } from "../connectors/trends.js";
import { getEbaySoldComps } from "../connectors/sold-comps.js";

type NicheSeed = { niche: string; productIdeas: string[]; buyer: string; rationale: string };
type DiscoveryInput = { country: string; currency: string; marketplace: string; soldMarketplace: "EBAY_US" | "EBAY_GB"; maxNiches?: number };

const asObject = (v: unknown): Record<string, any> | undefined => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, any> : undefined;
function rows(value: unknown, depth = 0): Record<string, any>[] {
  if (depth > 6 || value == null) return [];
  if (Array.isArray(value)) return value.map(asObject).filter(Boolean) as Record<string, any>[];
  const obj = asObject(value); if (!obj) return [];
  for (const key of ["items", "results", "productList", "list", "records", "soldItems", "data"]) {
    const v = obj[key];
    if (Array.isArray(v)) return v.map(asObject).filter(Boolean) as Record<string, any>[];
    const nested = rows(v, depth + 1); if (nested.length) return nested;
  }
  return [];
}
function numberFrom(row: Record<string, any>, keys: string[]): number | undefined {
  for (const key of keys) { const raw = row[key]; const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.replace(/[^0-9.]/g, "")) : NaN; if (Number.isFinite(n) && n > 0) return n; }
}
function extractTrendSeries(payload: any): number[] {
  const root = payload?.data?.interest_over_time || payload?.interest_over_time || payload?.data || payload;
  const timeline = root?.timeline_data || root?.timelineData || [];
  return Array.isArray(timeline) ? timeline.flatMap((point: any) => Array.isArray(point.values) ? point.values.map((v: any) => Number(v.extracted_value ?? v.value)).filter(Number.isFinite) : []).filter((n: number) => n >= 0 && n <= 100) : [];
}
function trendMetrics(payload: any) {
  const series = extractTrendSeries(payload);
  const average = series.length ? series.reduce((a, b) => a + b, 0) / series.length : null;
  const first = series.length ? series.slice(0, Math.max(1, Math.ceil(series.length / 3))).reduce((a, b) => a + b, 0) / Math.max(1, Math.ceil(series.length / 3)) : null;
  const last = series.length ? series.slice(-Math.max(1, Math.ceil(series.length / 3))).reduce((a, b) => a + b, 0) / Math.max(1, Math.ceil(series.length / 3)) : null;
  const growthPct = first !== null && last !== null && first > 0 ? ((last - first) / first) * 100 : null;
  const related = payload?.data?.related_queries || payload?.related_queries || {};
  const rising = [...(related?.rising?.top || []), ...(related?.rising?.default || [])].slice(0, 8).map((x: any) => String(x.query || x.title || "")).filter(Boolean);
  return { observations: series.length, averageInterest: average === null ? null : Number(average.toFixed(1)), growthPct: growthPct === null ? null : Number(growthPct.toFixed(1)), risingQueries: [...new Set(rising)] };
}
function parseAiSeeds(text: string, limit: number): NicheSeed[] {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const parsed = JSON.parse(cleaned);
  const items = Array.isArray(parsed) ? parsed : parsed.niches;
  if (!Array.isArray(items)) throw new Error("Niche strategist returned an invalid result");
  return items.slice(0, limit).map((item: any) => ({
    niche: String(item.niche || "").trim().slice(0, 100),
    productIdeas: Array.isArray(item.productIdeas) ? item.productIdeas.map(String).slice(0, 3) : [],
    buyer: String(item.buyer || "").slice(0, 160),
    rationale: String(item.rationale || "").slice(0, 300)
  })).filter((x: NicheSeed) => x.niche.length >= 3 && x.productIdeas.length > 0);
}

export async function discoverHighDemandNiches(input: DiscoveryInput) {
  if (!providerStatus().some(p => p.configured)) throw new Error("Configure at least one AI provider to generate niche hypotheses.");
  const count = input.maxNiches ?? 8;
  const strategist = await generateWithFallback({
    task: "commerce-niche-discovery",
    system: "You are a rigorous global ecommerce category strategist. Generate distinct, specific, commercially testable product niches, not broad categories. Prefer products with repeatable demand, clear buyer problems, manageable shipping, low breakage/return risk, and room for differentiation. Avoid medical claims, regulated goods, counterfeit/IP-risk goods, weapons, adult products, and products with dangerous batteries/chemicals. Do not claim that demand is proven. Return ONLY valid JSON: {\"niches\":[{\"niche\":string,\"productIdeas\":[string,string],\"buyer\":string,\"rationale\":string}]}. Include 2-3 product search phrases per niche.",
    prompt: `Find ${count} diverse product niches worth investigating for ecommerce in ${input.country} (${input.currency}) on ${input.marketplace}. Think across underserved buyer problems, emerging lifestyle shifts, hobbies, home, pets, organization, travel, accessibility and practical accessories. Do not invent market statistics. Return evidence-testable search phrases.`,
    maxTokens: 1800
  });
  const seeds = parseAiSeeds(strategist.text, count);
  if (!seeds.length) throw new Error("AI did not return usable niche candidates");

  const researched = await Promise.all(seeds.map(async seed => {
    const phrase = seed.productIdeas[0] || seed.niche;
    const checks = await Promise.allSettled([
      getGoogleTrends({ query: phrase, geo: input.country, date: "today 12-m" }),
      searchCjProducts({ keyword: phrase, page: 1, size: 20 }),
      getEbaySoldComps({ query: phrase, marketplace: input.soldMarketplace, limit: 100 })
    ]);
    const trend = checks[0].status === "fulfilled" ? trendMetrics(checks[0].value) : null;
    const supplierPayload = checks[1].status === "fulfilled" ? checks[1].value : null;
    const soldPayload = checks[2].status === "fulfilled" ? checks[2].value : null;
    const supplierRows = supplierPayload ? rows(supplierPayload) : [];
    const soldRows = soldPayload ? rows(soldPayload) : [];
    const soldPrices = soldRows.map(r => numberFrom(r, ["soldPrice", "price", "amount", "totalPrice"])).filter((n): n is number => n !== undefined);
    const avgSoldPrice = soldPrices.length ? soldPrices.reduce((a,b)=>a+b,0)/soldPrices.length : null;
    const sourceCoverage = [trend !== null, supplierPayload !== null, soldPayload !== null].filter(Boolean).length;
    // Evidence-weighted score: missing evidence earns zero, not an AI guess.
    const trendScore = trend ? Math.min(25, (trend.averageInterest ?? 0) * 0.15 + (trend.growthPct === null ? 0 : Math.max(0, Math.min(100, trend.growthPct)) * 0.1)) : 0;
    const soldScore = soldPrices.length ? Math.min(35, soldPrices.length * 0.35) : 0;
    const supplierScore = supplierRows.length ? Math.min(20, supplierRows.length) : 0;
    const coverageScore = sourceCoverage / 3 * 20;
    const score = Math.round(Math.min(100, trendScore + soldScore + supplierScore + coverageScore));
    const errors = checks.flatMap((c,i) => c.status === "rejected" ? [{ source: ["google_trends", "cjdropshipping", "sold_comps"][i], error: c.reason instanceof Error ? c.reason.message : "Connector failed" }] : []);
    return { ...seed, searchPhrase: phrase, score, evidence: { trend, supplierProductsFound: supplierRows.length, soldComparableCount: soldPrices.length, averageSoldPrice: avgSoldPrice === null ? null : Number(avgSoldPrice.toFixed(2)), soldPriceCurrency: input.soldMarketplace === "EBAY_GB" ? "GBP" : "USD", evidenceSourcesAvailable: sourceCoverage, trendProvider: trend ? "Google Trends via SerpApi" : null, supplierProvider: supplierPayload ? "CJdropshipping" : null, soldCompsProvider: soldPayload ? "Trawl" : null }, errors, confidence: sourceCoverage === 3 && soldPrices.length >= 10 && trend?.observations ? "stronger_evidence" : sourceCoverage >= 2 ? "partial_evidence" : "weak_evidence" };
  }));
  researched.sort((a,b) => b.score - a.score);
  return { country: input.country, currency: input.currency, marketplace: input.marketplace, generatedBy: strategist.provider, scoringNote: "0-100 evidence coverage and observed signals score; not a sales forecast or guarantee. Scores are penalized when connectors are unavailable.", rankedNiches: researched, completedAt: new Date().toISOString() };
}
