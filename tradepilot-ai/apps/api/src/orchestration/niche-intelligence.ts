import { prisma } from "../db/client.js";
import { discoverHighDemandNiches } from "./niche-discovery.js";

type ScanInput = { country: string; currency: string; marketplace: string; soldMarketplace: "EBAY_US" | "EBAY_GB"; maxNiches?: number };
let running = false;
let timer: NodeJS.Timeout | null = null;
let scheduler = { enabled: false, intervalHours: 12, input: null as ScanInput | null, lastRunAt: null as string | null, lastError: null as string | null };

function saturation(supplierCount: number, soldCount: number) {
  // This is an evidence-density proxy, not a measured marketplace seller count.
  const density = supplierCount + soldCount;
  if (!supplierCount && !soldCount) return "UNKNOWN";
  if (density >= 80) return "HIGH_EVIDENCE_DENSITY";
  if (density >= 25) return "MEDIUM_EVIDENCE_DENSITY";
  return "LOW_EVIDENCE_DENSITY";
}

export async function runNicheIntelligenceScan(input: ScanInput) {
  if (running) throw new Error("A niche intelligence scan is already running");
  running = true;
  const scan = await prisma.nicheScan.create({ data: { country: input.country, currency: input.currency, marketplace: input.marketplace, status: "RUNNING" } });
  try {
    const result = await discoverHighDemandNiches(input);
    const rows = result.rankedNiches.flatMap((item: any) => (item.productIdeas.length ? item.productIdeas : [item.niche]).slice(0, 3).map((idea: string) => {
      const evidence = item.evidence || {};
      const supplierCount = Number(evidence.supplierProductsFound || 0);
      const soldCount = Number(evidence.soldComparableCount || 0);
      return {
        scanId: scan.id, niche: item.niche, productIdea: idea, searchPhrase: item.searchPhrase,
        score: Number(item.score || 0), averageInterest: evidence.trend?.averageInterest ?? null,
        growthPct: evidence.trend?.growthPct ?? null, supplierCount, soldComparableCount: soldCount,
        averageSoldPrice: evidence.averageSoldPrice ?? null,
        competitorSignals: Array.isArray(evidence.trend?.risingQueries) ? evidence.trend.risingQueries.length : 0,
        saturationLevel: saturation(supplierCount, soldCount), confidence: item.confidence,
        evidence: { ...evidence, saturationMethod: "supplier and sold-comparable evidence density proxy; not direct competitor counts" }
      };
    }));
    if (rows.length) await prisma.nicheObservation.createMany({ data: rows as any });
    await prisma.nicheScan.update({ where: { id: scan.id }, data: { status: "COMPLETED", finishedAt: new Date() } });
    scheduler.lastRunAt = new Date().toISOString();
    scheduler.lastError = null;
    return { scanId: scan.id, ...result, observationsSaved: rows.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Niche scan failed";
    await prisma.nicheScan.update({ where: { id: scan.id }, data: { status: "FAILED", error: message, finishedAt: new Date() } });
    scheduler.lastError = message;
    throw error;
  } finally { running = false; }
}

export async function getNicheHistory(query: { niche?: string; country?: string; limit: number }) {
  const items = await prisma.nicheObservation.findMany({
    where: { ...(query.niche ? { niche: { contains: query.niche, mode: "insensitive" as const } } : {}), ...(query.country ? { scan: { country: query.country } } : {}) },
    include: { scan: { select: { country: true, currency: true, marketplace: true, startedAt: true } } },
    orderBy: { observedAt: "desc" }, take: query.limit
  });
  return { items, count: items.length };
}

export async function getNicheScanRuns(limit = 20) {
  return prisma.nicheScan.findMany({ include: { _count: { select: { observations: true } } }, orderBy: { startedAt: "desc" }, take: limit });
}

export function getNicheSchedulerState() { return { ...scheduler, running, scheduled: Boolean(timer) }; }
export function configureNicheScheduler(input: { enabled: boolean; intervalHours?: number; scan: ScanInput }) {
  if (timer) clearInterval(timer);
  timer = null;
  scheduler = { ...scheduler, enabled: input.enabled, intervalHours: input.intervalHours ?? 12, input: input.scan };
  if (input.enabled) {
    const ms = scheduler.intervalHours * 60 * 60 * 1000;
    timer = setInterval(() => { if (scheduler.input) runNicheIntelligenceScan(scheduler.input).catch(() => undefined); }, ms);
    timer.unref?.();
  }
  return getNicheSchedulerState();
}
