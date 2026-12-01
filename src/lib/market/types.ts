// Market data behind one interface (spec step 289, Phase AW, Stage A). Daily closing prices. Stage A runs on the Sample
// implementation (deterministic, no network); Alpaca and SEC EDGAR are written against recorded
// responses and do nothing until keys are set. Swapping the implementation changes no other
// file: everything else asks `marketData()` (./index.ts) and uses these types.

export type Bar = {
  // YYYY-MM-DD, a trading day.
  date: string;
  // The day's closing price in cents.
  closeCents: number;
};

export interface MarketData {
  // Which one this is, for the log: "sample", "alpaca", "edgar".
  readonly name: string;
  // True for the sample market: nothing here is a real price.
  readonly simulated: boolean;
  // Daily closes from..to inclusive (YYYY-MM-DD), oldest first.
  prices(ticker: string, from: string, to: string): Promise<Bar[]>;
  // The last close on or before `on`, or null if there is none.
  latest(ticker: string, on: string): Promise<Bar | null>;
}

// Thrown by a real adapter that has no key: nothing calls out without one.
export class MarketDataNotConfigured extends Error {}

// Thrown when a real adapter's service refuses a request (a bad key, a feed the plan doesn't
// include): the reason, never the keys. Nothing is read as "no data" instead.
export class MarketDataError extends Error {}
