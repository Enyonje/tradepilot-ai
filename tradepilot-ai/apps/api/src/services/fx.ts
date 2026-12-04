import { env } from "../config/env.js";

/**
 * Minimal, explicit currency handling. CJ catalogue prices are USD.
 * The only non-USD currency supported is the store currency, using USD_TO_STORE_RATE.
 * Unknown currencies return undefined so callers skip instead of guessing.
 */
export function usdToCurrency(currency: string): number | undefined {
  const code = currency.trim().toUpperCase();
  if (code === "USD") return 1;
  if (code === env.storeCurrency && env.usdToStoreRate) return env.usdToStoreRate;
  return undefined;
}

export function toUsd(amount: number, currency: string): number | undefined {
  const rate = usdToCurrency(currency);
  return rate ? amount / rate : undefined;
}
