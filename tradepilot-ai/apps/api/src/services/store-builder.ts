import { z } from "zod";
import { generateWithFallback } from "../ai-gateway/index.js";
import { prisma } from "../db/client.js";

export const storeTemplates = [
  { id: "premium-problem-solver", name: "Premium Problem Solver", category: "General / utility", positioning: "Outcome-led product brand", bestFor: "Products that solve a clear everyday problem", visual: "Editorial, premium, high-contrast", sections: ["Hero with one clear promise", "Problem → solution", "Benefits and proof", "How it works", "Reviews and FAQs", "Guarantee and CTA"] },
  { id: "beauty-wellness", name: "Beauty & Wellness Authority", category: "Beauty / wellness", positioning: "Trust-first specialist brand", bestFor: "Beauty tools and non-regulated wellness accessories", visual: "Soft luxury, editorial photography, clean typography", sections: ["Ingredient/material or feature story", "Routine / how-to", "Before-you-buy education", "Reviews", "FAQ and shipping clarity"] },
  { id: "pet-lifestyle", name: "Pet Lifestyle Boutique", category: "Pets", positioning: "Warm specialist shop", bestFor: "Pet comfort, enrichment and care accessories", visual: "Warm, friendly, lifestyle-led", sections: ["Pet-owner hero", "Shop by pet need", "Product benefits", "Safety and sizing guidance", "Customer stories", "FAQ"] },
  { id: "home-living", name: "Modern Home & Living", category: "Home", positioning: "Curated home essentials", bestFor: "Home organization, decor and practical living products", visual: "Minimal, calm, design-led", sections: ["Editorial hero", "Shop by room", "Design / utility benefits", "Product demonstrations", "Customer spaces", "Delivery and returns"] },
  { id: "outdoor-performance", name: "Outdoor & Performance", category: "Outdoor / sport", positioning: "Performance-focused specialist", bestFor: "Outdoor, travel and fitness accessories", visual: "Bold, energetic, functional", sections: ["Performance hero", "Use-case categories", "Feature breakdown", "Comparison guide", "Field-use proof", "Warranty / FAQ"] },
  { id: "tech-accessories", name: "Tech Accessories Studio", category: "Technology", positioning: "Specification-led product studio", bestFor: "Non-regulated consumer tech accessories", visual: "Dark premium, precise, product-first", sections: ["Product-led hero", "Compatibility selector", "Feature comparison", "What's in the box", "Reviews", "Support and FAQ"] }
] as const;

const blueprintSchema = z.object({
  storeName: z.string().min(2).max(80), tagline: z.string().min(5).max(160), brandPositioning: z.string().min(10).max(500),
  targetCustomer: z.string().min(10).max(500), uniqueValue: z.string().min(10).max(500),
  navigation: z.array(z.string().min(2).max(40)).min(3).max(8),
  collections: z.array(z.object({ title: z.string().min(2).max(60), description: z.string().min(10).max(400) })).min(3).max(8),
  homepageSections: z.array(z.object({ type: z.string().min(2).max(50), heading: z.string().min(2).max(100), copy: z.string().min(10).max(700), cta: z.string().max(40).optional() })).min(5).max(10),
  pages: z.array(z.object({ title: z.string().min(2).max(80), handle: z.string().min(2).max(80), bodyHtml: z.string().min(20).max(12000) })).min(3).max(8),
  productPage: z.object({ titleFormula: z.string(), descriptionFramework: z.array(z.string()).min(4).max(10), trustElements: z.array(z.string()).min(3).max(8), faqQuestions: z.array(z.string()).min(4).max(10) }),
  seo: z.object({ homeTitle: z.string().max(70), homeDescription: z.string().max(300), keywordClusters: z.array(z.string()).min(5).max(15), contentIdeas: z.array(z.string()).min(4).max(12) }),
  designSystem: z.object({ palette: z.array(z.string()).min(3).max(6), typography: z.string(), imageDirection: z.string(), layoutNotes: z.array(z.string()).min(3).max(8) }),
  launchChecklist: z.array(z.string()).min(6).max(15)
});
export type StoreBlueprint = z.infer<typeof blueprintSchema>;

export async function createStoreBlueprint(input: { storeName: string; niche: string; country: string; currency: string; audience: string; templateId: string; brandTone: string }) {
  const template = storeTemplates.find((item) => item.id === input.templateId);
  if (!template) throw new Error("Unknown store template");
  const ai = await generateWithFallback({
    task: "store-blueprint",
    temperature: 0.55,
    maxTokens: 5000,
    system: `You are a senior ecommerce brand strategist, conversion-focused UX architect, Shopify storefront planner and SEO strategist. Create a differentiated, credible store blueprint. Do not invent reviews, certifications, awards, delivery promises, guarantees, clinical claims, prices or performance statistics. Use honest placeholders where merchant-specific facts are required. Return ONLY valid JSON matching the requested schema. For policy pages, provide cautious editable drafts with [MERCHANT TO CONFIRM] placeholders for legal entity, address, delivery times, returns window, governing law and contact details. Never present legal drafts as legal advice. HTML must be simple safe semantic HTML.`,
    prompt: `Build a high-value ecommerce storefront blueprint. Business input: ${JSON.stringify(input)}. Chosen design archetype: ${JSON.stringify(template)}. The store should be positioned around a specific customer and problem, not a generic dropshipping shop. Prioritize clear value proposition, product discovery, mobile-first conversion, trust, accessibility, fast-loading layouts, SEO and transparent policies. Generate 3-5 core policy/information pages (About, Contact, Shipping, Returns, Privacy/Terms as appropriate), collection taxonomy, homepage section copy, product page framework and SEO clusters. Return JSON with fields: storeName, tagline, brandPositioning, targetCustomer, uniqueValue, navigation[], collections[{title,description}], homepageSections[{type,heading,copy,cta}], pages[{title,handle,bodyHtml}], productPage{titleFormula,descriptionFramework[],trustElements[],faqQuestions[]}, seo{homeTitle,homeDescription,keywordClusters[],contentIdeas[]}, designSystem{palette[],typography,imageDirection,layoutNotes[]}, launchChecklist[].`
  });
  const raw = ai.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("AI provider returned invalid store blueprint JSON; no store changes were made"); }
  const blueprint = blueprintSchema.parse(parsed);
  const run = await prisma.agentRun.create({ data: { agentKey: "store_builder", status: "COMPLETED", input, output: blueprint as any, provider: ai.provider, finishedAt: new Date() } });
  return { id: run.id, provider: ai.provider, model: ai.model, blueprint };
}

export async function getStoreBlueprints(limit = 10) {
  return prisma.agentRun.findMany({ where: { agentKey: "store_builder", status: "COMPLETED" }, orderBy: { startedAt: "desc" }, take: Math.min(Math.max(limit, 1), 50), select: { id: true, input: true, output: true, provider: true, startedAt: true } });
}
