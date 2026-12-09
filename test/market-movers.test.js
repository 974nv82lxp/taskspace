import test from "node:test";
import assert from "node:assert/strict";

import { buildMarketMovers } from "../src/market-movers.js";

const sampleQuotes = [
    {
        symbol: "AAA",
        shortName: "Alpha Corporation",
        regularMarketPrice: 110,
        regularMarketChange: 10,
        regularMarketChangePercent: 10,
        regularMarketVolume: 1200000,
        currency: "USD"
    },
    {
        symbol: "BBB",
        shortName: "Beta Corporation",
        regularMarketPrice: 80,
        regularMarketChange: -20,
        regularMarketChangePercent: -20,
        regularMarketVolume: 900000,
        currency: "USD"
    },
    {
        symbol: "CCC",
        shortName: "Charlie Corporation",
        regularMarketPrice: 105,
        regularMarketChange: 5,
        regularMarketChangePercent: 5,
        regularMarketVolume: 500000,
        currency: "USD"
    },
    {
        symbol: "DDD",
        shortName: "Delta Corporation",
        regularMarketPrice: 95,
        regularMarketChange: -5,
        regularMarketChangePercent: -5,
        regularMarketVolume: 300000,
        currency: "USD"
    },
    {
        symbol: "EEE",
        regularMarketPrice: 100,
        regularMarketChange: 0,
        regularMarketChangePercent: 0,
        regularMarketVolume: 100000,
        currency: "USD"
    }
];

test("ranks gainers from highest to lowest percentage change", () => {
    const result = buildMarketMovers(sampleQuotes);

    assert.deepEqual(
        result.gainers.map((quote) => quote.symbol),
        ["AAA", "CCC"]
    );
});

test("ranks losers from largest decline to smallest decline", () => {
    const result = buildMarketMovers(sampleQuotes);

    assert.deepEqual(
        result.losers.map((quote) => quote.symbol),
        ["BBB", "DDD"]
    );
});

test("returns market movement counts", () => {
    const result = buildMarketMovers(sampleQuotes);

    assert.equal(result.eligibleStocks, 5);
    assert.equal(result.advancingCount, 2);
    assert.equal(result.decliningCount, 2);
    assert.equal(result.unchangedCount, 1);
});

test("preserves useful quote information", () => {
    const result = buildMarketMovers(sampleQuotes);

    assert.deepEqual(result.gainers[0], {
        symbol: "AAA",
        name: "Alpha Corporation",
        price: 110,
        change: 10,
        changePercent: 10,
        volume: 1200000,
        currency: "USD",
        exchange: null,
        delayMinutes: null,
        marketTime: null
    });
});

test("ignores invalid quotes", () => {
    const quotes = [
        ...sampleQuotes,
        null,
        {},
        { symbol: "BAD1", regularMarketPrice: 0, regularMarketChangePercent: 5 },
        { symbol: "BAD2", regularMarketPrice: 10, regularMarketChangePercent: NaN },
        { symbol: "BAD3", regularMarketPrice: "10", regularMarketChangePercent: 5 },
        { symbol: "BAD4", regularMarketPrice: 10, regularMarketChangePercent: "5" }
    ];

    const result = buildMarketMovers(quotes);

    assert.equal(result.eligibleStocks, 5);
});

test("removes duplicate symbols", () => {
    const quotes = [
        ...sampleQuotes,
        {
            ...sampleQuotes[0],
            regularMarketChangePercent: 99
        }
    ];

    const result = buildMarketMovers(quotes);

    assert.equal(result.eligibleStocks, 5);
    assert.equal(result.gainers[0].changePercent, 10);
});

test("supports a custom result limit", () => {
    const result = buildMarketMovers(sampleQuotes, { limit: 1 });

    assert.equal(result.gainers.length, 1);
    assert.equal(result.losers.length, 1);
});

test("rejects invalid quote collections", () => {
    assert.throws(
        () => buildMarketMovers(null),
        /array/
    );
});

test("rejects invalid result limits", () => {
    assert.throws(
        () => buildMarketMovers(sampleQuotes, { limit: 0 }),
        /limit/
    );

    assert.throws(
        () => buildMarketMovers(sampleQuotes, { limit: 101 }),
        /limit/
    );

    assert.throws(
        () => buildMarketMovers(sampleQuotes, { limit: 1.5 }),
        /limit/
    );
});

test("handles an empty quote collection", () => {
    assert.deepEqual(buildMarketMovers([]), {
        eligibleStocks: 0,
        advancingCount: 0,
        decliningCount: 0,
        unchangedCount: 0,
        gainers: [],
        losers: []
    });
});
