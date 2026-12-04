import { env } from "../config/env.js";
import type { StoreBlueprint } from "../services/store-builder.js";

function shopifyConfig() {
  if (!env.shopifyStoreDomain || !env.shopifyAdminToken) throw new Error("Configure SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_TOKEN first");
  const domain = env.shopifyStoreDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return `https://${domain}/admin/api/${env.shopifyApiVersion || "2026-10"}/graphql.json`;
}

async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const response = await fetch(shopifyConfig(), { method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": env.shopifyAdminToken }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(env.connectorTimeoutMs || 15000) });
  if (!response.ok) throw new Error(`Shopify setup failed (${response.status}): ${await response.text().catch(() => response.statusText)}`);
  const result = await response.json() as { data?: T; errors?: Array<{ message: string }> };
  if (result.errors?.length) throw new Error(result.errors.map((e) => e.message).join("; "));
  if (!result.data) throw new Error("Shopify returned no data");
  return result.data;
}

function sanitizePageHtml(input: string): string {
  return input
    .replace(/<\s*(script|style|iframe|object|embed|form)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[\s\S]*?\2/gi, "$1=\"#\"")
    .replace(/<(?!\/?(?:p|h1|h2|h3|h4|ul|ol|li|strong|em|b|i|a|br|blockquote)\b)[^>]*>/gi, "");
}

export async function publishStorePages(blueprint: StoreBlueprint) {
  const created: Array<{ title: string; id: string; handle: string }> = [];
  const failed: Array<{ title: string; error: string }> = [];
  const mutation = `mutation CreateStorePage($page: PageCreateInput!) { pageCreate(page: $page) { page { id title handle } userErrors { field message } } }`;
  for (const page of blueprint.pages) {
    try {
      const result = await graphql<{ pageCreate: { page: { id: string; title: string; handle: string } | null; userErrors: Array<{ message: string }> } }>(mutation, { page: { title: page.title, handle: page.handle, body: sanitizePageHtml(page.bodyHtml), isPublished: true } });
      const errors = result.pageCreate.userErrors || [];
      if (errors.length || !result.pageCreate.page) throw new Error(errors.map((e) => e.message).join("; ") || "Shopify did not return the created page");
      created.push(result.pageCreate.page);
    } catch (error) { failed.push({ title: page.title, error: error instanceof Error ? error.message : String(error) }); }
  }
  return { created, failed, note: "This publishes content pages only. It does not install or publish a Shopify theme, change checkout, configure payments, or set legal policy settings." };
}
