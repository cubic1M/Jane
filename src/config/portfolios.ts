// The tickers the market data layer (src/lib/market) loads and the sample market makes up. The
// practice portfolios, their strategies and the strategy library that used these lists were
// removed in the lean cut (2026-11-30); the news, the history job and the other feeds went with the market-data cut.

// The index ETFs of the model portfolios, one per kind of investment.
export const PRACTICE_ETFS = {
  us_stocks: { ticker: "VTI", name: "Total US Stock Market ETF" },
  intl_stocks: { ticker: "VXUS", name: "Total International Stock ETF" },
  bonds: { ticker: "BND", name: "Total US Bond Market ETF" },
  cash: { ticker: "BIL", name: "1-3 Month Treasury Bill ETF" },
} as const;

// Crypto, priced only on request.
export const CRYPTO_TICKERS: readonly string[] = ["BTCUSD", "ETHUSD"];
