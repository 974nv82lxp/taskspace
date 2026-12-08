import test from "node:test";
import assert from "node:assert/strict";

import {
    calculateTradingSignal,
    getIndicatorValues
} from "../public/trading-signal-engine.js";

test("strong bullish indicators produce BUY BIAS", () => {
    const result = calculateTradingSignal({
        quote: { current: 110 },
        indicators: {
            rsi14: 60,
            sma20: 100,
            sma50: 90,
            ema20: 105,
            macd: {
                macd: 2,
                signal: 1,
                histogram: 1
            }
        }
    });

    assert.equal(result.signal, "BUY BIAS");
    assert.equal(result.score, 100);
    assert.equal(result.tone, "ta-bull");
    assert.equal(result.price, 110);
});

test("strong bearish indicators produce SELL BIAS", () => {
    const result = calculateTradingSignal({
        quote: { current: 80 },
        indicators: {
            rsi14: 40,
            sma20: 100,
            sma50: 110,
            ema20: 90,
            macd: {
                macd: -2,
                signal: -1,
                histogram: -1
            }
        }
    });

    assert.equal(result.signal, "SELL BIAS");
    assert.equal(result.score, -100);
    assert.equal(result.tone, "ta-bear");
});

test("mixed indicators produce HOLD", () => {
    const result = calculateTradingSignal({
        quote: { current: 100 },
        indicators: {
            rsi14: 40,
            sma20: 100,
            sma50: 110,
            ema20: 90,
            macd: {
                macd: 2,
                signal: 1,
                histogram: -1
            }
        }
    });

    assert.equal(result.signal, "HOLD");
    assert.equal(result.score, 0);
    assert.equal(result.tone, "ta-warn");
});

test("missing indicators produce HOLD with unavailable score", () => {
    const result = calculateTradingSignal({
        quote: {},
        indicators: {}
    });

    assert.equal(result.signal, "HOLD");
    assert.equal(result.score, null);
    assert.equal(result.price, null);
    assert.equal(result.agreement, "Insufficient data");
    assert.ok(result.reasons.length > 0);
});

test("indicator extraction rejects invalid numeric values", () => {
    const result = getIndicatorValues({
        indicators: {
            rsi14: "55",
            sma20: 100,
            sma50: NaN,
            ema20: Infinity,
            macd: {
                macd: 1,
                signal: null,
                histogram: 0
            }
        }
    });

    assert.deepEqual(result, {
        rsi: null,
        sma20: 100,
        sma50: null,
        ema20: null,
        macd: 1,
        signal: null,
        histogram: 0
    });
});

test("price falls back to the latest historical close", () => {
    const result = calculateTradingSignal({
        quote: {},
        history: [{ close: 123.45 }],
        indicators: {}
    });

    assert.equal(result.price, 123.45);
});
