import test from "node:test";
import assert from "node:assert/strict";

import { fetchUsMarketMovers } from "../src/market-movers-provider.js";

function createYahooMock() {
    const calls = [];

    const yahooFinance = {
        async screener(screen, options) {
            calls.push({ screen, options });

            if (screen === "day_gainers") {
                return {
                    quotes: [
                        {
                            symbol: "AAA",
                            shortName: "Alpha Inc.",
                            regularMarketPrice: 110,
                            regularMarketChange: 10,
                            regularMarketChangePercent: 10,
                            regularMarketVolume: 100000,
                            currency: "USD",
                            exchange: "NMS",
                            exchangeDataDelayedBy: 15,
                            regularMarketTime: 1796763600
                        },
                        {
                            symbol: "CCC",
                            regularMarketPrice: 105,
                            regularMarketChange: 5,
                            regularMarketChangePercent: 5,
                            currency: "USD",
                            exchange: "NYQ",
                            exchangeDataDelayedBy: 20
                        }
                    ]
                };
            }

            if (screen === "day_losers") {
                return {
                    quotes: [
                        {
                            symbol: "BBB",
                            regularMarketPrice: 80,
                            regularMarketChange: -20,
                            regularMarketChangePercent: -20,
                            currency: "USD",
                            exchange: "NGM",
                            exchangeDataDelayedBy: 15
                        },
                        {
                            symbol: "DDD",
                            regularMarketPrice: 95,
                            regularMarketChange: -5,
                            regularMarketChangePercent: -5,
                            currency: "USD"
                        }
                    ]
                };
            }

            throw new Error(`Unexpected screen: ${screen}`);
        }
    };

    return { yahooFinance, calls };
}

test("requests the US day gainers and day losers screens", async () => {
    const { yahooFinance, calls } = createYahooMock();

    await fetchUsMarketMovers(yahooFinance);

    assert.deepEqual(
        calls.map((call) => call.screen).sort(),
        ["day_gainers", "day_losers"]
    );

    for (const call of calls) {
        assert.equal(call.options.region, "US");
        assert.equal(call.options.lang, "en-US");
        assert.equal(call.options.count, 100);
    }
});

test("returns sorted gainers and losers with source metadata", async () => {
    const { yahooFinance } = createYahooMock();

    const result = await fetchUsMarketMovers(yahooFinance);

    assert.equal(result.source, "Yahoo Finance");
    assert.equal(result.market, "USA");
    assert.equal(result.region, "United States");
    assert.match(result.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.match(result.coverageNote, /not an exhaustive ranking/i);

    assert.deepEqual(
        result.gainers.map((quote) => quote.symbol),
        ["AAA", "CCC"]
    );

    assert.deepEqual(
        result.losers.map((quote) => quote.symbol),
        ["BBB", "DDD"]
    );
});

test("preserves exchange and delay metadata", async () => {
    const { yahooFinance } = createYahooMock();

    const result = await fetchUsMarketMovers(yahooFinance);

    const alpha = result.gainers.find((quote) => quote.symbol === "AAA");
    const beta = result.losers.find((quote) => quote.symbol === "BBB");

    assert.equal(alpha.exchange, "NMS");
    assert.equal(alpha.delayMinutes, 15);
    assert.equal(beta.exchange, "NGM");
    assert.equal(beta.delayMinutes, 15);
});

test("rejects invalid Yahoo Finance responses", async () => {
    const yahooFinance = {
        async screener(screen) {
            return screen === "day_gainers"
                ? { quotes: [] }
                : {};
        }
    };

    await assert.rejects(
        () => fetchUsMarketMovers(yahooFinance),
        /invalid Market Movers response/
    );
});

test("rejects an invalid screen count", async () => {
    const { yahooFinance } = createYahooMock();

    await assert.rejects(
        () => fetchUsMarketMovers(yahooFinance, { count: 0 }),
        /Screen count/
    );
});
