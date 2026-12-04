import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { prisma } from "../db/client.js";

function keyBytes() {
  const secret = process.env.APP_ENCRYPTION_KEY || process.env.API_ADMIN_TOKEN;
  if (!secret || secret.length < 24) throw new Error("Set APP_ENCRYPTION_KEY (at least 24 characters) before saving integration credentials.");
  return createHash("sha256").update(secret).digest();
}
export function encryptSecret(value: string) {
  const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", keyBytes(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
}
export function decryptSecret(value: string) {
  const [iv, tag, data] = value.split(".");
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}
export async function getIntegrationValue(key: string, fallback = "") {
  const row = await prisma.integrationSecret.findUnique({ where: { key } });
  return row ? decryptSecret(row.value) : fallback;
}
export async function saveIntegrationValues(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) {
    if (!value.trim()) continue;
    await prisma.integrationSecret.upsert({ where: { key }, create: { key, value: encryptSecret(value.trim()) }, update: { value: encryptSecret(value.trim()) } });
  }
}
export async function integrationPresence(keys: string[]) {
  const rows = await prisma.integrationSecret.findMany({ where: { key: { in: keys } }, select: { key: true } });
  return new Set(rows.map((row) => row.key));
}
