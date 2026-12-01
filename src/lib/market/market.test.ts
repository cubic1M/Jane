import { describe, expect, it, vi } from "vitest";
import { AlpacaMarketData, barsUrl, parseBars } from "./alpaca";
import { marketData } from "./index";
import { PRACTICE_TICKERS, SampleMarketData } from "./sample";
import { MarketDataError, MarketDataNotConfigured } from "./types";

// Spec step 289: the sample market is the same for the same date, has its planted events, and
// swapping in the real adapters needs only keys; the adapters are checked on recorded responses
// and make no call without them.

const sample = new SampleMarketData();

describe("the sample market", () => {
  it("gives the same prices for the same dates, every time", async () => {
    const a = await sample.prices("VTI", "2024-01-02", "2024-03-29");
    const b = await new SampleMarketData().prices("VTI", "2024-01-02", "2024-03-29");
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(55);
    expect(a.every((x) => x.closeCents > 0)).toBe(true);
    expect(a.map((x) => x.date)).toEqual([...a.map((x) => x.date)].sort());
  });

  it("covers every practice ETF and answers 'the last close on or before'", async () => {
    for (const t of PRACTICE_TICKERS) {
      const bar = await sample.latest(t, "2026-10-17");
      expect(bar, t).not.toBeNull();
      expect(bar!.date <= "2026-10-17").toBe(true);
    }
    // A Saturday gives Friday's close.
    expect((await sample.latest("VTI", "2026-10-17"))!.date).toBe("2026-10-16");
    expect(await sample.latest("NOPE", "2026-10-17")).toBeNull();
  });

  it("has the planted crash: stocks fall far more than bonds, and cash barely moves", async () => {
    const drawdown = async (t: string) => {
      const bars = await sample.prices(t, "2022-01-03", "2022-10-12");
      return 1 - Math.min(...bars.map((b) => b.closeCents)) / bars[0].closeCents;
    };
    const stocks = await drawdown("VTI");
    const bonds = await drawdown("BND");
    const bills = await drawdown("BIL");
    expect(stocks).toBeGreaterThan(0.1);
    expect(bonds).toBeLessThan(stocks);
    expect(bills).toBeLessThan(0.01);
  });

  it("has this autumn's dip for the scan to find", async () => {
    const before = (await sample.latest("VTI", "2026-10-08"))!.closeCents;
    const low = (await sample.latest("VTI", "2026-10-14"))!.closeCents;
    expect(low).toBeLessThan(before * 0.97);
  });
});

describe("choosing the market data", () => {
  it("is the sample unless both Alpaca keys are set", () => {
    expect(marketData({}).name).toBe("sample");
    expect(marketData({ ALPACA_API_KEY_ID: "x" }).name).toBe("sample");
    expect(marketData({ ALPACA_API_KEY_ID: "x", ALPACA_API_SECRET_KEY: "y" }).name).toBe("alpaca");
    expect(marketData({}).simulated).toBe(true);
  });
});

describe("the Alpaca adapter, on recorded responses", () => {
  const bars = {
    bars: {
      VTI: [
        { t: "2026-10-14T04:00:00Z", c: 301.25 },
        { t: "2026-10-15T04:00:00Z", c: 304.1 },
      ],
    },
  };
  it("builds its request URLs and parses its responses", () => {
    expect(barsUrl(["VTI"], "2026-10-01", "2026-10-15")).toContain(
      "/v2/stocks/bars?symbols=VTI&timeframe=1Day",
    );
    expect(parseBars(bars, "VTI")).toEqual([
      { date: "2026-10-14", closeCents: 30125 },
      { date: "2026-10-15", closeCents: 30410 },
    ]);
  });
  it("makes no call without keys", async () => {
    const fetcher = vi.fn();
    const a = new AlpacaMarketData(null, fetcher);
    await expect(a.prices("VTI", "2026-10-01", "2026-10-15")).rejects.toThrow(
      MarketDataNotConfigured,
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("asks with its keys when it has them", async () => {
    const fetcher = vi.fn(async (_url: string, _init: { headers: Record<string, string> }) => ({
      json: async () => bars,
    }));
    const a = new AlpacaMarketData({ id: "k", secret: "s" }, fetcher);
    expect((await a.latest("VTI", "2026-10-15"))!.closeCents).toBe(30410);
    expect(fetcher.mock.calls[0][1].headers).toEqual({
      "APCA-API-KEY-ID": "k",
      "APCA-API-SECRET-KEY": "s",
    });
  });
});

describe("the Alpaca adapter's history, page by page", () => {
  it("follows the page tokens and joins the pages, oldest first", async () => {
    const pages = [
      { bars: { VTI: [{ t: "2016-01-04T05:00:00Z", c: 100.1 }] }, next_page_token: "p2" },
      { bars: { VTI: [{ t: "2016-01-05T05:00:00Z", c: 100.9 }] }, next_page_token: null },
    ];
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: string, _init: { headers: Record<string, string> }) => {
      urls.push(url);
      return { json: async () => pages[urls.length - 1] };
    });
    const a = new AlpacaMarketData({ id: "k", secret: "s" }, fetcher, "iex");
    const bars = await a.prices("VTI", "2016-01-04", "2016-01-05");
    expect(bars.map((b) => b.date)).toEqual(["2016-01-04", "2016-01-05"]);
    expect(urls[1]).toContain("page_token=p2");
  });
  it("uses the feed it is given", async () => {
    const fetcher = vi.fn(async (_u: string, _i: { headers: Record<string, string> }) => ({
      json: async () => ({ bars: {} }),
    }));
    await new AlpacaMarketData({ id: "k", secret: "s" }, fetcher, "sip").prices(
      "VTI",
      "2026-10-01",
      "2026-10-02",
    );
    expect(fetcher.mock.calls[0][0]).toContain("feed=sip");
  });
  it("asks the crypto endpoint for the sleeve's coins, by their pair", async () => {
    const fetcher = vi.fn(async (_u: string, _i: { headers: Record<string, string> }) => ({
      json: async () => ({ bars: { "BTC/USD": [{ t: "2026-10-01T00:00:00Z", c: 61234.56 }] } }),
    }));
    const a = new AlpacaMarketData({ id: "k", secret: "s" }, fetcher, "iex");
    const bars = await a.prices("BTCUSD", "2026-10-01", "2026-10-02");
    expect(bars).toEqual([{ date: "2026-10-01", closeCents: 6_123_456 }]);
    expect(fetcher.mock.calls[0][0]).toContain("/v1beta3/crypto/us/bars?symbols=BTC%2FUSD");
  });
});

describe("the sample market's crypto", () => {
  it("prices the sleeve's coins, far jumpier than the funds", async () => {
    const vol = async (t: string) => {
      const b = await sample.prices(t, "2024-01-02", "2024-12-31");
      const r = b.slice(1).map((x, i) => Math.log(x.closeCents / b[i].closeCents));
      return Math.sqrt(r.reduce((s, x) => s + x * x, 0) / r.length);
    };
    expect(await vol("BTCUSD")).toBeGreaterThan(2 * (await vol("VTI")));
    expect(await sample.latest("ETHUSD", "2026-10-16")).not.toBeNull();
  });
});

describe("the Alpaca adapter when Alpaca refuses", () => {
  it("fails with Alpaca's reason instead of reading an error as no bars", async () => {
    const fetcher = vi.fn(async (_u: string, _i: { headers: Record<string, string> }) => ({
      ok: false,
      status: 403,
      json: async () => ({ message: "subscription does not permit querying recent SIP data" }),
    }));
    const a = new AlpacaMarketData({ id: "key-id", secret: "key-secret" }, fetcher, "sip");
    const error = await a.prices("VTI", "2016-01-04", "2026-10-22").catch((e: Error) => e);
    expect(error).toBeInstanceOf(MarketDataError);
    expect((error as Error).message).toBe(
      "Alpaca answered 403: subscription does not permit querying recent SIP data.",
    );
    expect((error as Error).message).not.toMatch(/key-id|key-secret/);
  });
});
