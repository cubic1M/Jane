import { THEMES } from "@/config/themes";

// The tickers the market data layer (src/lib/market) loads and the sample market makes up. The
// practice portfolios, their strategies and the strategy library that used these lists were
// removed in the lean cut (2026-11-30); the market layer goes with the market-data cut.

// The index ETFs of the model portfolios, one per kind of investment.
export const PRACTICE_ETFS = {
  us_stocks: { ticker: "VTI", name: "Total US Stock Market ETF" },
  intl_stocks: { ticker: "VXUS", name: "Total International Stock ETF" },
  bonds: { ticker: "BND", name: "Total US Bond Market ETF" },
  cash: { ticker: "BIL", name: "1-3 Month Treasury Bill ETF" },
} as const;

// The funds the news themes buy (src/config/themes.ts).
const THEME_FUNDS: readonly string[] = [...new Set(Object.values(THEMES).map((t) => t.ticker))];

// Everything the market layer prices every day.
export const PRACTICE_UNIVERSE: ReadonlySet<string> = new Set([
  ...Object.values(PRACTICE_ETFS).map((e) => e.ticker),
  // Same-kind partner and tilt funds.
  "ITOT",
  "IXUS",
  "AGG",
  "VTV",
  "MTUM",
  "QUAL",
  "VIG",
  "RSP",
  "AAPL",
  "MSFT",
  "NVDA",
  "TSLA",
  ...THEME_FUNDS,
]);

// Crypto, priced only on request, so they stay out of PRACTICE_UNIVERSE.
export const CRYPTO_TICKERS: readonly string[] = ["BTCUSD", "ETHUSD"];

// Plain index ETFs the daily history job loads into market_prices (src/lib/market/history.ts).
const STRATEGY_TICKERS = [
  "VTI",
  "VBR",
  "VXUS",
  "VEA",
  "VWO",
  "VNQ",
  "BND",
  "SHY",
  "IEF",
  "TLT",
  "TIP",
  "GLD",
  "BIL",
] as const;
export const strategyTickers = () => [...STRATEGY_TICKERS];
