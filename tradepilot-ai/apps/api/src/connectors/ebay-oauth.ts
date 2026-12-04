import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { env } from "../config/env.js";
import { prisma } from "../db/client.js";

function tokenUrl() { return env.ebaySandbox ? "https://api.sandbox.ebay.com/identity/v1/oauth2/token" : "https://api.ebay.com/identity/v1/oauth2/token"; }
function authorizeUrl() { return env.ebaySandbox ? "https://auth.sandbox.ebay.com/oauth2/authorize" : "https://auth.ebay.com/oauth2/authorize"; }
const SCOPES = [
  "https://api.ebay.com/oauth/api_scope",
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/sell.account",
  "https://api.ebay.com/oauth/api_scope/sell.fulfillment"
];

function encryptionKey(): Buffer {
  if (!env.appEncryptionKey || env.appEncryptionKey.length < 24) {
    throw new Error("APP_ENCRYPTION_KEY must be set to a stable random secret of at least 24 characters.");
  }
  return createHash("sha256").update(env.appEncryptionKey).digest();
}
function encrypt(value: string): string {
  const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function decrypt(value: string): string {
  const [iv, tag, data] = value.split(".");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}
async function saveSecret(key: string, value: string) {
  await prisma.integrationSecret.upsert({ where: { key }, create: { key, value: encrypt(value) }, update: { value: encrypt(value) } });
}
async function readSecret(key: string): Promise<string | null> {
  const row = await prisma.integrationSecret.findUnique({ where: { key } });
  return row ? decrypt(row.value) : null;
}

export function ebayConfigured(): boolean {
  return Boolean(env.ebayClientId && env.ebayClientSecret && env.ebayRuName);
}
export function ebayAuthorizationUrl(state: string): string {
  if (!ebayConfigured()) throw new Error("Configure EBAY_CLIENT_ID, EBAY_CLIENT_SECRET and EBAY_RUNAME first.");
  const url = new URL(authorizeUrl());
  url.searchParams.set("client_id", env.ebayClientId);
  url.searchParams.set("redirect_uri", env.ebayRuName);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("state", state);
  return url.toString();
}
export async function saveEbayOAuthState(state: string) {
  // Keep one state record per browser authorization attempt. A single shared key
  // caused parallel tabs/retries to invalidate each other's OAuth callbacks.
  await saveSecret(`ebay_oauth_state:${state}`, JSON.stringify({ state, createdAt: Date.now() }));
}
export async function consumeEbayOAuthState(state: string): Promise<boolean> {
  if (!state || state.length > 256) return false;
  const key = `ebay_oauth_state:${state}`;
  const raw = await readSecret(key);
  if (!raw) return false;
  await prisma.integrationSecret.deleteMany({ where: { key } });
  try {
    const saved = JSON.parse(raw) as { state: string; createdAt: number };
    return saved.state === state && Number.isFinite(saved.createdAt) && Date.now() - saved.createdAt >= 0 && Date.now() - saved.createdAt < 10 * 60_000;
  } catch { return false; }
}
export async function exchangeEbayCode(code: string) {
  const basic = Buffer.from(`${env.ebayClientId}:${env.ebayClientSecret}`).toString("base64");
  const response = await fetch(tokenUrl(), {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: env.ebayRuName })
  });
  const payload = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!response.ok || !payload.refresh_token) throw new Error(payload.error_description || payload.error || `eBay token exchange failed (${response.status})`);
  await saveSecret("ebay_refresh_token", payload.refresh_token);
  if (payload.access_token) await saveSecret("ebay_access_token", payload.access_token);
  await saveSecret("ebay_access_expires_at", String(Date.now() + (payload.expires_in || 7200) * 1000));
}
export async function getEbayAccessToken(): Promise<string> {
  const refreshToken = await readSecret("ebay_refresh_token");
  if (!refreshToken) throw new Error("eBay seller account is not connected. Use Connect eBay first.");
  const expiresAt = Number(await readSecret("ebay_access_expires_at") || 0);
  const cached = await readSecret("ebay_access_token");
  if (cached && expiresAt > Date.now() + 60_000) return cached;
  const basic = Buffer.from(`${env.ebayClientId}:${env.ebayClientSecret}`).toString("base64");
  const response = await fetch(tokenUrl(), {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, scope: SCOPES.join(" ") })
  });
  const payload = await response.json() as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!response.ok || !payload.access_token) throw new Error(payload.error_description || payload.error || `eBay refresh failed (${response.status})`);
  await saveSecret("ebay_access_token", payload.access_token);
  await saveSecret("ebay_access_expires_at", String(Date.now() + (payload.expires_in || 7200) * 1000));
  return payload.access_token;
}
export async function ebayConnectionStatus() {
  const token = await readSecret("ebay_refresh_token");
  return { configured: ebayConfigured(), connected: Boolean(token), sandbox: env.ebaySandbox, missing: [!env.ebayClientId && "EBAY_CLIENT_ID", !env.ebayClientSecret && "EBAY_CLIENT_SECRET", !env.ebayRuName && "EBAY_RUNAME", !env.appEncryptionKey && "APP_ENCRYPTION_KEY"].filter(Boolean) };
}
export async function disconnectEbay() {
  await prisma.integrationSecret.deleteMany({ where: { key: { in: ["ebay_refresh_token", "ebay_access_token", "ebay_access_expires_at"] } } });
}
