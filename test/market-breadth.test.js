import test from "node:test";
import assert from "node:assert/strict";
import { calculateMarketBreadth } from "../src/market-breadth.js";

test("calculates advancing, declining and unchanged stocks", () => {
    const quotes = [
        { regularMarketChangePercent: 2.5 },
        { regularMarketChangePercent: 1.2 },
        { regularMarketChangePercent: -1.5 },
        { regularMarketChangePercent: -0.4 },
        { regularMarketChangePercent: 0 }
    ];

    assert.deepEqual(calculateMarketBreadth(quotes, 5), {
        validStocks: 5,
        coveragePercent: 100,
        advancing: 2,
        declining: 2,
        unchanged: 1,
        percentageAdvancing: 40,
        advanceDeclineRatio: 1
    });
});

test("ignores missing and invalid percentage values", () => {
    const quotes = [
        { regularMarketChangePercent: 2 },
        { regularMarketChangePercent: -1 },
        { regularMarketChangePercent: 0 },
        {},
        { regularMarketChangePercent: null },
        { regularMarketChangePercent: "1.5" },
        { regularMarketChangePercent: Number.NaN },
        { regularMarketChangePercent: Infinity }
    ];

    const result = calculateMarketBreadth(quotes, 8);

    assert.equal(result.validStocks, 3);
    assert.equal(result.coveragePercent, 37.5);
    assert.equal(result.advancing, 1);
    assert.equal(result.declining, 1);
    assert.equal(result.unchanged, 1);
    assert.equal(result.percentageAdvancing, 33.33);
    assert.equal(result.advanceDeclineRatio, 1);
});

test("handles zero declining stocks", () => {
    const result = calculateMarketBreadth([
        { regularMarketChangePercent: 1 },
        { regularMarketChangePercent: 2 },
        { regularMarketChangePercent: 0 }
    ], 3);

    assert.equal(result.advancing, 2);
    assert.equal(result.declining, 0);
    assert.equal(result.unchanged, 1);
    assert.equal(result.advanceDeclineRatio, null);
});

test("handles an empty universe", () => {
    assert.deepEqual(calculateMarketBreadth([], 0), {
        validStocks: 0,
        coveragePercent: null,
        advancing: 0,
        declining: 0,
        unchanged: 0,
        percentageAdvancing: null,
        advanceDeclineRatio: null
    });
});

test("rejects invalid input", () => {
    assert.throws(() => calculateMarketBreadth(null, 5), /array/);
    assert.throws(() => calculateMarketBreadth([], -1), /non-negative integer/);
    assert.throws(() => calculateMarketBreadth([], 1.5), /non-negative integer/);
});
