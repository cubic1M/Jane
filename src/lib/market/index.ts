import { AlpacaMarketData } from "./alpaca";
import { SampleMarketData } from "./sample";
import type { MarketData } from "./types";

// The one place that chooses the market data (spec step 289). Stage A: always the sample market,
// unless BOTH Alpaca keys (ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY) are set (Stage B), and then Alpaca's prices. Every other file calls marketData() and nothing else.

export function marketData(env: Record<string, string | undefined> = process.env): MarketData {
  const id = env.ALPACA_API_KEY_ID;
  const secret = env.ALPACA_API_SECRET_KEY;
  if (!id || !secret) return new SampleMarketData();
  return new AlpacaMarketData({ id, secret }, undefined, env.ALPACA_DATA_FEED || "iex");
}

export type { MarketData } from "./types";
export { MarketDataNotConfigured } from "./types";
